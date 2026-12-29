import type { PostRequirements } from "../../../../core/model";
import type { GqlCtx } from "../context";

/** The most pictures Reddit puts in one gallery, when a community sets no limit. */
export const MAX_GALLERY_IMAGES = 20;

type ComposerData = {
  subredditInfoByName?: {
    allAllowedPostTypes?: unknown;
    postRequirements?: {
      isFlairRequired?: unknown;
      bodyRestrictionPolicy?: unknown;
      galleryMinItems?: unknown;
      galleryMaxItems?: unknown;
    } | null;
  } | null;
};

const BODY: Record<string, PostRequirements["body"]> = {
  REQUIRED: "required",
  NOT_ALLOWED: "not_allowed",
};

const count = (v: unknown, fallback: number): number =>
  typeof v === "number" && v > 0 ? Math.min(v, MAX_GALLERY_IMAGES) : fallback;

/**
 * What `name` asks of a new post, from the query Reddit's own app composes
 * with (after Hydra's api/gql/SubmitPost.ts). Null when Reddit says nothing
 * about it, and for a community that can't be read.
 */
export async function gqlPostRequirements(
  ctx: GqlCtx,
  name: string,
): Promise<PostRequirements | null> {
  const res = await ctx.run<ComposerData>("PostComposerCommunity", {
    name,
    includeAllowedPostCapabilities: false,
    includePostingEligibilityCriteria: false,
  });
  const info = res.data.subredditInfoByName;
  const asks = info?.postRequirements;
  if (!asks) return null;
  const types = info?.allAllowedPostTypes;
  // No list at all isn't a "no": Reddit has the last word when it's posted.
  const galleries = !Array.isArray(types) || types.includes("GALLERY");
  return {
    flairRequired: asks.isFlairRequired === true,
    body: BODY[String(asks.bodyRestrictionPolicy)] ?? "optional",
    maxImages: galleries ? count(asks.galleryMaxItems, MAX_GALLERY_IMAGES) : 1,
    minGalleryImages: count(asks.galleryMinItems, 2),
  };
}

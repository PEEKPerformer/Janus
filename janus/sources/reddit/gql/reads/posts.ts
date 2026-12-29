import { NotFoundError } from "../../../../core/errors";
import { parseId, type JanusId } from "../../../../core/ids";
import type { Post } from "../../../../core/model";
import type { GqlCtx } from "../context";
import { GqlSchemaError } from "../errors";
import { isShownGqlPost, mapGqlPost } from "../mappers/post";
import { asFullname } from "../mappers/shared";
import { POSTS_BY_IDS_VARIABLES } from "../vars";

/**
 * Full posts by id: PostsByIds, the second half of every feed and profile
 * page and the whole of getPost (after Hydra's api/gql/Posts.ts).
 */

/** 40 ids per call worked live; more weren't tried. */
const CHUNK = 40;

type PostsData = { postsInfoByIds?: unknown[] | null };

/**
 * The posts for `fullnames` (`t3_…`), in the same order, with null where
 * Reddit has none to show: an unknown id, an unavailable post or an ad.
 * Posts deleted or removed come back as such, as on the JSON route. Each id
 * is asked for once however often it repeats (an inbox names a post per
 * reply), and every post goes through `ctx.remember`.
 */
export async function gqlPostsByIds(
  ctx: GqlCtx,
  fullnames: string[],
): Promise<(Post | null)[]> {
  const unique = [...new Set(fullnames)];
  const found = new Map<string, Post | null>();
  for (let i = 0; i < unique.length; i += CHUNK) {
    const ids = unique.slice(i, i + CHUNK);
    const res = await ctx.run<PostsData>("PostsByIds", {
      ...POSTS_BY_IDS_VARIABLES,
      ids,
    });
    const nodes = res.data.postsInfoByIds;
    if (!Array.isArray(nodes) || !nodes.length)
      throw new GqlSchemaError("PostsByIds", "no_data", { errors: res.errors });
    // Signed out there's a slot per id, in order. Each post is matched by
    // its own id all the same (Hydra reads the list as it comes), so one
    // that is left out can't cost the whole page.
    for (const node of nodes)
      if (isShownGqlPost(node)) found.set((node as any).id, mapGqlPost(node));
  }
  ctx.remember([...found.values()].filter((p): p is Post => p !== null));
  return fullnames.map((id) => found.get(id) ?? null);
}

/** One post, for getPost. */
export async function gqlPost(ctx: GqlCtx, id: JanusId): Promise<Post> {
  const [post] = await gqlPostsByIds(ctx, [
    asFullname("t3_", parseId(id).nativeId),
  ]);
  if (!post) throw new NotFoundError("Post not found.");
  return post;
}

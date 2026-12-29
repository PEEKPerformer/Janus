import {
  SubmissionPendingError,
  type JanusFile,
  type ReportOptions,
  type SubmitPostInput,
} from "../../../../core/adapter";
import {
  CapabilityError,
  ForbiddenError,
  NotFoundError,
} from "../../../../core/errors";
import { parseId, type JanusId } from "../../../../core/ids";
import type { Comment } from "../../../../core/model";
import { Vote } from "../../../../core/vote";
import { bodyText } from "../../mappers/bodyMedia";
import * as S from "../../mappers/shared";
import { preflight, refused } from "../../routeMarks";
import { payloadRejection } from "../classify";
import type { GqlCtx } from "../context";
import { GqlRejectedError, GqlSchemaError } from "../errors";
import { mapGqlStandaloneComment } from "../mappers/comment";
import { asFullname } from "../mappers/shared";
import { gqlOperation } from "../operations";

/**
 * Comments, posts, edits, deletes, image leases and reports through
 * Reddit's app GraphQL (after Hydra's api/gql/UserContent.ts,
 * SubmitPost.ts and Media.ts, and Amqx/reddit-gql's CreateComment and
 * report operations).
 *
 * Every write goes through ctx.mutate, which refuses before sending unless
 * the token is a signed-in one, and throws Reddit's rejection when the
 * payload isn't `ok`. A comment, a post and a report are never sent twice:
 * their ops aren't idempotent, so a timeout doesn't resend them.
 */

const isComment = (fullname: string) => fullname.startsWith("t1_");

type CreateCommentPayload = { commentInfo?: unknown };

/** Local comment ids made this session, so two in one millisecond differ. */
let localSeq = 0;

/**
 * A comment on a post, or a reply to a comment. Reddit refuses the input
 * unless exactly one of `postId` and `parentId` is set, so a reply names
 * only its parent comment.
 *
 * Amqx's document answers with the new comment (`commentInfo`). Hydra's,
 * its backup when that hash is retired, only says `ok`, so the comment is
 * built locally from what was sent. A local one also stands in when the
 * answer is `ok` but its comment can't be read: Reddit made the comment,
 * and an error would invite the user to post it twice.
 */
export async function gqlCreateComment(
  ctx: GqlCtx,
  input: { parentId: JanusId; postId: JanusId; markdown: string },
): Promise<Comment> {
  const parent = parseId(input.parentId).nativeId;
  const reply = isComment(parent);
  const target = reply
    ? { parentId: parent }
    : { postId: asFullname("t3_", parseId(input.postId).nativeId) };
  const payload = await ctx.mutate<CreateCommentPayload>("CreateComment", {
    input: { ...target, content: { markdown: input.markdown } },
  });
  const parentId = reply ? input.parentId : undefined;
  const mapped = mapGqlStandaloneComment(payload.commentInfo, {
    postId: input.postId,
    parentId,
  });
  if (!mapped) return localComment(ctx, input, parentId);
  // An in-thread comment carries no out-of-thread context (core/model.ts),
  // as on the JSON route.
  const { context: _context, ...comment } = mapped;
  return comment;
}

/**
 * The new comment as sent, when Reddit's answer doesn't carry it: by the
 * signed-in account, upvoted, just now. Its id is made up (Reddit's have no
 * underscore after the prefix), so acting on it before the thread reloads
 * gets Reddit's "not found" rather than touching another comment.
 */
function localComment(
  ctx: GqlCtx,
  input: { postId: JanusId; markdown: string },
  parentId: JanusId | undefined,
): Comment {
  const now = ctx.now();
  const fullname = `t1_local_${now.toString(36)}${(localSeq++).toString(36)}`;
  return {
    id: S.rid("comment", fullname),
    dedupKey: S.rkey(fullname),
    source: "reddit",
    instance: S.REDDIT_INSTANCE,
    postId: input.postId,
    parentId,
    author: S.authorRef(ctx.account().username),
    body: bodyText(input.markdown),
    createdAt: now,
    score: 1,
    scoreHidden: false,
    userVote: Vote.Up,
    saved: false,
    isOP: false,
    isStickied: false,
    distinguished: null,
    depth: 0,
    childCount: 0,
    // The post's own page, the closest place known.
    permalinkRoute: S.postRoute(ctx.postMeta(input.postId)?.permalink ?? ""),
    ext: { source: "reddit", distinguished: null },
  };
}

/**
 * Replace a post's or a comment's markdown. The caller reads it back: the
 * payload's `content` shape is unverified.
 */
export async function gqlEdit(
  ctx: GqlCtx,
  fullname: string,
  markdown: string,
): Promise<void> {
  const content = { markdown };
  if (isComment(fullname))
    await ctx.mutate("UpdateComment", {
      input: { commentId: fullname, content },
    });
  else
    await ctx.mutate("UpdatePost", {
      input: { postId: asFullname("t3_", fullname), content },
    });
}

/** Mark a post NSFW or not: the same op for its author and its moderators. */
export async function gqlSetNsfw(
  ctx: GqlCtx,
  postFullname: string,
  nsfw: boolean,
): Promise<void> {
  await ctx.mutate("UpdatePostNsfwState", {
    input: {
      postId: asFullname("t3_", postFullname),
      nsfwState: nsfw ? "NSFW" : "NONE",
    },
  });
}

export async function gqlDelete(ctx: GqlCtx, fullname: string): Promise<void> {
  if (isComment(fullname))
    await ctx.mutate("DeleteComment", { input: { commentId: fullname } });
  else
    await ctx.mutate("DeletePost", {
      input: { postId: asFullname("t3_", fullname) },
    });
}

type SubmitPayload = {
  post?: { id?: unknown } | null;
  errors?: unknown;
  fieldErrors?: unknown;
};

/** Worded as a rejection, so the user reads it (ui/writeErrors.ts). */
const CAPTCHA =
  "Reddit rejected the post: Reddit wants a captcha for it. Post it from reddit.com instead.";

/**
 * A text, link, image or gallery post, with the flags Reddit's app sends
 * (Hydra's SubmitPost.ts). An image post's URL is the upload's
 * (gqlUploadLease); a gallery names its pictures by the lease's id. A link
 * or image post sends a body only when it has one, as the app does.
 *
 * A captcha is refused, not final: nothing was posted, so the web route may
 * try. Any other rejection (a title too long, a link the community doesn't
 * allow) is Reddit's answer about the post, and stops there, an `ok` with an
 * error in it and no post included. A post Reddit made but didn't name is
 * pending, never an error, so it isn't posted twice.
 */
export async function gqlSubmitPost(
  ctx: GqlCtx,
  input: SubmitPostInput,
): Promise<{ postFullname: string; captionsDropped?: true }> {
  const pictures = input.kind === "image" ? (input.gallery ?? []) : [];
  const attachment = (captions: boolean) =>
    input.kind === "self"
      ? {}
      : pictures.length > 1
        ? {
            gallery: {
              items: pictures.map(({ mediaId, caption }) => ({
                mediaId,
                ...(captions && caption?.trim()
                  ? { caption: caption.trim() }
                  : null),
              })),
            },
          }
        : input.kind === "image"
          ? { image: { url: input.imageRef ?? input.url ?? "" } }
          : { link: { url: input.url ?? "" } };
  const send = async (captions: boolean) => {
    const made = await ctx.mutate<SubmitPayload>("CreateSubredditPost", {
      input: {
        subredditName: parseId(input.communityId).nativeId,
        title: input.title,
        isSpoiler: !!input.spoiler,
        isNsfw: !!input.nsfw,
        isSendReplies: true,
        isResubmit: true,
        isCommercialCommunication: false,
        isClubContent: false,
        postSet: {},
        correlationId: uuid4(),
        // `id`, as Hydra and Amqx send it. `templateId` (the key the other
        // flair input takes) gets the whole post refused as INVALID_INPUT.
        ...(input.flairId && { flair: { id: input.flairId } }),
        ...attachment(captions),
        ...(input.kind === "self" || input.markdown?.trim()
          ? { content: { markdown: input.markdown ?? "" } }
          : null),
      },
    });
    const turnedDown =
      !made.post?.id &&
      payloadRejection(gqlOperation("CreateSubredditPost"), made);
    if (turnedDown) throw turnedDown;
    return made;
  };
  const captioned = pictures.some((p) => p.caption?.trim());
  let captionsDropped: true | undefined;
  let payload: SubmitPayload;
  try {
    // `caption` is what a gallery's pictures come back with, and Hydra never
    // sends one. If Reddit turns the input down over it, nothing was posted:
    // the pictures go without.
    payload = await send(captioned).catch((e) => {
      if (!captioned || !mayBeAboutCaptions(e)) throw e;
      captionsDropped = true;
      return send(false);
    });
  } catch (e) {
    // Hydra's test: "captcha" in any error's code, field or message.
    if (isCaptcha(e)) throw refused(new ForbiddenError(CAPTCHA));
    throw e;
  }
  const id = payload.post?.id;
  if (typeof id === "string" && id)
    return { postFullname: asFullname("t3_", id), captionsDropped };
  throw new SubmissionPendingError(
    "Posted — Reddit hasn't shown the new post yet.",
  );
}

/**
 * A 400 about the input that doesn't name another part of it. Reddit's
 * router answers those before running anything, so sending again is safe.
 */
function mayBeAboutCaptions(e: unknown): boolean {
  return (
    e instanceof GqlSchemaError &&
    e.status === 400 &&
    // ["variable", "input", "gallery", "items", 0, "caption"], or nothing.
    e.errors.every((i) => !i.path?.[2] || i.path[2] === "gallery")
  );
}

/** Reddit wants a captcha solved before it takes this post. */
function isCaptcha(e: unknown): boolean {
  if (!(e instanceof NotFoundError)) return false;
  const items =
    e instanceof GqlRejectedError ? [...e.fieldErrors, ...e.errors] : [];
  return [e.message, ...items.map((i) => `${i.code} ${i.field} ${i.message}`)]
    .join(" ")
    .toLowerCase()
    .includes("captcha");
}

/** A random v4 uuid: Reddit's app tags each submit with one. */
function uuid4(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Reddit's names for the image types it takes. */
const MIME_TYPES: Record<string, string> = {
  "image/jpeg": "JPEG",
  "image/jpg": "JPEG",
  "image/png": "PNG",
  "image/gif": "GIF",
  "image/webp": "WEBP",
};

type LeasePayload = {
  leases?:
    | ({
        mediaId?: unknown;
        lease?: {
          uploadUrl?: unknown;
          uploadHeaders?: ({ name?: unknown; value?: unknown } | null)[] | null;
        } | null;
      } | null)[]
    | null;
};

/**
 * An S3 slot for one image (Hydra's Media.ts): the form fields to POST
 * with the file to `uploadUrl`. The adapter does the upload. `assetUrl` is
 * where the image will be, `<uploadUrl>/<key>`, for when S3's reply can't be
 * read; its `<Location>` is the better answer. `mediaId` is what a gallery
 * names the picture by.
 *
 * A type Reddit doesn't take is refused before anything is sent, so another
 * route may still try it.
 */
export async function gqlUploadLease(
  ctx: GqlCtx,
  file: JanusFile,
): Promise<{
  uploadUrl: string;
  fields: { name: string; value: string }[];
  assetUrl: string;
  mediaId?: string;
}> {
  const mimeType = MIME_TYPES[file.mimeType.toLowerCase()];
  if (!mimeType)
    throw preflight(new CapabilityError(`${file.mimeType} uploads`));
  const payload = await ctx.mutate<LeasePayload>(
    "BatchCreateMediaUploadLease",
    {
      input: {
        // BASIC is always a one-request form; the app's ADAPTIVE can be a
        // multipart upload.
        fileInputs: [{ mimeType, uploadStrategy: "BASIC" }],
      },
    },
  );
  const lease = payload.leases?.[0]?.lease;
  const mediaId = payload.leases?.[0]?.mediaId;
  const fields = (lease?.uploadHeaders ?? []).flatMap((h) =>
    typeof h?.name === "string" && h.value != null
      ? [{ name: h.name, value: String(h.value) }]
      : [],
  );
  const key = fields.find((f) => f.name === "key")?.value;
  const url = lease?.uploadUrl;
  // ok, but nothing to upload to: the answer isn't the one Janus knows.
  if (typeof url !== "string" || !url || !key)
    throw new GqlSchemaError("BatchCreateMediaUploadLease", "no_data");
  const uploadUrl = url.startsWith("//") ? `https:${url}` : url;
  return {
    uploadUrl,
    fields,
    assetUrl: `${uploadUrl.replace(/\/+$/, "")}/${key}`,
    mediaId: typeof mediaId === "string" && mediaId ? mediaId : undefined,
  };
}

/**
 * Report a post or a comment to its moderators. A cited community rule
 * makes it a SUBREDDIT report naming the rule; anything else is OTHER.
 * Reddit's free-text field is unverified, so the reason isn't sent; the
 * classic route, tried first, carries it.
 */
export async function gqlReport(
  ctx: GqlCtx,
  fullname: string,
  _reason: string,
  opts: ReportOptions = {},
): Promise<void> {
  // The classic route's cap on a rule name.
  const rule = opts.ruleReason?.trim().slice(0, 100);
  const why = rule
    ? { siteRule: "SUBREDDIT", subredditRule: rule }
    : { siteRule: "OTHER" };
  if (isComment(fullname))
    await ctx.mutate("ReportComment", {
      input: { commentId: fullname, ...why },
    });
  else
    await ctx.mutate("ReportPost", {
      input: { postId: asFullname("t3_", fullname), ...why },
    });
}

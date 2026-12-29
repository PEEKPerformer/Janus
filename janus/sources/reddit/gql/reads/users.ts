import { decode } from "html-entities";

import type { OwnPostList, UserContentKind } from "../../../../core/adapter";
import {
  ForbiddenError,
  NotFoundError,
  ParseError,
} from "../../../../core/errors";
import type { Comment, Post, User } from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import {
  b64encode,
  FULLNAME,
  gqlAfter,
  gqlNextCursor,
  parseCursor,
  tagCursor,
  type ParsedCursor,
} from "../../cursor";
import { finalAnswer, isFinal, isRefused, preflight } from "../../routeMarks";
import { nestedFailure } from "../classify";
import type { GqlCtx, GqlResult } from "../context";
import { GqlAuthError, GqlSchemaError, isGqlHashDead } from "../errors";
import { partialPostFromCellGroup } from "../mappers/cells";
import { mapGqlPostNodes } from "../mappers/post";
import { parseGqlTimeMs } from "../mappers/shared";
import { mapGqlUser } from "../mappers/user";
import type { GqlOpName } from "../operations";
import { sduiElements, sduiPostIds } from "../sdui";
import { feedSort, feedTime, POST_FRAGMENT_VARIABLES } from "../vars";
import { gqlCommentsByIds } from "./comments";
import { gqlUserProfile } from "./lookup";
import { gqlPostsByIds } from "./posts";

/**
 * Profiles and their tabs through Reddit's app GraphQL (after Hydra's
 * api/gql/User.ts), plus the signed-in account's own lists: saved, upvoted,
 * downvoted and hidden.
 *
 * A profile's lists carry ids, not content: the posts tab is an SDUI feed
 * hydrated with PostsByIds, and the comments tab lists previews hydrated
 * with LiveCommentsByIds, so a page is two requests. Their cursors are
 * base64 of the last item's fullname, the value JSON's `after` takes, so a
 * tab hands out the plain fullname and can move between routes mid-scroll.
 *
 * The app has no mixed feed, so the overview merges the two lists by date
 * (a `gqo:` cursor), and saved runs saved posts, then saved comments (a
 * `gqs:` cursor). Neither cursor leaves this route.
 *
 * gql-fed ignores a variable a document doesn't declare, so a misspelled
 * one fails quietly: the posts list's time window is `time`, the comments
 * list's is `range`. The builders below are snapshot-tested for that.
 */

/** Pages of unavailable items to read past before calling a list ended. */
const MAX_PAGES = 5;
/**
 * SubmittedComments honours `pageSize`. The app sends 25 and 50 worked;
 * larger sizes weren't tried.
 */
const COMMENT_PAGE = { min: 25, max: 50 };
/** A profile pins at most a handful of posts, all at the top of page 1. */
const MAX_PINS = 4;

const cantContinue = (): never => {
  throw preflight(new ParseError("Reddit's app API can't continue this."));
};

/** Reddit's "not found" about the user, in getUser's words. */
const userGone = (e: unknown) =>
  e instanceof NotFoundError && !isFinal(e)
    ? new NotFoundError("User not found.")
    : e;

// ── Variables ───────────────────────────────────────────────────────────────

/**
 * SubmittedPostsFeedSdui: newest first unless told otherwise, with the time
 * window as `time`, sent only with the sorts that take one. Reddit picks
 * the page size (25).
 */
export function submittedPostsVariables(
  username: string,
  o: { sort?: string; time?: string; after?: string } = {},
): Record<string, unknown> {
  const time = feedTime(o.sort, o.time);
  return {
    username,
    sort: feedSort(o.sort, "NEW"),
    ...(time && { time }),
    ...(o.after && { after: o.after }),
  };
}

/**
 * SubmittedComments: the user as `name`, the time window as **`range`**
 * (`time` would be ignored, giving all time), and a page size.
 */
export function submittedCommentsVariables(
  name: string,
  o: { sort?: string; time?: string; limit?: number; after?: string } = {},
): Record<string, unknown> {
  const range = feedTime(o.sort, o.time);
  const pageSize = Math.min(
    COMMENT_PAGE.max,
    Math.max(COMMENT_PAGE.min, Math.floor(o.limit ?? COMMENT_PAGE.min)),
  );
  return {
    name,
    sort: feedSort(o.sort, "NEW"),
    ...(range && { range }),
    pageSize,
    ...(o.after && { after: o.after }),
  };
}

/**
 * UpvotedPosts, and DownvotedPosts and HiddenPosts, which take the same: the
 * post flags, so their posts come back as PostsByIds' do.
 */
export function upvotedVariables(after?: string): Record<string, unknown> {
  return { ...POST_FRAGMENT_VARIABLES, pageSize: 25, ...(after && { after }) };
}

// ── Lists ───────────────────────────────────────────────────────────────────

/** One row of a list, before hydration. */
interface Row {
  id: string;
  /** Epoch ms. A row without a date takes the one before it. */
  at: number;
  pinned?: boolean;
  /** A post's SDUI cell group, for the degraded fallback. */
  group?: any;
  /** A comment's post title, which LiveCommentsByIds doesn't send. */
  title?: string;
}

interface List {
  rows: Row[];
  endCursor?: string | null;
  hasNextPage?: boolean | null;
}

const hasNext = (l: List | undefined) =>
  !!l && l.hasNextPage !== false && !!l.endCursor;

/** Dates every row, a missing one from the row before, so the list stays ordered. */
function dated(rows: (Omit<Row, "at"> & { at?: number })[]): Row[] {
  let last = Number.POSITIVE_INFINITY;
  return rows.map((r) => ({ ...r, at: (last = r.at ?? last) }));
}

/** The posts on an SDUI page (a profile's posts, saved posts). */
function sduiList(op: GqlOpName, res: GqlResult<any>, root: string): List {
  const { edges, pageInfo } = sduiElements(op, res, root);
  const groups = new Map(edges.map((e) => [e?.node?.groupId, e?.node]));
  const rows = sduiPostIds(edges).map((id) => {
    const group = groups.get(id);
    const meta = (Array.isArray(group?.cells) ? group.cells : []).find(
      (c: any) => c?.__typename === "MetadataCell",
    );
    const status = Array.isArray(meta?.statusIndicators)
      ? meta.statusIndicators
      : [];
    return {
      id,
      at: parseGqlTimeMs(meta?.createdAt),
      pinned: status.includes("PINNED"),
      group,
    };
  });
  return { rows: dated(rows), ...pageInfo };
}

/** A comment list's previews (a profile's comments, saved comments). */
function commentList(list: any): List {
  const nodes: any[] = (Array.isArray(list?.edges) ? list.edges : []).map(
    (e: any) => e?.node,
  );
  const rows = nodes
    .filter(
      (n) =>
        n?.__typename === "Comment" &&
        typeof n.id === "string" &&
        FULLNAME.test(n.id),
    )
    .map((n) => ({
      id: n.id as string,
      at: parseGqlTimeMs(n.createdAt),
      title: typeof n.postInfo?.title === "string" ? n.postInfo.title : "",
    }));
  return { rows: dated(rows), ...(list?.pageInfo ?? {}) };
}

/** A list Reddit sent no part of: the error on its path, else a schema miss. */
const missingList = (op: string, res: GqlResult<any>, path: string[]) =>
  nestedFailure(op, res.errors, path) ??
  new GqlSchemaError(op, "no_data", { errors: res.errors });

async function listPosts(
  ctx: GqlCtx,
  name: string,
  after?: string,
): Promise<List> {
  const op = "SubmittedPostsFeedSdui";
  const res = await ctx.run(op, submittedPostsVariables(name, { after }));
  try {
    return sduiList(op, res, "profileFeed");
  } catch (e) {
    // No such user is NOT_FOUND on the feed's elements.
    throw userGone(e);
  }
}

async function listComments(
  ctx: GqlCtx,
  name: string,
  after: string | undefined,
  limit: number | undefined,
): Promise<List> {
  const op = "SubmittedComments";
  // No such user is a null root: classify's NotFoundError (not_found).
  const res = await ctx
    .run(op, submittedCommentsVariables(name, { after, limit }))
    .catch((e) => {
      throw userGone(e);
    });
  const redditor = res.data.redditorInfoByName;
  // A suspended or deleted account comes back with no comments to list.
  if (redditor?.__typename !== "Redditor")
    throw new NotFoundError("User not found.");
  if (!redditor.comments)
    throw missingList(op, res, ["redditorInfoByName", "comments"]);
  return commentList(redditor.comments);
}

async function listSavedPosts(ctx: GqlCtx, after?: string): Promise<List> {
  const op = "SavedPostsFeedSdui";
  return sduiList(op, await ctx.run(op, after ? { after } : {}), "savedV3");
}

async function listSavedComments(ctx: GqlCtx, after?: string): Promise<List> {
  const op = "SavedComments";
  // A null identity is classify's NotAuthenticatedError (not_authenticated).
  const res = await ctx.run(op, after ? { after } : {});
  const list = res.data.identity?.savedComments;
  if (!list) throw missingList(op, res, ["identity", "savedComments"]);
  return commentList(list);
}

// ── Hydration ───────────────────────────────────────────────────────────────

/** A PostsByIds failure that leaves the posts to the list's cells. */
const postsByIdsBroken = (e: unknown) =>
  isGqlHashDead(e) || (e instanceof GqlSchemaError && isRefused(e));

/**
 * The listed posts, in order, null where Reddit has none to show (removed,
 * unavailable). If PostsByIds itself is broken while the list answers, the
 * posts are built from their cells instead, marked partial, as feeds do.
 */
async function hydratePosts(
  ctx: GqlCtx,
  rows: Row[],
): Promise<(Post | null)[]> {
  if (!rows.length) return [];
  try {
    return await gqlPostsByIds(
      ctx,
      rows.map((r) => r.id),
    );
  } catch (e) {
    if (!postsByIdsBroken(e)) throw e;
    ctx.event({
      kind: "op",
      op: "PostsByIds",
      outcome: "partial_data",
      code: "cells",
    });
    const posts = rows.map((r) => partialPostFromCellGroup(r.group) ?? null);
    ctx.remember(shown(posts));
    return posts;
  }
}

/**
 * The listed comments, in order, null where Reddit has none to show
 * (deleted, or gone since it was listed). Each gets its post's title from
 * the list, decoded as the JSON route decodes `link_title`. The community
 * comes from the permalink (mapGqlStandaloneComment).
 */
async function hydrateComments(
  ctx: GqlCtx,
  rows: Row[],
): Promise<(Comment | null)[]> {
  const comments = await gqlCommentsByIds(
    ctx,
    rows.map((r) => r.id),
  );
  return comments.map((c, i) => {
    const title = rows[i].title;
    if (c?.context && title) c.context.postTitle = decode(title);
    return c;
  });
}

function shown<T>(items: (T | null)[]): T[] {
  return items.filter((x): x is T => x !== null);
}

/**
 * Comment rows carry no community icon. One from a post on the same page
 * in that community fills it in, as on the JSON route.
 */
function backfillIcons(items: (Post | Comment)[]): (Post | Comment)[] {
  const icons = new Map<string, string>();
  for (const item of items)
    if ("title" in item && item.community.icon)
      icons.set(item.community.id.toLowerCase(), item.community.icon);
  for (const item of items) {
    const ref = "title" in item ? undefined : item.context?.community;
    if (ref && !ref.icon) ref.icon = icons.get(ref.id.toLowerCase());
  }
  return items;
}

/**
 * Why a profile's first page came back empty. Reddit hides (or curates) a
 * profile's history without an error, where JSON answers 403, and the
 * profile screen offers its archive recovery on that 403. So it's said the
 * same way here, as a final answer: another route would give it too.
 */
async function explainEmpty(
  ctx: GqlCtx,
  name: string,
): Promise<Page<Post | Comment>> {
  const node = await gqlUserProfile(ctx, name);
  if (!node || node.__typename === "DeletedRedditor")
    throw new NotFoundError("User not found.");
  if (node.__typename === "Redditor" && node.isProfileContentFiltered === true)
    throw finalAnswer(new ForbiddenError("This profile hides its history."));
  return { items: [] };
}

// ── Posts and comments tabs ─────────────────────────────────────────────────

/**
 * Where a posts or comments tab resumes: a fullname of its kind (either
 * route's), or one of this route's `g:` cursors.
 */
function tabAfter(
  cursor: ParsedCursor | undefined,
  prefix: "t1_" | "t3_",
): string | undefined {
  if (!cursor) return undefined;
  if (
    cursor.route === "neutral" &&
    !cursor.value.toLowerCase().startsWith(prefix)
  )
    cantContinue();
  return gqlAfter(cursor) ?? cantContinue();
}

/**
 * One page of a posts or comments tab. A page whose items are all
 * unavailable is read past rather than handed back empty, which the UI
 * takes for the end (up to 5 pages). The cursor is the list's own, so
 * dropped items aren't asked for again.
 */
async function tab(
  ctx: GqlCtx,
  name: string,
  page: { cursor?: ParsedCursor },
  prefix: "t1_" | "t3_",
  read: (after?: string) => Promise<{ list: List; items: (Post | Comment)[] }>,
): Promise<Page<Post | Comment>> {
  let after = tabAfter(page.cursor, prefix);
  for (let n = 0; n < MAX_PAGES; n++) {
    const { list, items } = await read(after);
    const nextCursor = gqlNextCursor(list.endCursor, {
      hasNextPage: list.hasNextPage,
    });
    if (items.length) return { items, nextCursor };
    if (!nextCursor)
      return page.cursor ? { items: [] } : explainEmpty(ctx, name);
    after = gqlAfter(parseCursor(nextCursor));
  }
  return { items: [] };
}

// ── Overview ────────────────────────────────────────────────────────────────

/**
 * Where each list of the overview stands: "" at its start, the fullname of
 * the last row shown, or null once every row has been shown.
 */
interface OverviewState {
  p: string | null;
  c: string | null;
}

function overviewState(cursor: ParsedCursor | undefined): OverviewState {
  if (!cursor) return { p: "", c: "" };
  if (cursor.tag !== "gqo") cantContinue();
  let s: any;
  try {
    s = JSON.parse(cursor.value);
  } catch {
    return cantContinue();
  }
  const valid = (v: unknown, prefix: string) =>
    v === null ||
    v === "" ||
    (typeof v === "string" &&
      FULLNAME.test(v) &&
      v.toLowerCase().startsWith(prefix));
  if (!s || typeof s !== "object" || !valid(s.p, "t3_") || !valid(s.c, "t1_"))
    cantContinue();
  return { p: s.p, c: s.c };
}

/**
 * How many of page 1's leading posts are pins. Pins lead every sort, so
 * besides their PINNED marker they show as posts older than one after
 * them.
 */
function leadingPins(rows: Row[]): number {
  let n = 0;
  while (n < rows.length && rows[n].pinned) n++;
  for (let i = Math.min(MAX_PINS, rows.length - 1) - 1; i >= n; i--)
    if (rows[i].at < rows[i + 1].at) return i + 1;
  return n;
}

/** The rows at or after `frontier`: a prefix, since a list is newest first. */
function upTo(rows: Row[], frontier: number): Row[] {
  const end = rows.findIndex((r) => r.at < frontier);
  return end < 0 ? rows : rows.slice(0, end);
}

/** Newest first; a post before a comment of the same second. */
function mergeByDate(posts: Row[], comments: Row[]): Row[] {
  const out: Row[] = [];
  let i = 0;
  let j = 0;
  while (i < posts.length || j < comments.length)
    if (
      j >= comments.length ||
      (i < posts.length && posts[i].at >= comments[j].at)
    )
      out.push(posts[i++]);
    else out.push(comments[j++]);
  return out;
}

/** Where a list goes next, given the rows of its page that were shown. */
function advance(
  at: string | null,
  list: List | undefined,
  rows: Row[],
  taken: Row[],
  prefix: string,
): string | null {
  if (at === null || !list) return null;
  if (taken.length === rows.length && !hasNext(list)) return null;
  if (taken.length) return taken[taken.length - 1].id;
  if (!rows.length) {
    // A page with nothing to merge (in practice never): step past it by
    // its own cursor, or stop that list if the cursor isn't a fullname.
    const next = gqlNextCursor(list.endCursor);
    return next?.startsWith(prefix) ? next : null;
  }
  return at;
}

/**
 * One step of the overview: a page of each list that has rows left (in
 * parallel), merged by date before anything is hydrated.
 *
 * A list that goes on may still hold rows newer than the oldest it sent, so
 * the frontier is the newest of those oldest rows: everything at or after
 * it is shown, newest first, and the rest waits for the next step. The
 * list that set the frontier is shown whole, so each step moves on; the
 * rows held back are fetched again, never shown twice.
 *
 * Pins lead the posts list's first page whatever their date. They're shown
 * first on the overview's first step, never count toward the frontier, and
 * are dropped when a later step reads that first page again.
 */
async function overviewStep(
  ctx: GqlCtx,
  name: string,
  state: OverviewState,
  o: { showPins: boolean; limit?: number },
): Promise<{ items: (Post | Comment)[]; state: OverviewState }> {
  const [posts, comments] = await Promise.all([
    state.p === null
      ? undefined
      : listPosts(ctx, name, state.p ? b64encode(state.p) : undefined),
    state.c === null
      ? undefined
      : listComments(
          ctx,
          name,
          state.c ? b64encode(state.c) : undefined,
          o.limit,
        ),
  ]);
  let postRows = posts?.rows ?? [];
  let pins: Row[] = [];
  if (state.p === "") {
    const n = leadingPins(postRows);
    if (o.showPins) pins = postRows.slice(0, n);
    postRows = postRows.slice(n);
  }
  const commentRows = comments?.rows ?? [];

  let frontier = Number.NEGATIVE_INFINITY;
  for (const [list, rows] of [
    [posts, postRows],
    [comments, commentRows],
  ] as const)
    if (hasNext(list))
      frontier = Math.max(
        frontier,
        rows.length
          ? Math.min(...rows.map((r) => r.at))
          : Number.POSITIVE_INFINITY,
      );
  const takenPosts = upTo(postRows, frontier);
  const takenComments = upTo(commentRows, frontier);

  // One PostsByIds and one LiveCommentsByIds, for the rows shown only.
  const postsShown = [...pins, ...takenPosts];
  const [hydratedPosts, hydratedComments] = await Promise.all([
    hydratePosts(ctx, postsShown),
    hydrateComments(ctx, takenComments),
  ]);
  const byId = new Map<string, Post | Comment>();
  postsShown.forEach((r, i) => {
    const p = hydratedPosts[i];
    if (p) byId.set(r.id, p);
  });
  takenComments.forEach((r, i) => {
    const c = hydratedComments[i];
    if (c) byId.set(r.id, c);
  });
  const items = [...pins, ...mergeByDate(takenPosts, takenComments)]
    .map((r) => byId.get(r.id))
    .filter((x): x is Post | Comment => x !== undefined);

  return {
    items,
    state: {
      p: advance(state.p, posts, postRows, takenPosts, "t3_"),
      c: advance(state.c, comments, commentRows, takenComments, "t1_"),
    },
  };
}

async function overview(
  ctx: GqlCtx,
  name: string,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Post | Comment>> {
  let state = overviewState(page.cursor);
  for (let n = 0; n < MAX_PAGES; n++) {
    const step = await overviewStep(ctx, name, state, {
      // Pins show once, on the overview's first page.
      showPins: !page.cursor && n === 0,
      limit: page.limit,
    });
    state = step.state;
    const nextCursor =
      state.p === null && state.c === null
        ? undefined
        : tagCursor("gqo", JSON.stringify(state));
    if (step.items.length)
      return { items: backfillIcons(step.items), nextCursor };
    if (!nextCursor)
      return page.cursor ? { items: [] } : explainEmpty(ctx, name);
  }
  return { items: [] };
}

// ── Saved ───────────────────────────────────────────────────────────────────

function savedPhase(cursor: ParsedCursor | undefined): {
  phase: "p" | "c";
  after?: string;
} {
  if (!cursor) return { phase: "p" };
  if (cursor.tag !== "gqs") cantContinue();
  const m = /^([pc]):(.*)$/.exec(cursor.value) ?? cantContinue();
  return { phase: m[1] as "p" | "c", after: m[2] || undefined };
}

/**
 * The signed-in account's saved posts, then its saved comments. JSON mixes
 * them by when they were saved, which the app API doesn't say, so the
 * order differs from the JSON route's; the set is the same. The lists
 * always belong to the token's account, whatever profile asks, so only
 * the account's own profile may show them.
 */
async function saved(
  ctx: GqlCtx,
  name: string,
  page: { cursor?: ParsedCursor },
): Promise<Page<Post | Comment>> {
  const me = ctx.account();
  if (me.isGuest) throw preflight(new GqlAuthError("SavedPostsFeedSdui"));
  if (name.toLowerCase() !== me.username.toLowerCase())
    throw finalAnswer(
      new ForbiddenError("Saved items are private to their account."),
    );
  let { phase, after } = savedPhase(page.cursor);
  for (let n = 0; n < MAX_PAGES; n++) {
    if (phase === "p") {
      const list = await listSavedPosts(ctx, after);
      const posts = shown(await hydratePosts(ctx, list.rows));
      const more = hasNext(list);
      if (posts.length)
        return {
          items: posts,
          nextCursor: tagCursor("gqs", more ? `p:${list.endCursor}` : "c:"),
        };
      if (more) {
        after = list.endCursor!;
      } else {
        // No saved posts left to show: the comments start on this page.
        phase = "c";
        after = undefined;
      }
      continue;
    }
    const list = await listSavedComments(ctx, after);
    const comments = shown(await hydrateComments(ctx, list.rows));
    const nextCursor = hasNext(list)
      ? tagCursor("gqs", `c:${list.endCursor}`)
      : undefined;
    if (comments.length || !nextCursor) return { items: comments, nextCursor };
    after = list.endCursor!;
  }
  return { items: [] };
}

// ── Entry points ────────────────────────────────────────────────────────────

/** A profile, for getUser: UserProfile, kept a minute for the tabs. */
export async function gqlUser(ctx: GqlCtx, name: string): Promise<User> {
  return mapGqlUser(await gqlUserProfile(ctx, name), name);
}

/**
 * A profile tab, for getUserContent. Posts and comments resume from a
 * plain fullname (either route's) or a `g:` cursor, the overview only from
 * its `gqo:` cursor and saved only from its `gqs:` one.
 */
export async function gqlUserContent(
  ctx: GqlCtx,
  name: string,
  kind: UserContentKind,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Post | Comment>> {
  switch (kind) {
    case "posts":
      return tab(ctx, name, page, "t3_", async (after) => {
        const list = await listPosts(ctx, name, after);
        return { list, items: shown(await hydratePosts(ctx, list.rows)) };
      });
    case "comments":
      return tab(ctx, name, page, "t1_", async (after) => {
        const list = await listComments(ctx, name, after, page.limit);
        return { list, items: shown(await hydrateComments(ctx, list.rows)) };
      });
    case "saved":
      return saved(ctx, name, page);
    default:
      return overview(ctx, name, page);
  }
}

/** Each of the account's own post lists: its op, and its field on `identity`. */
const OWN_LISTS = {
  upvoted: { op: "UpvotedPosts", field: "upvotedPosts" },
  downvoted: { op: "DownvotedPosts", field: "downvotedPosts" },
  hidden: { op: "HiddenPosts", field: "hiddenPosts" },
} as const satisfies Record<OwnPostList, { op: GqlOpName; field: string }>;

/**
 * The signed-in account's upvoted, downvoted or hidden posts. The lists send
 * whole posts, so a page is one request. Their cursors' format isn't verified
 * (signed in only), so it stays a `g:` cursor and a list never resumes from
 * JSON's.
 */
export async function gqlOwnPosts(
  ctx: GqlCtx,
  which: OwnPostList,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Post>> {
  let after = page.cursor
    ? page.cursor.tag === "g"
      ? page.cursor.value
      : cantContinue()
    : undefined;
  const { op, field } = OWN_LISTS[which];
  for (let n = 0; n < MAX_PAGES; n++) {
    // A null identity is classify's NotAuthenticatedError (not_authenticated).
    const res = await ctx.run(op, upvotedVariables(after));
    const list = res.data.identity?.[field];
    if (!list) throw missingList(op, res, ["identity", field]);
    const edges: any[] = Array.isArray(list.edges) ? list.edges : [];
    const items = ctx.remember(mapGqlPostNodes(edges.map((e) => e?.node)));
    const end: string | undefined = list.pageInfo?.endCursor || undefined;
    const nextCursor =
      end && list.pageInfo?.hasNextPage !== false
        ? tagCursor("g", end)
        : undefined;
    if (items.length || !nextCursor) return { items, nextCursor };
    after = end;
  }
  return { items: [] };
}

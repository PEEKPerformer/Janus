/**
 * LemmyAdapter — implements the unified SourceAdapter over Lemmy's v3 REST API.
 * The browse path (feed / post / comments) + community lookup + federation
 * resolve are fully implemented and work anonymously. Writes (vote/save/etc.)
 * require a JWT and throw a typed NotAuthenticatedError until accounts land.
 *
 * Hits the documented v3 API directly via an injectable `fetchJson` (pure +
 * testable). Behind the SourceAdapter boundary this is swappable for the
 * `threadiverse` client later (for Lemmy v0/v1/PieFed) with no UI changes.
 */

import { priorityView, type RequestPriority } from "../../core/requestBudget";
import type {
  SourceAdapter,
  AccountRef,
  LoginChallenge,
  LoginInput,
  SecretBundle,
  FeedQuery,
  SubmitPostInput,
  EditPostInput,
  JanusFile,
  SearchKind,
  UserContentKind,
  VoteResult,
  ResolvedRemote,
  ModAction,
  ReportOptions,
  InboxView,
  UnreadCounts,
} from "../../core/adapter";
import { InstanceMismatchError } from "../../core/adapter";
import type {
  Post,
  Comment,
  Community,
  User,
  Notification,
  Conversation,
  DirectMessage,
  AuthorRef,
  LoadMoreRef,
} from "../../core/model";
import type { Page, PageRequest } from "../../core/pagination";
import { hangContinuation, missingReplies } from "../../core/comment-tree";
import { Vote } from "../../core/vote";
import { parseId, buildId, dedupKey, type JanusId } from "../../core/ids";
import {
  CapabilityError,
  JanusError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
} from "../../core/errors";
import { LEMMY_CAPABILITIES } from "./capabilities";
import {
  mapLemmyPost,
  mapLemmyComment,
  mapLemmyCommunity,
  isThreadiverseCommunity,
  mapLemmyPerson,
  lid,
  handle,
  lemmyTime,
  markdown,
  commentBody,
  drawnImage,
  LEMMY_SOURCE,
} from "./mappers";
import { readEmojiCache, writeEmojiCache } from "./emojiCache";
import {
  SITE_INFO_TTL_MS,
  forgetCachedIdentity,
  readCachedIdentity,
  readSiteInfo,
  siteInfoFromResponse,
  writeCachedIdentity,
  writeSiteInfo,
  type LemmySiteInfo,
} from "./siteCache";

/** Levels a comment tree is asked for, the most Lemmy's own site asks. */
const TREE_DEPTH = 8;
/** Comments Lemmy sends of a tree, whatever `limit` says; it has no page 2. */
const TREE_CAP = 300;
/** Comments a page of the flat list holds at most. */
const PAGE_CAP = 50;
/** New roots one "Load more comments" is after, and the pages it may read. */
const ROOTS_A_TAP = 20;
const ROOT_PAGES = 4;
/** …while it has found none yet, and how many of those it asks for at once. */
const ROOT_SEARCH_PAGES = 24;
const PAGES_AT_ONCE = 4;

/** Public URL for a pict-rs upload result. */
export function pictrsUrl(instance: string, file: string): string {
  return `https://${instance}/pictrs/image/${file}`;
}

/** Minimal multipart-capable fetch (global fetch by default; injectable for tests). */
/**
 * Sent on every Lemmy request. iOS's default UA ("Janus/x CFNetwork/y
 * Darwin/z") gets the connection dropped by lemmy.ml — it rejects any UA
 * containing "CFNetwork" — so this must never contain that token.
 */
export const LEMMY_USER_AGENT =
  "Janus/1.0 (iOS; +https://github.com/PEEKPerformer/Janus)";

export type UploadFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: FormData },
) => Promise<{ json: () => Promise<any>; status?: number; ok?: boolean }>;

export interface FetchJsonInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** Request-budget tier (default: ambient, else interactive). */
  priority?: RequestPriority;
}
export type FetchJson = (url: string, init?: FetchJsonInit) => Promise<any>;

export interface LemmyAdapterDeps {
  instance: string; // e.g. "lemmy.world"
  fetchJson: FetchJson;
  account?: AccountRef;
  jwt?: string;
  /** Multipart upload fetch (defaults to global fetch); injectable for tests. */
  uploadFetch?: UploadFetch;
}

/** unified feed sort id (+ time window) -> Lemmy SortType. */
function lemmySort(sort?: string, timeWindow?: string): string {
  switch (sort) {
    case "hot":
      return "Hot";
    case "new":
      return "New";
    case "mostcomments":
      return "MostComments";
    case "controversial":
      return "Controversial";
    case "scaled":
      return "Scaled";
    case "top": {
      const map: Record<string, string> = {
        hour: "TopHour",
        day: "TopDay",
        week: "TopWeek",
        month: "TopMonth",
        year: "TopYear",
        all: "TopAll",
      };
      return map[timeWindow ?? "day"] ?? "TopDay";
    }
    default:
      return "Active";
  }
}

/**
 * Lemmy 1.0 still answers most of /api/v3, but not these: the inbox and
 * private messages. They come back as a 404, like something deleted.
 */
const V1_DROPPED =
  /\/api\/v3\/(?:user\/(?:replies|mention)\b|private_message\b|comment\/mark_as_read)/;

/** After a failed /site load, how long downvotes fail open before retrying. */
const SITE_RETRY_MS = 10 * 60_000;

/** The reasons Lemmy gives for refusing the account rather than the request. */
const SESSION_REFUSED =
  /not_logged_in|incorrect_login|invalid_?auth|jwt|^Lemmy: (?:site_ban|person_is_banned_from_site|deleted)$/i;

/**
 * Lemmy refused the token (vs. couldn't be reached / no such route). 0.19
 * says so with a 401, or a 400 and its reason (a banned account's
 * "site_ban"). Every other failure is a 400 as well, being throttled
 * included, and so is one from something in front of Lemmy: those say
 * nothing about the token.
 */
function isRejectedAuth(e: unknown): boolean {
  if (e instanceof NotAuthenticatedError) return true;
  if (e instanceof Error && SESSION_REFUSED.test(e.message)) return true;
  return e instanceof NetworkError && e.status === 401;
}

/** /site `custom_emojis` rows -> insertable CustomEmoji. */
function mapCustomEmojis(raw: any[]): import("../../core/model").CustomEmoji[] {
  return raw.map((row) => {
    const e = row?.custom_emoji ?? row ?? {};
    const shortcode: string = e.shortcode ?? "";
    const url: string = e.image_url ?? "";
    const keywords: string[] = Array.isArray(row?.keywords)
      ? row.keywords
          .map((k: any) => (typeof k === "string" ? k : k?.keyword))
          .filter(Boolean)
      : [];
    return {
      shortcode,
      url,
      category: e.category || undefined,
      altText: e.alt_text || undefined,
      keywords,
      markdown: `![${shortcode}](${url} "emoji ${shortcode}")`,
    };
  });
}

function guestAccount(instance: string): AccountRef {
  return {
    id: buildId({
      source: "lemmy",
      instance,
      kind: "user",
      nativeId: "__guest__",
    }),
    source: "lemmy",
    instance,
    username: "Guest",
    isGuest: true,
  };
}

export class LemmyAdapter implements SourceAdapter {
  readonly source = "lemmy" as const;
  readonly instance: string;
  readonly capabilities = LEMMY_CAPABILITIES;
  account: AccountRef;

  private readonly fetchJson: FetchJson;
  private readonly uploadFetch: UploadFetch;
  private jwt?: string;
  private readonly base: string;
  // Facts derived from /site (see siteCache.ts): memory -> disk -> network.
  private siteInfo?: LemmySiteInfo;
  /** When `siteInfo` was fetched (ms) — drives the background refresh. */
  private siteInfoAt = 0;
  /** The one in-flight /site request every consumer shares. */
  private siteFetch?: Promise<any>;
  /** Last background refresh attempt (at most one per TTL). */
  private siteRefreshAt = 0;
  /** Last failed blocking /site load (fail open without hammering). */
  private siteFailedAt = 0;
  private customEmojis?: import("../../core/model").CustomEmoji[]; // cached from /site
  /** Replies and mentions marked read so far: they move the unread pages. */
  private markedRead = 0;

  constructor(deps: LemmyAdapterDeps) {
    this.instance = deps.instance;
    this.fetchJson = async (url, init) => {
      try {
        return await deps.fetchJson(url, init);
      } catch (e) {
        throw e instanceof NotFoundError && V1_DROPPED.test(url) && this.isV1
          ? this.notOnV1()
          : e;
      }
    };
    this.uploadFetch =
      deps.uploadFetch ??
      ((url, init) =>
        fetch(url, {
          ...init,
          headers: {
            "User-Agent": LEMMY_USER_AGENT,
            ...(init?.headers as Record<string, string> | undefined),
          },
        }) as Promise<{ json: () => Promise<any> }>);
    this.jwt = deps.jwt;
    this.account = deps.account ?? guestAccount(deps.instance);
    this.base = `https://${deps.instance}/api/v3`;
  }

  /**
   * This adapter with every request tagged `priority` (the instance's request
   * budget tier). A live view sharing all state, for background callers.
   */
  withPriority(priority: RequestPriority): this {
    const base = this.fetchJson;
    const bound: FetchJson = (url, init) =>
      base(url, { ...init, priority: init?.priority ?? priority });
    return priorityView(this, "fetchJson", bound);
  }

  /** The instance runs Lemmy 1.0 or later, as far as we've been told. */
  private get isV1(): boolean {
    const known =
      this.siteInfo ?? readSiteInfo(this.instance, Date.now())?.value;
    return Number(known?.version?.split(".")[0]) >= 1;
  }

  /** For what 1.0 has only in its new API, which Janus doesn't speak yet. */
  private notOnV1(): NotFoundError {
    return new NotFoundError(`Not supported on ${this.instance} yet.`, {
      title: "Not in Janus yet",
      detail: `${this.instance} has moved to Lemmy 1.0, and Janus can't do this there yet. You can on its website.`,
      link: {
        label: `Open ${this.instance}`,
        url: `https://${this.instance}`,
      },
    });
  }

  private url(
    path: string,
    params: Record<string, string | number | undefined>,
  ): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    return `${this.base}${path}${q ? `?${q}` : ""}`;
  }

  private authHeaders(): Record<string, string> {
    return this.jwt ? { Authorization: `Bearer ${this.jwt}` } : {};
  }

  private requireJwt(): string {
    if (!this.jwt)
      throw new NotAuthenticatedError("Log in to a Lemmy account to do that.");
    return this.jwt;
  }

  /**
   * W2 safety net: Lemmy numeric ids only mean something on the instance that
   * minted them. Every write asserts its target ids belong to THIS adapter's
   * instance, so a write routed through the wrong account fails loudly instead
   * of landing on whatever unrelated object shares that number here.
   */
  private assertLocal(...ids: (JanusId | undefined)[]): void {
    for (const id of ids) {
      if (!id) continue;
      const inst = parseId(id).instance.toLowerCase();
      if (inst !== this.instance.toLowerCase())
        throw new InstanceMismatchError(this.instance, inst);
    }
  }

  /**
   * Authenticated write of a JSON body to a v3 endpoint. Most are POST; the
   * wrong verb is a 404, as if the endpoint didn't exist.
   */
  private async authedPost(
    path: string,
    body: object,
    method: "POST" | "PUT" = "POST",
  ): Promise<any> {
    this.requireJwt();
    return this.fetchJson(`${this.base}${path}`, {
      method,
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  // --- Feeds ----------------------------------------------------------------

  async getFeed(query: FeedQuery, page: PageRequest): Promise<Page<Post>> {
    const params: Record<string, string | number | undefined> = {
      sort: lemmySort(query.sort, query.timeWindow),
      type_: query.listingType ?? "All",
      limit: page.limit ?? 25,
      page_cursor: typeof page.cursor === "string" ? page.cursor : undefined,
    };
    if (query.communityId)
      params.community_id = parseId(query.communityId).nativeId;
    const res = await this.fetchJson(this.url("/post/list", params), {
      headers: this.authHeaders(),
      signal: page.signal,
    });
    const posts: any[] = res?.posts ?? [];
    return {
      items: posts.map((pv) => mapLemmyPost(pv, this.instance)),
      nextCursor: res?.next_page ?? undefined,
    };
  }

  async getPost(id: JanusId): Promise<Post> {
    const res = await this.fetchJson(
      this.url("/post", { id: parseId(id).nativeId }),
      {
        headers: this.authHeaders(),
      },
    );
    if (!res?.post_view) throw new NotFoundError("Post not found.");
    // GetPost returns the community's moderators; you can moderate if you're one
    // (admins can too, but that signal isn't on this response — mods cover most).
    const mods: any[] = res?.moderators ?? [];
    const canModerate =
      !this.account.isGuest &&
      mods.some((m) => m?.moderator?.id === this.myUserId);
    return mapLemmyPost(res.post_view, this.instance, canModerate);
  }

  async getComments(
    postId: JanusId,
    opts: {
      parentId?: JanusId;
      maxDepth?: number;
      sort?: string;
    } & PageRequest,
  ): Promise<Page<Comment>> {
    if (opts.parentId)
      return { items: await this.conversation(postId, opts.parentId, opts) };
    const maxDepth = opts.maxDepth ?? TREE_DEPTH;
    const rows = await this.commentRows(
      postId,
      {
        max_depth: maxDepth,
        sort: opts.sort ?? "Hot",
        limit: opts.limit ?? 50,
      },
      opts.signal,
    );
    // Already flat with `path`; the mapper derives parentId/depth and the core
    // CommentTree builder nests them — same path as Reddit.
    const items = this.threadComments(postId, rows, { deepest: maxDepth - 1 });
    // Lemmy sends a thread's roots before any reply, so a full answer of
    // nothing but roots is one that ran out before the roots did.
    if (rows.length >= TREE_CAP && items.every((c) => c.depth === 0))
      hangContinuation(items, {
        kind: "lemmy-roots",
        page: Math.floor(TREE_CAP / PAGE_CAP) + 1,
        shown: rows.map((cv) => cv.comment.id),
        sort: opts.sort,
        depth: 0,
      });
    return { items };
  }

  /** CommentViews of a post, as `/comment/list` sends them. */
  private async commentRows(
    postId: JanusId,
    params: Record<string, string | number | undefined>,
    signal?: AbortSignal,
  ): Promise<any[]> {
    const res = await this.fetchJson(
      this.url("/comment/list", {
        post_id: parseId(postId).nativeId,
        type_: "All",
        ...params,
      }),
      { headers: this.authHeaders(), signal },
    );
    return res?.comments ?? [];
  }

  /**
   * Rows as comments, with a "load more" on each whose replies were left
   * out. Lemmy says how many replies a comment has, not that it dropped
   * some, and it drops them for two reasons: they are deeper than the
   * request asked for (`deepest`, its last level), or the answer was `cut`
   * at its cap, which can be anywhere. Any other gap is a removed comment or
   * one by someone you blocked, and loading it would bring nothing.
   */
  private threadComments(
    postId: JanusId,
    rows: any[],
    {
      deepest,
      cut = rows.length >= TREE_CAP,
    }: { deepest: number; cut?: boolean },
  ): Comment[] {
    const items = rows.map((cv) => mapLemmyComment(cv, postId, this.instance));
    const missing = missingReplies(items);
    for (const c of items) {
      const missingCount = missing.get(c.id);
      if (missingCount && (cut || c.depth >= deepest))
        c.loadMore = {
          kind: "lemmy-subtree",
          parentId: Number(parseId(c.id).nativeId),
          depth: c.depth + 1,
          missingCount,
        };
    }
    return items;
  }

  /**
   * One comment where it was said: its replies, the comments it answers up
   * to the root, and what else is under that root. Lemmy has no call for the
   * way up, but the comment's own path names it, and one more request brings
   * the root's whole subtree. In one too big for that, the missing comments
   * above are read one by one, the nearest first.
   */
  private async conversation(
    postId: JanusId,
    commentId: JanusId,
    opts: { sort?: string; signal?: AbortSignal },
  ): Promise<Comment[]> {
    const native = Number(parseId(commentId).nativeId);
    const under = (parent_id: number) =>
      this.commentRows(
        postId,
        { parent_id, max_depth: TREE_DEPTH, sort: opts.sort ?? "Hot" },
        opts.signal,
      );
    const own = await under(native);
    const it = own.find((cv) => cv?.comment?.id === native);
    if (!it) throw new NotFoundError("Comment not found.");
    const above = String(it.comment.path).split(".").slice(1, -1).map(Number);
    const rows = new Map<number, any>();
    const add = (cvs: any[]) => {
      for (const cv of cvs)
        if (!rows.has(cv.comment.id)) rows.set(cv.comment.id, cv);
    };
    let cut = own.length >= TREE_CAP;
    if (above.length) {
      const tree = await under(above[0]).catch(() => []);
      add(tree);
      cut ||= !tree.length || tree.length >= TREE_CAP;
      const gaps = above.filter((id) => !rows.has(id)).slice(-TREE_DEPTH);
      const found = await Promise.all(
        gaps.map((id) =>
          this.fetchJson(this.url("/comment", { id }), {
            headers: this.authHeaders(),
            signal: opts.signal,
          }).then(
            (res) => res?.comment_view,
            () => undefined,
          ),
        ),
      );
      add(found.filter((cv) => cv?.comment?.id));
    }
    add(own);
    return this.threadComments(postId, [...rows.values()], {
      deepest: TREE_DEPTH,
      cut,
    });
  }

  /** Where a "Load more comments" that found nothing yet had got to. */
  private readonly rootsSearched = new WeakMap<LoadMoreRef, number>();

  async loadMoreComments(
    postId: JanusId,
    more: LoadMoreRef,
  ): Promise<Comment[]> {
    if (more.kind === "lemmy-roots") return this.moreRoots(postId, more);
    if (more.kind !== "lemmy-subtree") {
      throw new CapabilityError("loadMoreComments expects a lemmy LoadMoreRef");
    }
    const rows = await this.commentRows(postId, {
      parent_id: more.parentId,
      max_depth: TREE_DEPTH,
    });
    // `max_depth` counts from the parent, which is one level above the ref.
    return this.threadComments(postId, rows, {
      deepest: more.depth - 1 + TREE_DEPTH,
    });
  }

  /**
   * A big thread's further roots, off the flat list (`/comment/list` without
   * `max_depth`), which mixes every level together. New roots are kept, with
   * the replies that came along under them; the other rows are replies to
   * comments elsewhere in the thread, which have their own "load more".
   *
   * The list repeats the roots already shown and their replies first, so in a
   * talkative thread the next root can be many pages on. A tap stops after
   * {@link ROOT_PAGES} once it has any, and goes on up to
   * {@link ROOT_SEARCH_PAGES} until then, a few at a time. Still nothing is a
   * failure and not the end: the row stays, and the next tap goes on from
   * there.
   */
  private async moreRoots(
    postId: JanusId,
    more: Extract<LoadMoreRef, { kind: "lemmy-roots" }>,
  ): Promise<Comment[]> {
    const shown = new Set(more.shown);
    const rows = new Map<number, any>();
    const roots: number[] = [];
    let page = this.rootsSearched.get(more) ?? more.page;
    let read = 0;
    let ended = false;
    const goOn = () =>
      !ended &&
      roots.length < ROOTS_A_TAP &&
      read < (roots.length ? ROOT_PAGES : ROOT_SEARCH_PAGES);
    while (goOn()) {
      // One page is often enough: only a search that goes on asks for more.
      const n = roots.length
        ? 1
        : Math.min(read + 1, PAGES_AT_ONCE, ROOT_SEARCH_PAGES - read);
      const pages = await Promise.all(
        Array.from({ length: n }, (_, i) =>
          this.commentRows(postId, {
            sort: more.sort ?? "Hot",
            limit: PAGE_CAP,
            page: page + i,
          }),
        ),
      );
      read += n;
      page += n;
      for (const cv of pages.flat()) {
        const { id, path } = cv.comment;
        if (rows.has(id) || shown.has(id)) continue;
        rows.set(id, cv);
        if (String(path).split(".").length === 2) roots.push(id);
      }
      ended = pages.some((got) => got.length < PAGE_CAP);
      if (!roots.length) this.rootsSearched.set(more, page);
    }
    if (!ended && !roots.length)
      throw new NotFoundError("No further comments found yet.");
    const kept = new Set(roots);
    const wanted = [...rows.values()].filter((cv) => {
      const [, root, ...rest] = String(cv.comment.path).split(".").map(Number);
      return kept.has(root) && rest.every((id) => rows.has(id));
    });
    const items = this.threadComments(postId, wanted, {
      deepest: 0,
      cut: true,
    });
    if (!ended)
      hangContinuation(items, {
        ...more,
        page,
        shown: [...more.shown, ...roots],
      });
    return items;
  }

  // --- Communities ----------------------------------------------------------

  async getCommunity(id: JanusId): Promise<Community> {
    const res = await this.fetchJson(
      this.url("/community", { id: parseId(id).nativeId }),
      {
        headers: this.authHeaders(),
      },
    );
    if (!res?.community_view) throw new NotFoundError("Community not found.");
    return mapLemmyCommunity(res.community_view, this.instance);
  }

  /**
   * Icon lookup for the UI resolver. Lemmy has no batch community endpoint,
   * so this is `GET /community?id=` per id, at most 4 in flight. (Lemmy's
   * CommentView/PostView already embed `community.icon`, so this only runs
   * for refs that arrived without one.) A failed lookup is left out of the
   * result rather than reported as "no icon".
   */
  async getCommunityIcons(
    ids: JanusId[],
    opts?: { signal?: AbortSignal },
  ): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {};
    const queue = [...new Set(ids)];
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        if (opts?.signal?.aborted) return;
        try {
          const res = await this.fetchJson(
            this.url("/community", { id: parseId(id).nativeId }),
            { headers: this.authHeaders(), signal: opts?.signal },
          );
          const view = res?.community_view;
          if (view)
            out[id] = mapLemmyCommunity(view, this.instance).icon ?? null;
        } catch {
          /* unknown → absent */
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, worker),
    );
    return out;
  }

  async searchCommunities(
    q: string,
    page: PageRequest,
  ): Promise<Page<Community>> {
    const res = await this.fetchJson(
      // Without a sort the server answers in arbitrary order (a 0-member
      // remote copy before linux@lemmy.ml); TopAll ranks by size.
      this.url("/search", {
        q,
        type_: "Communities",
        sort: "TopAll",
        listing_type: "All",
        limit: page.limit ?? 25,
      }),
      { headers: this.authHeaders(), signal: page.signal },
    );
    const communities: any[] = res?.communities ?? [];
    return {
      items: communities
        .filter(isThreadiverseCommunity)
        .map((cv) => mapLemmyCommunity(cv, this.instance)),
    };
  }

  async getUser(id: JanusId): Promise<User> {
    const res = await this.fetchJson(
      this.url("/user", { person_id: parseId(id).nativeId }),
      {
        headers: this.authHeaders(),
      },
    );
    if (!res?.person_view) throw new NotFoundError("User not found.");
    return mapLemmyPerson(res.person_view, this.instance);
  }

  // --- Federation -----------------------------------------------------------

  /**
   * This instance's own post and comment links carry its own ids, so they
   * need no lookup (a comment's only to find its post). resolve_object goes
   * by an object's home address, which such a link isn't when the content
   * came from somewhere else.
   */
  private async resolveLocalUrl(url: string): Promise<ResolvedRemote | null> {
    const m =
      /^https?:\/\/([^/?#]+)\/(?:(post)|post\/\d+(?:\/comment)?|comment)\/(\d+)\/?(?:[?#].*)?$/i.exec(
        url.trim(),
      );
    if (!m || m[1].toLowerCase() !== this.instance.toLowerCase()) return null;
    if (m[2]) return { kind: "post", id: lid(this.instance, "post", m[3]) };
    const res = await this.fetchJson(this.url("/comment", { id: m[3] }), {
      headers: this.authHeaders(),
    });
    const view = res?.comment_view;
    if (!view) throw new NotFoundError("Comment not found.");
    return this.resolvedComment(view);
  }

  private resolvedComment(view: any): ResolvedRemote {
    return {
      kind: "comment",
      id: lid(this.instance, "comment", view.comment.id),
      postId: lid(this.instance, "post", view.comment.post_id ?? view.post.id),
    };
  }

  async resolveRemoteUrl(url: string): Promise<ResolvedRemote> {
    const local = await this.resolveLocalUrl(url);
    if (local) return local;
    const res = await this.fetchJson(this.url("/resolve_object", { q: url }), {
      headers: this.authHeaders(),
    });
    if (res?.post)
      return { kind: "post", id: lid(this.instance, "post", res.post.post.id) };
    if (res?.comment) return this.resolvedComment(res.comment);
    if (res?.community)
      return {
        kind: "community",
        id: lid(this.instance, "community", res.community.community.id),
      };
    if (res?.person)
      return {
        kind: "user",
        id: lid(this.instance, "user", res.person.person.id),
      };
    throw new NotFoundError("Could not resolve that URL.");
  }

  // --- Write (require JWT) --------------------------------------------------

  async vote(target: JanusId, vote: Vote): Promise<VoteResult> {
    this.requireJwt();
    this.assertLocal(target);
    const { kind, nativeId } = parseId(target);
    const path = kind === "comment" ? "/comment/like" : "/post/like";
    const body =
      kind === "comment"
        ? { comment_id: Number(nativeId), score: vote }
        : { post_id: Number(nativeId), score: vote };
    const res = await this.fetchJson(`${this.base}${path}`, {
      method: "POST",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const view = res?.post_view ?? res?.comment_view;
    return { score: view?.counts?.score, userVote: vote };
  }

  async save(target: JanusId, saved: boolean): Promise<void> {
    this.assertLocal(target);
    const { kind, nativeId } = parseId(target);
    const id = Number(nativeId);
    // PUT, unlike every other write here that isn't an edit.
    if (kind === "comment")
      await this.authedPost(
        "/comment/save",
        { comment_id: id, save: saved },
        "PUT",
      );
    else
      await this.authedPost("/post/save", { post_id: id, save: saved }, "PUT");
  }

  async reportContent(
    target: JanusId,
    reason: string,
    opts?: ReportOptions,
  ): Promise<void> {
    this.requireJwt();
    this.assertLocal(target);
    const { kind, nativeId } = parseId(target);
    // Lemmy rejects an empty reason (`report_reason_required`, W5). Fall back
    // to the cited rule, then a generic reason, so a report never fails on it.
    reason =
      reason.trim() || opts?.ruleReason?.trim() || "Breaks community rules";
    if (kind === "comment") {
      await this.authedPost("/comment/report", {
        comment_id: Number(nativeId),
        reason,
      });
    } else {
      await this.authedPost("/post/report", {
        post_id: Number(nativeId),
        reason,
      });
    }
  }
  async beginLogin(opts: { instance: string }): Promise<LoginChallenge> {
    void opts;
    // TOTP is optional and only known to be required after a first attempt
    // fails (Lemmy doesn't advertise it up front), so the modal always shows
    // the field as optional — same UX as Voyager.
    return { mode: "credentials", needsTotp: false };
  }

  /**
   * Username/email + password (+ optional TOTP) -> JWT, the Voyager flow.
   * Lemmy's POST /user/login returns `{ jwt }` on success. A missing jwt means
   * the credentials were rejected or a 2FA token is required; we surface that
   * as a typed error the modal can show. With the JWT in hand we hit /site to
   * learn who we are and build the AccountRef.
   */
  async completeLogin(
    input: LoginInput,
  ): Promise<{ account: AccountRef; secret: SecretBundle }> {
    if (input.mode !== "credentials") {
      throw new CapabilityError("Lemmy login expects username and password.");
    }
    let res: any;
    try {
      res = await this.fetchJson(`${this.base}/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username_or_email: input.usernameOrEmail.trim(),
          password: input.password,
          totp_2fa_token: input.totp || undefined,
        }),
      });
    } catch (e) {
      // Lemmy returns 400 with { error: "missing_totp_token" | "incorrect_login" | ... }
      const msg = e instanceof Error ? e.message : "";
      if (/totp/i.test(msg))
        throw new NotAuthenticatedError("Enter your 2FA code to continue.");
      if (/incorrect_login|password|not_found|couldnt_find/i.test(msg))
        throw new NotAuthenticatedError("Incorrect username or password.");
      throw e;
    }
    const jwt: string | undefined = res?.jwt;
    if (!jwt) {
      if (res?.error && /totp/i.test(String(res.error)))
        throw new NotAuthenticatedError("Enter your 2FA code to continue.");
      throw new NotAuthenticatedError("Incorrect username or password.");
    }
    // Only once we know whose it is: the token and the name change together,
    // or a login that fails here would post as one account under another's.
    const account = await this.fetchIdentity(jwt);
    this.jwt = jwt;
    this.account = account;
    return { account, secret: { source: "lemmy", jwt } };
  }

  async restore(secret: SecretBundle): Promise<AccountRef> {
    if (secret.source !== "lemmy")
      throw new CapabilityError("Wrong secret bundle for Lemmy.");
    const had = this.jwt;
    /** What asking came to: this account, or a refused token (a guest). */
    const settle = (account?: AccountRef): AccountRef => {
      // Somebody signed in or out here while we asked: that stands.
      if (this.jwt !== had) return this.account;
      this.jwt = account && secret.jwt;
      this.account = account ?? guestAccount(this.instance);
      return this.account;
    };
    // A recently-resolved identity for this exact JWT skips the (huge) /site:
    // the tiny /user/validate_auth (Lemmy 0.19+) proves the token still works.
    const cached = readCachedIdentity(this.instance, secret.jwt, Date.now());
    if (cached?.fresh) {
      try {
        await this.fetchJson(this.url("/user/validate_auth", {}), {
          headers: { Authorization: `Bearer ${secret.jwt}` },
        });
        return settle(cached.value);
      } catch (e) {
        if (isRejectedAuth(e)) {
          forgetCachedIdentity(this.instance, secret.jwt);
          return settle();
        }
        // Couldn't reach the instance: the token was good a moment ago, so
        // keep the session instead of signing the user out while offline.
        if (!(e instanceof NotFoundError)) return settle(cached.value);
        // 404: a pre-0.19 server without validate_auth — the full /site path.
      }
    }
    try {
      return settle(await this.fetchIdentity(secret.jwt));
    } catch (e) {
      // Stale/expired JWT — fall back to guest rather than wedging startup.
      if (isRejectedAuth(e) || e instanceof NotFoundError) return settle();
      // Offline cold start with a known identity: stay signed in.
      if (cached) return settle(cached.value);
      // Unreachable and no cached identity: NOT a rejection — never sign
      // the user out over a dead network. Rethrow so the caller can keep
      // the account (AccountManager restores it from the stored identity
      // via restoreOffline).
      throw e;
    }
  }

  /**
   * Sign in from a stored identity without the network (restore couldn't
   * reach the instance). Requests carry the stored JWT; if it turns out to
   * be revoked, that surfaces as an auth error on the first real call.
   */
  restoreOffline(secret: SecretBundle, account: AccountRef): AccountRef {
    if (secret.source !== "lemmy" || account.isGuest) return this.account;
    this.jwt = secret.jwt;
    this.account = account;
    return this.account;
  }

  /** GET /site with the JWT -> my_user identity, mapped to an AccountRef. */
  private async fetchIdentity(jwt: string): Promise<AccountRef> {
    const site = await this.requestSite({ Authorization: `Bearer ${jwt}` });
    const person = site?.my_user?.local_user_view?.person;
    // A maintenance page or a half-started server, not an answer about us.
    if (!person?.name && !site?.site_view)
      throw new NetworkError(`${this.instance} sent an empty answer.`, 502);
    if (!person?.name)
      throw new NotAuthenticatedError("Could not load your Lemmy account.");
    const account: AccountRef = {
      id: lid(this.instance, "user", person.id),
      source: "lemmy",
      instance: this.instance,
      username: person.name,
      displayName: person.display_name || undefined,
      avatarUrl: drawnImage(person.avatar),
      isGuest: false,
    };
    writeCachedIdentity(this.instance, jwt, account, Date.now());
    return account;
  }

  /**
   * Fetch /site and absorb everything cacheable from it (site facts + custom
   * emoji). Registered as THE in-flight /site request, so the emoji picker,
   * the downvote probe and a session restore never fetch it twice at once.
   */
  private requestSite(headers: Record<string, string>): Promise<any> {
    const shared: Promise<any> = this.fetchJson(this.url("/site", {}), {
      headers,
    })
      .then((site) => {
        this.absorbSite(site);
        return site;
      })
      .finally(() => {
        if (this.siteFetch === shared) this.siteFetch = undefined;
      });
    this.siteFetch = shared;
    shared.catch(() => {}); // consumers handle it; don't leak "unhandled"
    return shared;
  }

  /** The in-flight /site request if any, else a new one. */
  private fetchSite(): Promise<any> {
    return this.siteFetch ?? this.requestSite(this.authHeaders());
  }

  private absorbSite(site: any): void {
    if (!site || typeof site !== "object") return;
    const now = Date.now();
    this.siteInfo = siteInfoFromResponse(site);
    this.siteInfoAt = now;
    writeSiteInfo(this.instance, this.siteInfo, now);
    // 1.0 always sends an empty list here; that isn't the instance dropping
    // its emoji, so what we had stays for as long as the cache keeps it.
    if (
      Array.isArray(site.custom_emojis) &&
      (site.custom_emojis.length > 0 ||
        !readEmojiCache(this.instance, now)?.length)
    ) {
      this.customEmojis = mapCustomEmojis(site.custom_emojis);
      writeEmojiCache(this.instance, this.customEmojis, now);
    }
  }

  /**
   * Site facts: memory, then the disk cache at any age (a stale value is
   * served while ONE background refresh per TTL runs), then a blocking /site.
   * Throws only when nothing is cached and the network fails.
   */
  async getSiteInfo(): Promise<LemmySiteInfo> {
    const now = Date.now();
    if (!this.siteInfo) {
      const hit = readSiteInfo(this.instance, now);
      if (hit) {
        this.siteInfo = hit.value;
        this.siteInfoAt = now - hit.ageMs;
      }
    }
    if (this.siteInfo) {
      if (
        now - this.siteInfoAt > SITE_INFO_TTL_MS &&
        !this.siteFetch &&
        now - this.siteRefreshAt > SITE_INFO_TTL_MS
      ) {
        this.siteRefreshAt = now;
        void this.fetchSite().catch(() => {});
      }
      return this.siteInfo;
    }
    await this.fetchSite();
    if (!this.siteInfo) throw new NetworkError("Lemmy: empty /site response");
    return this.siteInfo;
  }

  /** Instance custom emoji for the composer picker (cached). */
  async getCustomEmojis(): Promise<import("../../core/model").CustomEmoji[]> {
    if (!this.customEmojis) {
      // Disk cache first (skips /site on cold start; hexbear has ~2.7k emoji).
      const cached = readEmojiCache(this.instance, Date.now());
      if (cached) {
        this.customEmojis = cached;
        return cached;
      }
      // Shares an in-flight /site (e.g. the downvote probe's) when there is one.
      await this.fetchSite();
      if (!this.customEmojis) {
        this.customEmojis = [];
        writeEmojiCache(this.instance, [], Date.now());
      }
    }
    return this.customEmojis;
  }

  /** Hexbear and some others disable downvotes site-wide; cached from /site. */
  async getDownvotesEnabled(): Promise<boolean> {
    // After a failed load, fail open for a while instead of re-fetching a
    // 1.7 MB response on every screen.
    if (!this.siteInfo && Date.now() - this.siteFailedAt < SITE_RETRY_MS)
      return true;
    try {
      return (await this.getSiteInfo()).downvotesEnabled;
    } catch {
      this.siteFailedAt = Date.now();
      return true; // fail open
    }
  }
  async logout(): Promise<void> {
    if (this.jwt) forgetCachedIdentity(this.instance, this.jwt);
    this.jwt = undefined;
    this.account = guestAccount(this.instance);
  }
  async getSubscriptions(): Promise<Community[]> {
    this.requireJwt();
    // Page through all subscribed communities (one /community/list page is
    // capped at `LIMIT`; a single request truncates users with more subs).
    const LIMIT = 50;
    const all: Community[] = [];
    const seen = new Set<JanusId>();
    for (let page = 1; page <= 20; page++) {
      const res = await this.fetchJson(
        this.url("/community/list", {
          type_: "Subscribed",
          limit: LIMIT,
          page,
          sort: "TopAll",
        }),
        { headers: this.authHeaders() },
      );
      const communities: any[] = res?.communities ?? [];
      // 1.0 ignores `page` and sends the first one again.
      const fresh = communities
        .map((cv) => mapLemmyCommunity(cv, this.instance))
        .filter((c) => !seen.has(c.id));
      for (const c of fresh) seen.add(c.id);
      all.push(...fresh);
      if (communities.length < LIMIT || !fresh.length) break;
    }
    return all;
  }

  async setSubscription(id: JanusId, subscribed: boolean): Promise<Community> {
    this.assertLocal(id);
    const res = await this.authedPost("/community/follow", {
      community_id: Number(parseId(id).nativeId),
      follow: subscribed,
    });
    if (!res?.community_view) throw new NotFoundError("Community not found.");
    return mapLemmyCommunity(res.community_view, this.instance);
  }

  async getTrendingCommunities(): Promise<Community[]> {
    const res = await this.fetchJson(
      // 0.19 rejects "ActiveMonthly" ("unknown variant"); "Active" ranks
      // mostly empty communities. TopMonth over All federated communities
      // is the useful "what's busy" list. Never NSFW (onboarding, Search).
      this.url("/community/list", {
        type_: "All",
        sort: "TopMonth",
        show_nsfw: "false",
        limit: 20,
      }),
      { headers: this.authHeaders() },
    );
    const communities: any[] = res?.communities ?? [];
    return communities.map((cv) => mapLemmyCommunity(cv, this.instance));
  }

  async submitPost(input: SubmitPostInput): Promise<Post> {
    this.assertLocal(input.communityId);
    const body: Record<string, unknown> = {
      name: input.title,
      community_id: Number(parseId(input.communityId).nativeId),
      nsfw: input.nsfw ?? false,
    };
    if (input.markdown) body.body = input.markdown;
    if (input.url) body.url = input.url;
    // 0.19.4+ reads alt_text; older servers ignore unknown fields.
    if (input.url && input.altText?.trim())
      body.alt_text = input.altText.trim();
    const res = await this.authedPost("/post", body);
    if (!res?.post_view) throw new NotFoundError("Post was not created.");
    return mapLemmyPost(res.post_view, this.instance);
  }

  async submitComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment> {
    this.assertLocal(input.postId, input.parentId);
    const parent = parseId(input.parentId);
    const body: Record<string, unknown> = {
      content: input.markdown,
      post_id: Number(parseId(input.postId).nativeId),
    };
    // parentId === the post means a top-level comment; a comment means a reply.
    if (parent.kind === "comment") body.parent_id = Number(parent.nativeId);
    const res = await this.authedPost("/comment", body);
    if (!res?.comment_view) throw new NotFoundError("Comment was not created.");
    return mapLemmyComment(res.comment_view, input.postId, this.instance);
  }
  async editContent(id: JanusId, markdown: string): Promise<Post | Comment> {
    this.requireJwt();
    this.assertLocal(id);
    const { kind, nativeId } = parseId(id);
    if (kind === "comment") {
      const res = await this.fetchJson(`${this.base}/comment`, {
        method: "PUT",
        headers: { ...this.authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          comment_id: Number(nativeId),
          content: markdown,
        }),
      });
      if (!res?.comment_view) throw new NotFoundError("Comment not found.");
      const postId = lid(
        this.instance,
        "post",
        res.comment_view?.post?.id ?? 0,
      );
      return mapLemmyComment(res.comment_view, postId, this.instance);
    }
    const res = await this.fetchJson(`${this.base}/post`, {
      method: "PUT",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ post_id: Number(nativeId), body: markdown }),
    });
    if (!res?.post_view) throw new NotFoundError("Post not found.");
    return mapLemmyPost(res.post_view, this.instance);
  }

  /**
   * PUT /post with only the changed fields (W33). Lemmy lets the author edit
   * the title (`name`), URL, body and NSFW flag; `url: ""` clears the link
   * (0.19.4+ `diesel_url_update`). There is no spoiler flag, so it's ignored.
   */
  async editPost(input: EditPostInput): Promise<Post> {
    this.requireJwt();
    this.assertLocal(input.id);
    const { kind, nativeId } = parseId(input.id);
    if (kind !== "post") throw new NotFoundError("Not a post.");
    const body: Record<string, unknown> = { post_id: Number(nativeId) };
    if (input.title !== undefined) body.name = input.title;
    if (input.markdown !== undefined) body.body = input.markdown;
    if (input.url !== undefined) body.url = input.url;
    if (input.nsfw !== undefined) body.nsfw = input.nsfw;
    const res = await this.fetchJson(`${this.base}/post`, {
      method: "PUT",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res?.post_view) throw new NotFoundError("Post not found.");
    return mapLemmyPost(res.post_view, this.instance);
  }

  async deleteContent(id: JanusId): Promise<void> {
    this.assertLocal(id);
    const { kind, nativeId } = parseId(id);
    if (kind === "comment") {
      await this.authedPost("/comment/delete", {
        comment_id: Number(nativeId),
        deleted: true,
      });
    } else {
      await this.authedPost("/post/delete", {
        post_id: Number(nativeId),
        deleted: true,
      });
    }
  }
  /**
   * Uploads to the instance's pict-rs store (the Voyager flow). Multipart can't
   * go through the JSON `fetchJson`, so this uses the injected `uploadFetch`
   * (defaults to global fetch) with the bearer token.
   */
  async uploadImage(
    file: JanusFile,
  ): Promise<{ url: string; deleteToken?: string }> {
    const jwt = this.requireJwt();
    const form = new FormData();
    // RN FormData accepts a {uri,name,type} file descriptor (not a DOM File).
    form.append("images[]", {
      uri: file.uri,
      name: file.name,
      type: file.mimeType,
    } as unknown as Blob);
    const res = await this.uploadFetch(
      `https://${this.instance}/pictrs/image`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${jwt}` },
        body: form,
      },
    );
    if (res.status === 413)
      throw new NetworkError(`Image too large for ${this.instance}.`, 413);
    if (res.status === 401 || res.status === 403)
      throw new NotAuthenticatedError(`Sign in to ${this.instance} to upload.`);
    if (res.status === 404 && this.isV1) throw this.notOnV1();
    let data: any;
    try {
      data = await res.json();
    } catch {
      throw new NetworkError("Image upload failed.", res.status);
    }
    const f = data?.files?.[0];
    if (!f?.file)
      throw new NetworkError(
        data?.msg === "too_large" || data?.msg === "Payload too large"
          ? `Image too large for ${this.instance}.`
          : "Image upload failed.",
        res.status,
      );
    return {
      url: pictrsUrl(this.instance, f.file),
      deleteToken: f.delete_token,
    };
  }
  async getUserContent(
    id: JanusId,
    kind: UserContentKind,
    page: PageRequest,
  ): Promise<Page<Post | Comment>> {
    const params: Record<string, string | number | undefined> = {
      person_id: parseId(id).nativeId,
      sort: "New",
      limit: page.limit ?? 25,
      page: typeof page.cursor === "number" ? page.cursor : 1,
    };
    if (kind === "saved") {
      this.requireJwt();
      // 1.0 ignores `saved_only`: it would list your own posts as saved.
      if (this.isV1) throw this.notOnV1();
      params.saved_only = "true";
    }
    const res = await this.fetchJson(this.url("/user", params), {
      headers: this.authHeaders(),
      signal: page.signal,
    });
    const posts: any[] = res?.posts ?? [];
    const comments: any[] = res?.comments ?? [];
    const mappedPosts = posts.map((pv) => mapLemmyPost(pv, this.instance));
    const mappedComments = comments.map((cv) =>
      mapLemmyComment(
        cv,
        lid(this.instance, "post", cv?.post?.id ?? 0),
        this.instance,
      ),
    );
    let items: (Post | Comment)[];
    if (kind === "posts") items = mappedPosts;
    else if (kind === "comments") items = mappedComments;
    else items = [...mappedPosts, ...mappedComments]; // overview / saved
    const nextPage = (typeof page.cursor === "number" ? page.cursor : 1) + 1;
    // 1.0 ignores `page` too: the next one would be this one again.
    const hasMore =
      !this.isV1 && (mappedPosts.length > 0 || mappedComments.length > 0);
    return { items, nextCursor: hasMore ? nextPage : undefined };
  }

  /**
   * Posts you liked: `/post/list?liked_only=true` (Lemmy 0.19+), newest
   * first, paged by `page_cursor`. Older servers ignore the flag and list
   * everything — so only rows with `my_vote: 1` count, and a page with posts
   * but no likes among them ends the listing.
   */
  async getUpvotedPosts(page: PageRequest): Promise<Page<Post>> {
    this.requireJwt();
    const res = await this.fetchJson(
      this.url("/post/list", {
        type_: "All",
        sort: "New",
        liked_only: "true",
        limit: page.limit ?? 25,
        page_cursor: typeof page.cursor === "string" ? page.cursor : undefined,
      }),
      { headers: this.authHeaders(), signal: page.signal },
    );
    const posts: any[] = res?.posts ?? [];
    const liked = posts.filter((pv) => pv?.my_vote === 1);
    // Every row liked = the server filtered; anything else = it didn't.
    const filtered = posts.length > 0 && liked.length === posts.length;
    return {
      items: liked.map((pv) => mapLemmyPost(pv, this.instance)),
      nextCursor: filtered ? (res?.next_page ?? undefined) : undefined,
    };
  }
  /**
   * Delete an uploaded pict-rs image (W14) — the user removed it before
   * posting. Lemmy 0.19's delete route is `GET /pictrs/image/delete/{token}/
   * {file}`. Best-effort: a non-JSON success body is fine; only typed failures
   * (auth / network) propagate, and callers ignore those too.
   */
  async deleteImage(ref: { url: string; deleteToken: string }): Promise<void> {
    this.requireJwt();
    const file = ref.url.split("/pictrs/image/")[1]?.split("?")[0];
    if (!file || !ref.deleteToken) return;
    try {
      await this.fetchJson(
        `https://${this.instance}/pictrs/image/delete/${encodeURIComponent(
          ref.deleteToken,
        )}/${encodeURIComponent(file)}`,
        { headers: this.authHeaders() },
      );
    } catch (e) {
      if (e instanceof JanusError) throw e;
      /* empty/non-JSON success body */
    }
  }

  async blockUser(id: JanusId, blocked: boolean): Promise<void> {
    this.assertLocal(id);
    await this.authedPost("/user/block", {
      person_id: Number(parseId(id).nativeId),
      block: blocked,
    });
  }

  async getUnreadCount(): Promise<number> {
    const { inbox, messages } = await this.getUnreadCounts();
    return inbox + messages;
  }

  /** Throws when the instance won't say: not knowing isn't zero unread. */
  async getUnreadCounts(): Promise<UnreadCounts> {
    if (!this.jwt) return { inbox: 0, messages: 0 };
    const res = await this.fetchJson(this.url("/user/unread_count", {}), {
      headers: this.authHeaders(),
    });
    return {
      inbox: (res?.replies ?? 0) + (res?.mentions ?? 0),
      messages: res?.private_messages ?? 0,
    };
  }

  async getInbox(
    filter: InboxView,
    page: PageRequest,
  ): Promise<Page<Notification>> {
    this.requireJwt();
    const limit = page.limit ?? 25;
    let pageNum = typeof page.cursor === "number" ? page.cursor : 1;
    // The server numbers the pages of what's unread NOW: read ten of page 1
    // and the first ten of page 2 move up into it. So an unread cursor also
    // says how many had been marked read when it was given out, and the next
    // page is asked for that much earlier. (A row met twice has the same id.)
    const marked = this.markedRead;
    if (filter === "unread" && typeof page.cursor === "string") {
      const [next, markedThen] = page.cursor.split("/").map(Number);
      const since = Math.max(0, marked - markedThen);
      pageNum = Math.max(1, next - Math.ceil(since / limit));
    }
    const activity = filter === "activity" || filter === "unread";
    const want = (k: "replies" | "mentions" | "messages") =>
      filter === "all" || filter === k || (activity && k !== "messages");
    const list = async (path: string, query: { sort?: string } = {}) =>
      this.fetchJson(
        this.url(path, {
          ...query,
          unread_only: filter === "unread" ? "true" : "false",
          page: pageNum,
          limit,
        }),
        { headers: this.authHeaders(), signal: page.signal },
      );
    // Asked together: one after another tripled the wait for page 1.
    const [replies, mentions, messages] = await Promise.all([
      want("replies") ? list("/user/replies", { sort: "New" }) : null,
      want("mentions") ? list("/user/mention", { sort: "New" }) : null,
      want("messages") ? list("/private_message/list") : null,
    ]);
    // The list of private messages holds the ones you sent, too. Those aren't
    // news, though one they haven't opened yet says it's unread.
    const received = (messages?.private_messages ?? []).filter(
      (pm: any) => pm?.creator?.id !== this.myUserId,
    );
    const items: Notification[] = [
      ...(replies?.replies ?? []).map((r: any) => this.mapReply(r)),
      ...(mentions?.mentions ?? []).map((m: any) => this.mapMention(m)),
      ...received.map((pm: any) => this.mapPm(pm)),
    ];
    items.sort((x, y) => y.createdAt - x.createdAt);
    const full = [
      replies?.replies,
      mentions?.mentions,
      messages?.private_messages,
    ].some((rows) => (rows?.length ?? 0) >= limit);
    const next = filter === "unread" ? `${pageNum + 1}/${marked}` : pageNum + 1;
    return { items, nextCursor: full ? next : undefined };
  }

  private mapReply(r: any): Notification {
    const c = r.comment ?? {};
    return {
      id: lid(this.instance, "message", `reply:${r.comment_reply?.id}`),
      dedupKey: dedupKey(c.ap_id ?? `reply:${r.comment_reply?.id}`),
      source: "lemmy",
      instance: this.instance,
      // A comment straight on your post has the path "0.<id>"; one under
      // your comment is longer (Voyager tells them apart the same way).
      kind:
        String(c.path ?? "").split(".").length === 2
          ? "postReply"
          : "commentReply",
      read: !!r.comment_reply?.read,
      createdAt: lemmyTime(c.published),
      author: r.creator
        ? {
            id: lid(this.instance, "user", r.creator.id),
            username: r.creator.name,
            handle: handle(
              r.creator.name,
              !!r.creator.local,
              r.creator.actor_id ?? "",
            ),
          }
        : undefined,
      subject: r.post?.name,
      body: commentBody(c),
      contextRoute: {
        source: LEMMY_SOURCE,
        instance: this.instance,
        kind: "post",
        // commentId lets the inbox open the thread AT the reply, not the root.
        params: { id: String(r.post?.id ?? ""), commentId: String(c.id ?? "") },
      },
      ext: { source: "lemmy", apId: c.ap_id, local: !!c.local },
    };
  }

  private mapMention(m: any): Notification {
    const c = m.comment ?? {};
    return {
      id: lid(this.instance, "message", `mention:${m.person_mention?.id}`),
      dedupKey: dedupKey(c.ap_id ?? `mention:${m.person_mention?.id}`),
      source: "lemmy",
      instance: this.instance,
      kind: "mention",
      read: !!m.person_mention?.read,
      createdAt: lemmyTime(c.published),
      author: m.creator
        ? {
            id: lid(this.instance, "user", m.creator.id),
            username: m.creator.name,
            handle: handle(
              m.creator.name,
              !!m.creator.local,
              m.creator.actor_id ?? "",
            ),
          }
        : undefined,
      subject: m.post?.name,
      body: commentBody(c),
      contextRoute: {
        source: LEMMY_SOURCE,
        instance: this.instance,
        kind: "post",
        params: { id: String(m.post?.id ?? ""), commentId: String(c.id ?? "") },
      },
      ext: { source: "lemmy", apId: c.ap_id, local: !!c.local },
    };
  }

  private mapPm(pm: any): Notification {
    const m = pm.private_message ?? {};
    return {
      id: lid(this.instance, "message", `pm:${m.id}`),
      dedupKey: dedupKey(m.ap_id ?? `pm:${m.id}`),
      source: "lemmy",
      instance: this.instance,
      kind: "privateMessage",
      read: !!m.read,
      createdAt: lemmyTime(m.published),
      author: pm.creator
        ? {
            id: lid(this.instance, "user", pm.creator.id),
            username: pm.creator.name,
            handle: handle(
              pm.creator.name,
              !!pm.creator.local,
              pm.creator.actor_id ?? "",
            ),
          }
        : undefined,
      body: markdown(m.content),
      ext: { source: "lemmy", apId: m.ap_id, local: true },
    };
  }

  async markRead(id: JanusId, read: boolean): Promise<void> {
    const raw = parseId(id).nativeId; // "reply:N" | "mention:N" | "pm:N"
    const [type, num] = raw.split(":");
    const n = Number(num);
    if (type === "reply" || type === "mention") {
      // Counted as it goes out: a page asked for meanwhile already lacks it.
      if (read) this.markedRead++;
      try {
        if (type === "reply")
          await this.authedPost("/comment/mark_as_read", {
            comment_reply_id: n,
            read,
          });
        else
          await this.authedPost("/user/mention/mark_as_read", {
            person_mention_id: n,
            read,
          });
      } catch (e) {
        if (read) this.markedRead--;
        throw e;
      }
    } else if (type === "pm")
      await this.authedPost("/private_message/mark_as_read", {
        private_message_id: n,
        read,
      });
  }

  async markAllRead(): Promise<void> {
    await this.authedPost("/user/mark_all_as_read", {});
  }

  async sendMessage(input: {
    to: JanusId;
    markdown: string;
    subject?: string;
  }): Promise<void> {
    // Lemmy PMs have no subject; ignore it.
    this.assertLocal(input.to);
    await this.authedPost("/private_message", {
      content: input.markdown,
      recipient_id: Number(parseId(input.to).nativeId),
    });
  }

  private get myUserId(): number {
    return Number(parseId(this.account.id).nativeId);
  }

  async moderate(target: JanusId, action: ModAction): Promise<void> {
    this.assertLocal(target);
    const parsed = parseId(target);
    const numId = Number(parsed.nativeId);
    if (parsed.kind === "post") {
      switch (action.kind) {
        case "remove":
          return void (await this.authedPost("/post/remove", {
            post_id: numId,
            removed: true,
            ...(action.reason ? { reason: action.reason } : {}),
          }));
        case "approve":
          return void (await this.authedPost("/post/remove", {
            post_id: numId,
            removed: false,
          }));
        case "lock":
          return void (await this.authedPost("/post/lock", {
            post_id: numId,
            locked: action.locked,
          }));
        case "pin":
          return void (await this.authedPost("/post/feature", {
            post_id: numId,
            featured: action.pinned,
            feature_type: "Community",
          }));
        default:
          throw new CapabilityError(`Lemmy can't ${action.kind} a post.`);
      }
    }
    if (parsed.kind === "comment") {
      switch (action.kind) {
        case "remove":
          return void (await this.authedPost("/comment/remove", {
            comment_id: numId,
            removed: true,
            ...(action.reason ? { reason: action.reason } : {}),
          }));
        case "approve":
          return void (await this.authedPost("/comment/remove", {
            comment_id: numId,
            removed: false,
          }));
        case "distinguish":
          return void (await this.authedPost("/comment/distinguish", {
            comment_id: numId,
            distinguished: action.distinguished,
          }));
        default:
          throw new CapabilityError(`Lemmy can't ${action.kind} a comment.`);
      }
    }
    throw new CapabilityError("Only posts and comments can be moderated.");
  }

  private personRef(p: any): AuthorRef {
    return {
      id: lid(this.instance, "user", p?.id ?? 0),
      username: p?.name ?? "",
      handle: handle(p?.name ?? "", !!p?.local, p?.actor_id ?? ""),
      avatarUrl: drawnImage(p?.avatar),
    };
  }

  /** PrivateMessageView → unified DirectMessage. */
  private mapDirectMessage(view: any): DirectMessage {
    const m = view?.private_message ?? {};
    const fromMe = view?.creator?.id === this.myUserId;
    return {
      id: lid(this.instance, "message", `pm:${m.id}`),
      dedupKey: dedupKey(m.ap_id ?? `pm:${m.id}`),
      source: "lemmy",
      instance: this.instance,
      read: !!m.read,
      createdAt: lemmyTime(m.published),
      from: this.personRef(view?.creator),
      to: this.personRef(view?.recipient),
      body: markdown(m.content),
      fromMe,
    };
  }

  private async fetchPrivateMessages(
    page: PageRequest,
    creatorId?: number,
  ): Promise<DirectMessage[]> {
    this.requireJwt();
    const res = await this.fetchJson(
      this.url("/private_message/list", {
        unread_only: "false",
        page: typeof page.cursor === "number" ? page.cursor : 1,
        limit: page.limit ?? 50,
        ...(creatorId ? { creator_id: creatorId } : {}),
      }),
      { headers: this.authHeaders(), signal: page.signal },
    );
    return (res?.private_messages ?? []).map((v: any) =>
      this.mapDirectMessage(v),
    );
  }

  async getConversations(page: PageRequest): Promise<Page<Conversation>> {
    const msgs = await this.fetchPrivateMessages(page);
    const byUser = new Map<string, DirectMessage[]>();
    for (const m of msgs) {
      const other = m.fromMe ? m.to : m.from;
      if (!other.username) continue;
      const arr = byUser.get(other.id) ?? [];
      arr.push(m);
      byUser.set(other.id, arr);
    }
    const items: Conversation[] = [];
    for (const [id, list] of byUser) {
      list.sort((a, b) => b.createdAt - a.createdAt);
      const last = list[0];
      items.push({
        id: id as JanusId,
        source: "lemmy",
        instance: this.instance,
        correspondent: last.fromMe ? last.to : last.from,
        lastMessage: last,
        unreadCount: list.filter((m) => !m.read && !m.fromMe).length,
      });
    }
    items.sort((a, b) => b.lastMessage.createdAt - a.lastMessage.createdAt);
    const pageNum = typeof page.cursor === "number" ? page.cursor : 1;
    return {
      items,
      nextCursor: msgs.length >= (page.limit ?? 50) ? pageNum + 1 : undefined,
    };
  }

  async getMessageThread(
    correspondentId: JanusId,
    page: PageRequest,
  ): Promise<Page<DirectMessage>> {
    // W20: /private_message/list returns messages in BOTH directions (sent
    // and received). Filtering by creator_id would keep only theirs and drop
    // your own replies on reopen, so fetch unfiltered and keep the exchange
    // between you and them, either way round.
    const theirs = parseId(correspondentId).nativeId;
    const raw = await this.fetchPrivateMessages(page);
    const msgs = raw.filter((m) =>
      m.fromMe
        ? parseId(m.to.id).nativeId === theirs
        : parseId(m.from.id).nativeId === theirs,
    );
    msgs.sort((a, b) => a.createdAt - b.createdAt);
    const pageNum = typeof page.cursor === "number" ? page.cursor : 1;
    return {
      items: msgs,
      // Paged on the RAW list: a page can hold none of this thread yet still
      // have older messages behind it.
      nextCursor: raw.length >= (page.limit ?? 50) ? pageNum + 1 : undefined,
    };
  }
  async search(
    q: string,
    kind: SearchKind,
    opts: {
      sort?: string;
      timeWindow?: string;
      communityId?: JanusId;
    } & PageRequest,
  ): Promise<Page<any>> {
    const typeMap: Record<SearchKind, string> = {
      posts: "Posts",
      comments: "Comments",
      communities: "Communities",
      users: "Users",
      all: "All",
    };
    const res = await this.fetchJson(
      this.url("/search", {
        q,
        type_: typeMap[kind] ?? "Posts",
        // All but posts default to TopAll (biggest or best first) rather than
        // Active.
        sort:
          (kind === "communities" || kind === "users" || kind === "comments") &&
          !opts.sort
            ? "TopAll"
            : lemmySort(opts.sort, opts.timeWindow),
        listing_type: "All",
        community_id: opts.communityId
          ? Number(parseId(opts.communityId).nativeId)
          : undefined,
        limit: opts.limit ?? 25,
        page: typeof opts.cursor === "number" ? opts.cursor : 1,
      }),
      { headers: this.authHeaders(), signal: opts.signal },
    );
    const posts: any[] = res?.posts ?? [];
    const comments: any[] = res?.comments ?? [];
    const communities: any[] = res?.communities ?? [];
    const users: any[] = res?.users ?? [];
    let items: any[];
    if (kind === "users")
      items = users.map((pv) => mapLemmyPerson(pv, this.instance));
    else if (kind === "comments")
      items = comments.map((cv) =>
        mapLemmyComment(
          cv,
          lid(this.instance, "post", cv?.post?.id ?? 0),
          this.instance,
        ),
      );
    else if (kind === "communities")
      items = communities
        .filter(isThreadiverseCommunity)
        .map((cv) => mapLemmyCommunity(cv, this.instance));
    else items = posts.map((pv) => mapLemmyPost(pv, this.instance));
    const cur = typeof opts.cursor === "number" ? opts.cursor : 1;
    return {
      items,
      // 1.0 ignores `page`: the next one would be this one again.
      nextCursor: items.length > 0 && !this.isV1 ? cur + 1 : undefined,
    };
  }
}

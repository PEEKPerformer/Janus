/**
 * RedditAdapter — implements the unified SourceAdapter over Reddit's web
 * `.json` endpoints via the engineered RedditTransport. The browse path
 * (feed / post / comments) is fully implemented; auth-gated writes are wired
 * but require login (which the prototype reaches anonymously, so they throw a
 * typed NotAuthenticatedError until accounts land). The rest are explicitly
 * marked not-yet-implemented rather than silently faked.
 */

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
  RecoveredComment,
  ReportOptions,
  UnreadCounts,
} from "../../core/adapter";
import { SubmissionPendingError } from "../../core/adapter";
import type {
  Post,
  Comment,
  Community,
  User,
  Notification,
  Conversation,
  DirectMessage,
  Multireddit,
  LoadMoreRef,
  CommunityRule,
  WikiPage,
  PostFlairChoice,
} from "../../core/model";
import type { Page, PageRequest } from "../../core/pagination";
import { Vote } from "../../core/vote";
import { parseId, buildId, type JanusId } from "../../core/ids";
import {
  CapabilityError,
  ForbiddenError,
  NetworkError,
  NotFoundError,
  NotAuthenticatedError,
  GatedContentError,
  RateLimitError,
  isConnectivityError,
} from "../../core/errors";
import { RedditTransport, type RedditAuth } from "./transport";
import { priorityView, type RequestPriority } from "../../core/requestBudget";
import { REDDIT_CAPABILITIES } from "./capabilities";
import {
  REDDIT_INSTANCE,
  rid,
  rkey,
  richText,
  communityRef,
  subredditIcon,
} from "./mappers/shared";
import { decode as decodeEntities } from "html-entities";
import { mapPost } from "./mappers/post";
import { parseSearchPartial, searchPartialUrl } from "./searchPage";
import {
  isRouteBlock,
  noteEmptyPage,
  noteRouteBlocked,
  noteRouteOk,
  pageFirst,
  routedTransport,
  routeOrder,
  type RouteOp,
} from "./routes";
import { challengeAnswer, isChallengePage } from "./webChallenge";
import {
  communityListingUrl,
  moreCommentsRequest,
  parseCommentsPartial,
  parseListingPartial,
  parseMoreCommentsPage,
  parseProfileListing,
  postCommentsUrl,
  type ShredditListingSort,
} from "./shredditPage";
import { mapRedditCommunity } from "./mappers/community";
import { mapRedditUser } from "./mappers/user";
import { mapRedditNotification } from "./mappers/notification";
import {
  flattenRedditMessages,
  mapRedditMessage,
  groupConversations,
  threadWith,
} from "./mappers/message";
import { flattenRedditComments } from "./mappers/comment";
import {
  archiveAuthorContent,
  archiveCommentsByIds,
  type ArchiveFetch,
  type ArchiveKind,
} from "./archiveClient";
import {
  archivedPostToPost,
  archivedCommentToComment,
} from "./mappers/archive";

const BASE = "https://www.reddit.com";
/**
 * Failures a second route wouldn't fix (a rate limit, lost signal, a
 * cancel): rethrow rather than spend more of the budget.
 */
function noFallback(e: unknown, signal?: AbortSignal): boolean {
  return (
    e instanceof RateLimitError ||
    isConnectivityError(e) ||
    (e as Error)?.name === "AbortError" ||
    !!signal?.aborted
  );
}

function guestAccount(): AccountRef {
  return {
    id: buildId({
      source: "reddit",
      instance: REDDIT_INSTANCE,
      kind: "user",
      nativeId: "__guest__",
    }),
    source: "reddit",
    instance: REDDIT_INSTANCE,
    username: "Guest",
    isGuest: true,
  };
}

function redditUser(username: string): AccountRef {
  return {
    id: buildId({
      source: "reddit",
      instance: REDDIT_INSTANCE,
      kind: "user",
      nativeId: username,
    }),
    source: "reddit",
    instance: REDDIT_INSTANCE,
    username,
    isGuest: false,
  };
}

/** Pure parser for the `/user/me/about.json` (t2) response. */
export function parseUserMe(res: any): {
  username: string;
  modhash?: string;
  isLoggedIn: boolean;
} {
  const d = res?.data ?? {};
  // `inbox_count` is only present on the authenticated user's own t2.
  return {
    username: d.name ?? "",
    modhash: d.modhash || undefined,
    isLoggedIn: d.inbox_count !== undefined,
  };
}

/**
 * The result of a reddit.com GraphQL operation (webGql), or the error it
 * means. Reddit names the result field after the operation, mostly
 * (CreatePost → createSubredditPost), so the first data field is taken when
 * the camel-cased name isn't there.
 */
export function webGqlResult(
  operation: string,
  text: string,
): Record<string, unknown> {
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    // Not JSON: a block or "prove your humanity" page.
    throw new ForbiddenError(`Reddit refused ${operation}.`);
  }
  if (j?.error?.code === "CHALLENGE_REQUIRED")
    throw new ForbiddenError(
      "Reddit wants a human check for this. Try it on reddit.com once.",
    );
  const key = operation[0].toLowerCase() + operation.slice(1);
  const data = j?.data ?? {};
  const out = data[key] ?? Object.values(data)[0];
  const code = j?.errors?.[0]?.extensions?.code;
  if (code === "NOT_AUTHENTICATED") throw new NotAuthenticatedError();
  if (code === "FORBIDDEN")
    throw new ForbiddenError(`Reddit didn't allow ${operation}.`);
  const problem =
    (Array.isArray(j?.errors) && j.errors.length) ||
    !out ||
    out.ok !== true ||
    (Array.isArray(j?.extensions?.warnings) && j.extensions.warnings.length);
  if (problem) {
    const msg =
      out?.errors?.[0]?.message ?? j?.errors?.[0]?.message ?? "rejected";
    throw new NotFoundError(`Reddit rejected ${operation}: ${msg}`);
  }
  return out as Record<string, unknown>;
}

function base36(postFullname: string): string {
  return postFullname.replace(/^t3_/, "");
}

/**
 * Classify a live comment's missing body for archive recovery. Reddit replaces
 * the body with `[removed]` when a mod/admin/automod takes it down (author stays
 * visible) and `[deleted]` when the user removes it themselves (author also goes
 * `[deleted]`). Returns null for a normal, present comment — nothing to recover.
 */
function removalReasonOf(
  c: Comment,
): "moderator-removed" | "user-deleted" | null {
  const body = c.body.text?.trim();
  if (body === "[removed]") return "moderator-removed";
  if (body === "[deleted]" || c.author.username === "[deleted]")
    return "user-deleted";
  return null;
}

function withParams(
  path: string,
  params: Record<string, string | number | undefined>,
): string {
  const qs = new URLSearchParams();
  qs.set("raw_json", "1");
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") qs.set(k, String(v));
  }
  return `${BASE}${path}.json?${qs.toString()}`;
}

/** Multipart-capable fetch for the S3 media upload (injectable for tests). */
export type RedditUploadFetch = (
  url: string,
  init: { method: string; body: FormData },
) => Promise<{ ok: boolean; status: number }>;

/** What the adapter needs from the hidden browser engine. */
export interface RedditBrowserBridge {
  fetch(
    url: string,
    init?: {
      method?: "GET" | "POST";
      body?: string;
      headers?: Record<string, string>;
    },
  ): Promise<{ status: number; text: string }>;
  csrfToken(): Promise<string | undefined>;
}

export interface RedditAdapterDeps {
  transport: RedditTransport;
  /**
   * A cookie of the web session: `csrf_token` (Reddit's web forms and its
   * GraphQL send it), `token_v2` (the oauth write route's bearer). Defaults
   * to none.
   */
  webCookie?: (name: string) => Promise<string | undefined>;
  /**
   * The hidden browser engine (app/redditBrowser.ts): reddit.com itself,
   * for when Reddit turns away the app's own requests. Absent in tests and
   * the demo.
   */
  browser?: RedditBrowserBridge;
  account?: AccountRef;
  auth?: RedditAuth;
  /** Multipart upload fetch (defaults to global fetch); injectable for tests. */
  uploadFetch?: RedditUploadFetch;
  /**
   * Plain fetch for public archive providers (Arctic Shift / PullPush) — NOT
   * routed through the Reddit transport (different hosts, no auth). Defaults to
   * global fetch; injectable for tests.
   */
  archiveFetch?: ArchiveFetch;
  /** Delay used while polling for an async image submission (tests: instant). */
  sleep?: (ms: number) => Promise<void>;
}

/** How long submitPost waits for Reddit to finish an image post (W4). */
const IMAGE_POLL_ATTEMPTS = 5;
const IMAGE_POLL_INTERVAL_MS = 2000;

export class RedditAdapter implements SourceAdapter {
  readonly source = "reddit" as const;
  readonly instance = REDDIT_INSTANCE;
  readonly capabilities = REDDIT_CAPABILITIES;
  account: AccountRef;

  private readonly transport: RedditTransport;
  private readonly webCookie: (name: string) => Promise<string | undefined>;
  private readonly browser?: RedditBrowserBridge;
  private readonly csrfToken = () => this.webCookie("csrf_token");
  private auth: RedditAuth;
  private readonly uploadFetch: RedditUploadFetch;
  private readonly archiveFetch: ArchiveFetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(deps: RedditAdapterDeps) {
    this.sleep =
      deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    // Every JSON read goes through the route table (routes.ts): when Reddit
    // blocks a host for one kind of read, the next host answers.
    this.webCookie = deps.webCookie ?? (async () => undefined);
    this.browser = deps.browser;
    this.transport = routedTransport(deps.transport, () => this.account.id, {
      cookie: (name) => this.webCookie(name),
    });
    this.account = deps.account ?? guestAccount();
    this.auth = deps.auth ?? {};
    this.uploadFetch =
      deps.uploadFetch ??
      ((url, init) =>
        fetch(url, init) as Promise<{ ok: boolean; status: number }>);
    this.archiveFetch =
      deps.archiveFetch ??
      ((url, init) =>
        fetch(url, init) as Promise<{
          status: number;
          json(): Promise<unknown>;
        }>);
  }

  /**
   * This adapter with every request tagged `priority` (the request budget's
   * tier). A live view — same session, same state — for background callers.
   */
  withPriority(priority: RequestPriority): this {
    return priorityView(this, "transport", this.transport.at(priority));
  }

  // --- Feeds ----------------------------------------------------------------

  private feedPath(query: FeedQuery): string {
    const sort = query.sort ?? "hot";
    if (query.multiId) {
      // nativeId is the multireddit path, e.g. "user/alice/m/news".
      const path = parseId(query.multiId).nativeId;
      return `/${path}/${sort}`;
    }
    if (query.communityId) {
      const sub = parseId(query.communityId).nativeId;
      return `/r/${sub}/${sort}`;
    }
    const listing = query.listingType ?? "popular";
    if (listing === "home") return `/${sort}`;
    return `/r/${listing}/${sort}`;
  }

  async getFeed(query: FeedQuery, page: PageRequest): Promise<Page<Post>> {
    const cursor = typeof page.cursor === "string" ? page.cursor : undefined;
    // A single community's feed can come from Reddit's own feed page when
    // every JSON host refuses (routes.ts "page"). Its cursor is "p:"-tagged
    // so load-more stays on it. Home, r/all, multis have no such page.
    const pageSub =
      query.communityId && !query.multiId
        ? parseId(query.communityId).nativeId
        : undefined;
    const pageOk =
      !!pageSub &&
      !/^(all|popular)$/i.test(pageSub) &&
      !pageSub.includes("+") &&
      routeOrder("listing").includes("page");
    if (cursor?.startsWith("p:") && pageOk)
      return this.feedFromPage(pageSub!, query, cursor.slice(2), page.signal);
    if (cursor?.startsWith("w:"))
      return this.listingFromWeb(cursor.slice(2), "listing", page.signal);
    const fromWeb = () => {
      if (pageOk)
        return this.feedFromPage(pageSub!, query, undefined, page.signal);
      // Home, r/all, r/popular, a multi: the reddit.com page at the same
      // path the JSON lives at (/best.json ↔ /best/).
      const t = query.timeWindow
        ? `?t=${encodeURIComponent(query.timeWindow)}`
        : "";
      return this.listingFromWeb(
        `${this.feedPath(query)}/${t}`,
        "listing",
        page.signal,
      );
    };
    // "Web pages first" (routes.ts): the page, and the JSON only if it fails.
    if (!cursor && pageFirst("listing")) {
      try {
        return await fromWeb();
      } catch (e) {
        if (noFallback(e, page.signal)) throw e;
      }
    }
    let res: any;
    try {
      res = await this.transport.request<any>(
        withParams(this.feedPath(query), {
          limit: page.limit ?? 25,
          after: cursor,
          sr_detail: "true",
          t: query.timeWindow,
        }),
        { auth: this.auth, signal: page.signal },
      );
    } catch (e) {
      if (!this.webOk("listing", e, page.signal) || pageFirst("listing"))
        throw e;
      return fromWeb();
    }
    if (res?.reason === "private")
      throw new ForbiddenError("This community is private.");
    if (res?.reason === "banned")
      throw new NotFoundError("This community is banned.");
    // Quarantined / gated subs return the warning text in place of a listing.
    const warning: string | undefined =
      res?.quarantine_message ?? res?.interstitial_warning_message;
    if (warning && !res?.data?.children) {
      throw new GatedContentError({
        communityName: query.communityId
          ? parseId(query.communityId).nativeId
          : undefined,
        warning,
        optInKind: res?.quarantine_message ? "quarantine" : "gated",
      });
    }
    const children: any[] = res?.data?.children ?? [];
    return {
      items: this.remember(
        children.filter((c) => c.kind === "t3").map(mapPost),
      ),
      nextCursor: res?.data?.after ?? undefined,
    };
  }

  /** One page of a community's feed from Reddit's own feed page. */
  private async feedFromPage(
    subreddit: string,
    query: FeedQuery,
    after: string | undefined,
    signal?: AbortSignal,
  ): Promise<Page<Post>> {
    const who = this.account.id;
    const html = await this.transport.request<string>(
      communityListingUrl({
        subreddit,
        sort: (query.sort ?? "hot") as ShredditListingSort,
        timeWindow: query.timeWindow,
        after,
      }),
      { auth: this.auth, signal, parse: "text" },
    );
    const parsed = parseListingPartial(html);
    if (!parsed.items.length && /blocked by network security/i.test(html)) {
      noteRouteBlocked(who, "listing", "page", "FORBIDDEN");
      throw new ForbiddenError("Reddit blocked this feed.");
    }
    noteRouteOk(who, "listing", "page");
    if (!parsed.items.length) noteEmptyPage("listing", html);
    return {
      items: this.remember(parsed.items),
      nextCursor:
        parsed.after && parsed.items.length ? `p:${parsed.after}` : undefined,
    };
  }

  /**
   * Post → subreddit, for the thread page fallback: Reddit's comment partial
   * needs the subreddit, and getComments only gets the post id. Filled from
   * every post the adapter maps. Bounded; the oldest entries go first.
   */
  private readonly subOf = new Map<string, string>();
  private remember(posts: Post[]): Post[] {
    for (const p of posts) {
      this.subOf.delete(p.id);
      this.subOf.set(p.id, p.community.name);
    }
    while (this.subOf.size > 2000) {
      const oldest = this.subOf.keys().next().value;
      if (oldest === undefined) break;
      this.subOf.delete(oldest);
    }
    return posts;
  }

  async getPost(id: JanusId): Promise<Post> {
    const native = base36(parseId(id).nativeId);
    const url = withParams(`/comments/${native}`, {
      sr_detail: "true",
      limit: 1,
    });
    if (pageFirst("comments")) {
      try {
        return await this.postFromWeb(id);
      } catch (e) {
        if (noFallback(e)) throw e;
      }
    }
    let res: any;
    try {
      res = await this.transport.request<any>(url, { auth: this.auth });
    } catch (e) {
      if (!this.webOk("comments", e) || pageFirst("comments")) throw e;
      return this.postFromWeb(id);
    }
    const child = res?.[0]?.data?.children?.[0];
    if (!child) throw new NotFoundError("Post not found.");
    return this.remember([mapPost(child)])[0];
  }

  async getComments(
    postId: JanusId,
    opts: {
      parentId?: JanusId;
      maxDepth?: number;
      sort?: string;
    } & PageRequest,
  ): Promise<Page<Comment>> {
    const url = withParams(`/comments/${base36(parseId(postId).nativeId)}`, {
      sort: opts.sort,
      limit: opts.limit ?? 100,
    });
    if (pageFirst("comments")) {
      try {
        return await this.commentsFromWeb(postId, opts.sort, opts.signal);
      } catch (e) {
        if (noFallback(e, opts.signal)) throw e;
      }
    }
    let res: any;
    try {
      res = await this.transport.request<any>(url, {
        auth: this.auth,
        signal: opts.signal,
      });
    } catch (e) {
      // Every JSON host refused: Reddit's own thread page (routes.ts "page").
      if (!this.webOk("comments", e, opts.signal) || pageFirst("comments"))
        throw e;
      return this.commentsFromWeb(postId, opts.sort, opts.signal);
    }
    const commentChildren: any[] = res?.[1]?.data?.children ?? [];
    const { comments } = flattenRedditComments(commentChildren, postId);
    return { items: comments }; // top-level "more" handled via loadMoreComments later
  }

  /**
   * Whether a failed JSON read may go to Reddit's web pages: a block (not a
   * rate limit, 404 or cancel), and the remote route file hasn't taken the
   * page route away for this op.
   */
  private webOk(op: RouteOp, e: unknown, signal?: AbortSignal): boolean {
    return (
      routeOrder(op).includes("page") &&
      isRouteBlock(e) &&
      !noFallback(e, signal)
    );
  }

  /** Comments read off a post's web page by getPost, for getComments. */
  private readonly webComments = new Map<
    string,
    { items: Comment[]; topLevel?: LoadMoreRef }
  >();

  /**
   * A reddit.com web page as HTML, answering Reddit's JS check on the way
   * (webChallenge.ts). A block page or a check we can't answer is a
   * ForbiddenError, recorded against `op`'s page route.
   */
  private async webPage(
    path: string,
    op: RouteOp,
    signal?: AbortSignal,
  ): Promise<string> {
    const who = this.account.id;
    const get = (url: string) =>
      this.transport.request<string>(url, {
        auth: this.auth,
        signal,
        parse: "text",
      });
    const url = path.startsWith("http") ? path : `${BASE}${path}`;
    const refused = (h: string) =>
      isChallengePage(h) || /blocked by network security/i.test(h);
    let html: string | undefined;
    try {
      html = await get(url);
      if (isChallengePage(html)) {
        const answer = challengeAnswer(html, url);
        if (answer) html = await get(answer);
      }
    } catch (e) {
      if (!this.browser || !isRouteBlock(e) || noFallback(e, signal)) throw e;
      html = undefined;
    }
    if ((html === undefined || refused(html)) && this.browser) {
      // Turned away as an app: ask as reddit.com itself (the hidden browser,
      // which answers Reddit's checks the way Safari does).
      try {
        const res = await this.browser.fetch(url, {
          headers: url.includes("/svc/shreddit/")
            ? { Accept: "text/vnd.reddit.partial+html, text/html;q=0.9" }
            : undefined,
        });
        if (res.status < 400 && !refused(res.text)) html = res.text;
      } catch {
        /* the browser's own failure: report the original refusal */
      }
    }
    if (html === undefined || refused(html)) {
      noteRouteBlocked(who, op, "page", "FORBIDDEN");
      throw new ForbiddenError("Reddit wouldn't show this page.");
    }
    noteRouteOk(who, op, "page");
    return html;
  }

  /**
   * Posts off a web page (a listing's first page) or a load-after partial
   * (`/svc/shreddit/…`, every later page). The cursor is the next partial's
   * path, "w:"-tagged.
   */
  private async listingFromWeb(
    path: string,
    op: RouteOp,
    signal?: AbortSignal,
  ): Promise<Page<Post>> {
    const html = await this.webPage(path, op, signal);
    const parsed = parseListingPartial(html);
    if (!parsed.items.length) noteEmptyPage(op, html);
    return {
      items: this.remember(parsed.items),
      nextCursor:
        parsed.next && parsed.items.length ? `w:${parsed.next}` : undefined,
    };
  }

  /**
   * A post off its own web page (/comments/<id>/ redirects to the canonical
   * one), keeping the page's first comments for the getComments call that
   * usually follows.
   */
  private async postFromWeb(id: JanusId): Promise<Post> {
    const native = base36(parseId(id).nativeId);
    const html = await this.webPage(`/comments/${native}/`, "comments");
    const post = parseListingPartial(html).items[0];
    if (!post) throw new NotFoundError("Post not found.");
    const { items, topLevel } = parseCommentsPartial(html, id);
    this.webComments.set(id, { items, topLevel });
    return this.remember([post])[0];
  }

  /**
   * A thread's comments from Reddit's web pages: the thread partial when the
   * post's subreddit is known, else what getPost just read off the post's
   * page, else that page.
   */
  private async commentsFromWeb(
    postId: JanusId,
    sort: string | undefined,
    signal?: AbortSignal,
  ): Promise<Page<Comment>> {
    const sub = this.subOf.get(postId);
    if (sub) return this.commentsFromPage(postId, sub, sort, signal);
    const kept = this.webComments.get(postId);
    if (kept) {
      this.webComments.delete(postId);
      return {
        items: await this.withTopLevelMore(
          kept.items,
          kept.topLevel,
          postId,
          signal,
        ),
      };
    }
    // The thread partial doesn't check the subreddit in its path (Oct 2026:
    // /svc/shreddit/comments/r/all/t3_<id> serves any post's thread).
    return this.commentsFromPage(postId, "all", sort, signal);
  }

  /** A profile tab (or its next page) off reddit.com: posts and comments. */
  private async profileFromWeb(
    path: string,
    signal?: AbortSignal,
  ): Promise<Page<Post | Comment>> {
    let html = await this.webPage(path, "user", signal);
    let parsed = parseProfileListing(html);
    // Some profile pages arrive as an empty shell that the browser fills in
    // (Oct 2026: /user/<u>/overview/ does, /submitted/ and /comments/ don't).
    // The tab's own partial carries the same rows.
    const tab = /^\/user\/([^/]+)\/([a-z]+)\/$/.exec(path);
    if (!parsed.items.length && tab) {
      const section = tab[2] === "submitted" ? "posts" : tab[2];
      html = await this.webPage(
        `/svc/shreddit/profiles/profile_${section}-more-posts/new/?name=${tab[1]}`,
        "user",
        signal,
      );
      parsed = parseProfileListing(html);
    }
    if (!parsed.items.length) noteEmptyPage("user", html);
    this.remember(parsed.items.filter((i): i is Post => "title" in i));
    return {
      items: parsed.items,
      nextCursor:
        parsed.next && parsed.items.length ? `w:${parsed.next}` : undefined,
    };
  }

  /**
   * A write, then, if every classic route refused it (routes.ts "write"),
   * the same action the way reddit.com's own app does it. Never after a
   * timeout, lost signal or rate limit.
   */
  private async orWebApp<T>(
    classic: () => Promise<T>,
    web: () => Promise<unknown>,
  ): Promise<T | undefined> {
    try {
      return await classic();
    } catch (e) {
      if (!this.webAppOk(e)) throw e;
      await web();
      return undefined;
    }
  }

  private webAppOk(e: unknown): boolean {
    // Signed out, a write is a NotAuthenticatedError to show, not a route.
    return (
      !!this.auth.modhash &&
      isRouteBlock(e) &&
      !noFallback(e) &&
      routeOrder("write").includes("page")
    );
  }

  /**
   * One reddit.com GraphQL operation, as its own client sends it: POST
   * /svc/shreddit/graphql with {operation, variables, csrf_token} (the
   * token must match the cookie). If Reddit turns the app's request away,
   * the hidden browser sends it from reddit.com itself. Success means
   * `data.<op>.ok`, no errors, no warnings (a warning is a silent
   * rejection).
   */
  private async webGql(
    operation: string,
    variables: object,
  ): Promise<Record<string, unknown>> {
    const url = `${BASE}/svc/shreddit/graphql`;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://www.reddit.com",
      Referer: "https://www.reddit.com/",
    };
    const body = (csrf?: string) =>
      JSON.stringify({ operation, variables, csrf_token: csrf ?? "" });
    let text: string;
    try {
      text = await this.transport.request<string>(url, {
        method: "POST",
        rawBody: body(await this.csrfToken()),
        headers,
        parse: "text",
        auth: this.auth,
      });
    } catch (e) {
      if (!this.browser || !isRouteBlock(e) || noFallback(e)) throw e;
      const res = await this.browser.fetch(url, {
        method: "POST",
        body: body(await this.browser.csrfToken()),
        headers,
      });
      if (res.status === 401) throw new NotAuthenticatedError();
      if (res.status >= 400)
        throw new ForbiddenError(`Reddit refused ${operation}.`);
      text = res.text;
    }
    return webGqlResult(operation, text);
  }

  /**
   * An image upload the way reddit.com's composer does it: a
   * CreateMediaUploadLease, then a multipart POST of the lease's fields +
   * the file to S3. The image's URL is the bucket URL + its key.
   */
  private async webUploadImage(file: JanusFile): Promise<{ url: string }> {
    const out = await this.webGql("CreateMediaUploadLease", {
      input: { mimetype: file.mimeType },
    });
    const lease = out.uploadLease as
      | {
          uploadLeaseUrl?: string;
          uploadLeaseHeaders?: { header: string; value: string }[];
        }
      | undefined;
    const action = lease?.uploadLeaseUrl;
    const fields = lease?.uploadLeaseHeaders ?? [];
    if (!action || !fields.length)
      throw new NetworkError("Reddit didn't grant an upload lease.");
    const uploadUrl = action.startsWith("http") ? action : `https:${action}`;
    const form = new FormData();
    for (const f of fields) form.append(f.header, f.value);
    form.append("file", {
      uri: file.uri,
      name: file.name,
      type: file.mimeType,
    } as unknown as Blob);
    const res = await this.uploadFetch(uploadUrl, {
      method: "POST",
      body: form,
    });
    if (!res.ok)
      throw new NetworkError(`Image upload failed (HTTP ${res.status}).`);
    const key = fields.find((f) => f.header === "key")?.value;
    if (!key)
      throw new NetworkError("Reddit upload response was missing a key.");
    return { url: `${uploadUrl.replace(/\/$/, "")}/${key}` };
  }

  /** A comment or reply through reddit.com's own comment form. */
  private async webComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment> {
    const post = parseId(input.postId).nativeId;
    const parent = parseId(input.parentId).nativeId;
    const fields: Record<string, string> = {
      csrf_token: (await this.csrfToken()) ?? "",
      content: input.markdown,
      mode: "markdown",
      recaptchaToken: "",
    };
    if (parent.startsWith("t1_")) fields.parentId = parent;
    const sub = this.subOf.get(input.postId);
    const html = await this.transport.request<string>(
      `${BASE}/svc/shreddit/${post}/create-comment`,
      {
        method: "POST",
        rawBody: new URLSearchParams(fields).toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/vnd.reddit.partial+html, application/json",
          Origin: "https://www.reddit.com",
          Referer: sub
            ? `https://www.reddit.com/r/${sub}/comments/${base36(post)}/`
            : "https://www.reddit.com/",
        },
        parse: "text",
        auth: this.auth,
      },
    );
    const failed =
      /data-create-comment-error-category/.test(html) ||
      /message="Unable to create comment"/.test(html);
    const created = parseCommentsPartial(html, input.postId).items[0];
    if (failed || !created) {
      const reason = /data-action-info-reason="([^"]*)"/.exec(html)?.[1];
      if (/NOT_AUTHENTICATED/.test(html)) throw new NotAuthenticatedError();
      throw new NotFoundError(
        `Reddit rejected the comment${reason ? `: ${reason}` : "."}`,
      );
    }
    return {
      ...created,
      parentId: parent.startsWith("t1_") ? input.parentId : undefined,
    };
  }

  /**
   * Diagnostics: a reddit.com page as the app gets it (JS check answered,
   * the hidden browser if Reddit refuses the app). Settings → About →
   * "Capture Reddit pages" uses it to save signed-in samples for parser work.
   */
  async fetchWebPageForDiagnostics(path: string): Promise<string> {
    return this.webPage(path, "other");
  }

  /** A thread's comments from Reddit's own thread page. */
  private async commentsFromPage(
    postId: JanusId,
    subreddit: string,
    sort: string | undefined,
    signal?: AbortSignal,
  ): Promise<Page<Comment>> {
    const who = this.account.id;
    const html = await this.transport.request<string>(
      postCommentsUrl({
        subreddit,
        postFullname: base36(parseId(postId).nativeId),
        sort,
      }),
      { auth: this.auth, signal, parse: "text" },
    );
    const parsed = parseCommentsPartial(html, postId);
    if (!parsed.items.length && /blocked by network security/i.test(html)) {
      noteRouteBlocked(who, "comments", "page", "FORBIDDEN");
      throw new ForbiddenError("Reddit blocked this thread.");
    }
    noteRouteOk(who, "comments", "page");
    if (!parsed.items.length) noteEmptyPage("comments", html);
    return {
      items: await this.withTopLevelMore(
        parsed.items,
        parsed.topLevel,
        postId,
        signal,
      ),
    };
  }

  /**
   * A thread page carries ~25 top-level comments and a "more comments" stub;
   * the JSON thread carries up to 100. Follow the stub (up to 3 more pages,
   * ~100 comments) so a page-sourced thread reads about as deep. A failed
   * follow-on keeps what's loaded.
   */
  private async withTopLevelMore(
    items: Comment[],
    stub: LoadMoreRef | undefined,
    postId: JanusId,
    signal?: AbortSignal,
  ): Promise<Comment[]> {
    const out = [...items];
    let ref = stub;
    for (let round = 0; ref && round < 3 && out.length < 100; round++) {
      if (ref.kind !== "reddit-page") break;
      try {
        const page = await this.postMoreComments(postId, ref, signal);
        if (!page.items.length) break;
        out.push(...page.items);
        ref = page.rest;
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || signal?.aborted) throw e;
        break;
      }
    }
    return out;
  }

  /** POST one "more replies" / "more comments" stub, the way reddit.com does. */
  private async postMoreComments(
    postId: JanusId,
    ref: Extract<LoadMoreRef, { kind: "reddit-page" }>,
    signal?: AbortSignal,
  ): Promise<{ items: Comment[]; rest?: LoadMoreRef }> {
    const req = moreCommentsRequest(ref, await this.csrfToken());
    const html = await this.transport.request<string>(req.url, {
      method: "POST",
      rawBody: req.body,
      headers: req.headers,
      parse: "text",
      auth: this.auth,
      signal,
    });
    return parseMoreCommentsPage(html, postId, ref);
  }

  async loadMoreComments(
    postId: JanusId,
    more: LoadMoreRef,
  ): Promise<Comment[]> {
    if (more.kind === "reddit-page") {
      // A stub from a page-sourced thread: POST it like reddit.com does. If
      // Reddit says there are still more of the same parent's replies, hang
      // that stub on the last reply at the stub's level.
      const { items, rest } = await this.postMoreComments(postId, more);
      if (rest) {
        const last = [...items]
          .reverse()
          .find((c) => c.depth === more.depth && !c.loadMore);
        if (last) last.loadMore = rest;
      }
      return items;
    }
    if (more.kind !== "reddit") {
      throw new CapabilityError(
        "loadMoreComments expects a reddit LoadMoreRef",
      );
    }
    // Reddit's /comments/{id}/comment/{cid}.json resolves without the subreddit.
    const results = await Promise.all(
      more.childIds.map((cid) =>
        this.transport
          .request<any>(
            withParams(
              `/comments/${base36(parseId(postId).nativeId)}/comment/${cid}`,
              {},
            ),
            {
              auth: this.auth,
            },
          )
          .then((r) => r?.[1]?.data?.children?.[0])
          .catch(() => undefined),
      ),
    );
    const valid = results.filter(Boolean);
    return flattenRedditComments(valid, postId).comments;
  }

  // --- Write / interactions -------------------------------------------------

  async vote(target: JanusId, vote: Vote): Promise<VoteResult> {
    const id = parseId(target).nativeId;
    await this.orWebApp(
      () =>
        this.transport.request(`${BASE}/api/vote`, {
          method: "POST",
          requireAuth: true,
          auth: this.auth,
          body: { id, dir: vote },
          parse: "json",
        }),
      () => {
        const state = vote > 0 ? "UP" : vote < 0 ? "DOWN" : "NONE";
        return id.startsWith("t1_")
          ? this.webGql("UpdateCommentVoteState", {
              input: { commentId: id, voteState: state },
            })
          : this.webGql("UpdatePostVoteState", {
              input: { postId: id, voteState: state },
            });
      },
    );
    return { score: 0, userVote: vote };
  }

  async save(target: JanusId, saved: boolean): Promise<void> {
    const id = parseId(target).nativeId;
    const saveState = saved ? "SAVED" : "NONE";
    await this.orWebApp(
      () =>
        this.transport.request(`${BASE}/api/${saved ? "save" : "unsave"}`, {
          method: "POST",
          requireAuth: true,
          auth: this.auth,
          body: { id },
          parse: "json",
        }),
      () =>
        id.startsWith("t1_")
          ? this.webGql("UpdateCommentSaveState", {
              input: { commentId: id, saveState },
            })
          : this.webGql("UpdatePostSaveState", {
              input: { postId: id, saveState },
            }),
    );
  }

  async reportContent(
    target: JanusId,
    reason: string,
    opts?: ReportOptions,
  ): Promise<void> {
    // thing_id is the fullname (t3_/t1_), which is exactly nativeId here.
    // A cited subreddit rule goes in `rule_reason` (what the mod queue groups
    // by); `reason` mirrors readable text. Every field caps at 100 chars.
    const rule = opts?.ruleReason?.trim().slice(0, 100);
    await this.transport.request(`${BASE}/api/report`, {
      method: "POST",
      requireAuth: true,
      auth: this.auth,
      body: {
        api_type: "json",
        thing_id: parseId(target).nativeId,
        reason: (reason.trim() || rule || "other").slice(0, 100),
        rule_reason: rule || undefined,
      },
      parse: "json",
    });
  }

  // --- Auth -----------------------------------------------------------------

  async beginLogin(): Promise<LoginChallenge> {
    return {
      mode: "webview",
      url: `${BASE}/login?dest=${encodeURIComponent(`${BASE}/`)}`,
      successCookieName: "reddit_session",
    };
  }

  // ---- Not yet implemented in the prototype (explicit, not silently faked) --

  /**
   * Completes login AFTER the WebView has placed `reddit_session` in the shared
   * cookie jar. The transport's NSURLSession sends that cookie automatically, so
   * we just confirm the session and grab the modhash (needed for write actions).
   */
  async completeLogin(
    input: LoginInput,
  ): Promise<{ account: AccountRef; secret: SecretBundle }> {
    const res = await this.transport.request<any>(
      withParams("/user/me/about", {}),
      { auth: this.auth },
    );
    const me = parseUserMe(res);
    if (!me.isLoggedIn || !me.modhash) {
      throw new NotAuthenticatedError(
        "Reddit login didn't complete — please try again.",
      );
    }
    this.auth = { modhash: me.modhash };
    this.account = redditUser(me.username);
    const sessionCookie = input.mode === "webview" ? input.capturedCookie : "";
    return {
      account: this.account,
      secret: { source: "reddit", sessionCookie, modhash: me.modhash },
    };
  }

  /** Rehydrate on launch — the cookie must already be back in the jar (RN side). */
  async restore(secret: SecretBundle): Promise<AccountRef> {
    if (secret.source !== "reddit")
      throw new Error("restore() got a non-reddit secret");
    this.auth = { modhash: secret.modhash };
    const res = await this.transport.request<any>(
      withParams("/user/me/about", {}),
      { auth: this.auth },
    );
    const me = parseUserMe(res);
    if (!me.isLoggedIn)
      throw new NotAuthenticatedError("Your Reddit session expired.");
    if (me.modhash) this.auth = { modhash: me.modhash };
    this.account = redditUser(me.username);
    return this.account;
  }
  /**
   * Sign in from a stored identity without the network (restore couldn't
   * reach Reddit — an offline cold start). The session cookie lives in the
   * native cookie jar; requests carry the stored modhash, refreshed by the
   * next successful /user/me call. A dead session surfaces as an auth error
   * on the first real request.
   */
  restoreOffline(secret: SecretBundle, account: AccountRef): AccountRef {
    if (secret.source !== "reddit" || account.isGuest) return this.account;
    this.auth = { modhash: secret.modhash };
    this.account = account;
    return this.account;
  }
  async logout(): Promise<void> {
    this.auth = {};
    this.account = guestAccount();
  }
  async getCommunity(id: JanusId): Promise<Community> {
    const name = parseId(id).nativeId;
    const res = await this.transport.request<any>(
      withParams(`/r/${name}/about`, {}),
      { auth: this.auth },
    );
    if (!res || res.kind !== "t5")
      throw new NotFoundError("Community not found.");
    return mapRedditCommunity(res);
  }

  /**
   * Batch icon lookup via `/api/info?sr_name=a,b,c` (≤100 names per call) —
   * one request for a whole profile page, where /r/{name}/about would be one
   * per subreddit. Unknown/banned names are simply absent from the listing,
   * so they stay absent here (not authoritative).
   */
  async getCommunityIcons(
    ids: JanusId[],
    opts?: { signal?: AbortSignal },
  ): Promise<Record<string, string | null>> {
    const byName = new Map<string, JanusId[]>();
    for (const id of ids) {
      const name = parseId(id).nativeId.toLowerCase();
      if (!name) continue;
      byName.set(name, [...(byName.get(name) ?? []), id]);
    }
    const names = [...byName.keys()];
    const out: Record<string, string | null> = {};
    for (let i = 0; i < names.length; i += 100) {
      const chunk = names.slice(i, i + 100);
      const res = await this.transport.request<any>(
        withParams("/api/info", { sr_name: chunk.join(",") }),
        { auth: this.auth, signal: opts?.signal },
      );
      for (const child of res?.data?.children ?? []) {
        if (child?.kind !== "t5") continue;
        const c = mapRedditCommunity(child);
        for (const id of byName.get(c.name.toLowerCase()) ?? []) {
          out[id] = c.icon ?? null;
        }
      }
    }
    return out;
  }

  async createMultireddit(name: string): Promise<Multireddit> {
    const user = this.account.username;
    const slug =
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 50) || "multi";
    const path = `user/${user}/m/${slug}`;
    await this.transport.request(`${BASE}/api/multi/${path}`, {
      method: "POST",
      requireAuth: true,
      auth: this.auth,
      body: { model: JSON.stringify({ display_name: name.trim() }) },
      parse: "json",
    });
    return {
      id: rid("multireddit", path),
      dedupKey: rkey(path),
      source: "reddit",
      instance: REDDIT_INSTANCE,
      name: name.trim(),
      communities: [],
      permalinkRoute: {
        source: "reddit",
        instance: REDDIT_INSTANCE,
        kind: "multireddit",
        params: { path },
      },
    };
  }

  async deleteMultireddit(id: JanusId): Promise<void> {
    const path = parseId(id).nativeId;
    await this.transport.request(`${BASE}/api/multi/${path}`, {
      method: "DELETE",
      requireAuth: true,
      auth: this.auth,
      parse: "text",
    });
  }

  async addToMultireddit(id: JanusId, communityId: JanusId): Promise<void> {
    const path = parseId(id).nativeId;
    const sr = parseId(communityId).nativeId;
    await this.transport.request(`${BASE}/api/multi/${path}/r/${sr}`, {
      method: "PUT",
      requireAuth: true,
      auth: this.auth,
      body: { model: JSON.stringify({ name: sr }) },
      parse: "json",
    });
  }

  async removeFromMultireddit(
    id: JanusId,
    communityId: JanusId,
  ): Promise<void> {
    const path = parseId(id).nativeId;
    const sr = parseId(communityId).nativeId;
    await this.transport.request(`${BASE}/api/multi/${path}/r/${sr}`, {
      method: "DELETE",
      requireAuth: true,
      auth: this.auth,
      parse: "text",
    });
  }

  async optInToCommunity(
    id: JanusId,
    kind: "quarantine" | "gated",
  ): Promise<void> {
    const sr = parseId(id).nativeId;
    await this.transport.request(`${BASE}/${kind}`, {
      method: "POST",
      requireAuth: true,
      auth: this.auth,
      body: { sr_name: sr, accept: "yes" },
      parse: "text",
    });
  }

  async getCommunityRules(id: JanusId): Promise<CommunityRule[]> {
    const name = parseId(id).nativeId;
    const res = await this.transport.request<any>(
      withParams(`/r/${name}/about/rules`, {}),
      { auth: this.auth },
    );
    const rules: any[] = Array.isArray(res?.rules) ? res.rules : [];
    return rules.map((r) => ({
      name: String(r?.short_name ?? r?.violation_reason ?? "Rule"),
      description: richText(r?.description, r?.description_html),
    }));
  }

  async getPostFlairs(id: JanusId): Promise<PostFlairChoice[]> {
    const name = parseId(id).nativeId;
    let list: any[];
    try {
      const res = await this.transport.request<any>(
        withParams(`/r/${name}/api/link_flair_v2`, {}),
        { requireAuth: true, auth: this.auth },
      );
      list = Array.isArray(res) ? res : [];
    } catch {
      // Subs with flair disabled / no permission return 403 — treat as none.
      return [];
    }
    return list
      .filter((f) => !f?.mod_only && String(f?.text ?? "").length > 0)
      .map((f) => ({
        id: String(f.id ?? f.flair_template_id ?? ""),
        text: String(f.text ?? ""),
        backgroundColor:
          f.background_color && f.background_color !== "transparent"
            ? f.background_color
            : undefined,
        textColor:
          f.text_color === "light"
            ? "#fff"
            : f.text_color === "dark"
              ? "#000"
              : undefined,
      }))
      .filter((f) => f.id);
  }

  async getWikiPage(id: JanusId, page = "index"): Promise<WikiPage> {
    const name = parseId(id).nativeId;
    // Reddit slugs can contain slashes (e.g. "config/sidebar"); pass through.
    const slug = page.replace(/^\/+|\/+$/g, "") || "index";
    const res = await this.transport.request<any>(
      withParams(`/r/${name}/wiki/${slug}`, {}),
      { auth: this.auth },
    );
    if (!res || res.kind !== "wikipage" || !res.data)
      throw new NotFoundError("Wiki page not found.");
    const d = res.data;
    const revBy =
      d?.revision_by?.data?.name ??
      (typeof d?.revision_by === "string" ? d.revision_by : undefined);
    return {
      path: slug,
      content: richText(d.content_md, d.content_html),
      // Reddit revision_date is epoch SECONDS.
      revisedAt:
        typeof d.revision_date === "number"
          ? d.revision_date * 1000
          : undefined,
      revisedBy: revBy ? String(revBy) : undefined,
    };
  }

  async getSubscriptions(): Promise<Community[]> {
    // Reddit caps each page at 100 and returns an `after` cursor; a single
    // request silently truncates users with more subs (the "some show, some
    // don't" bug). Page through until exhausted (bounded so a misbehaving
    // cursor can't loop forever).
    const all: Community[] = [];
    let after: string | undefined;
    for (let i = 0; i < 20; i++) {
      const res = await this.transport.request<any>(
        withParams("/subreddits/mine/subscriber", { limit: 100, after }),
        { requireAuth: true, auth: this.auth },
      );
      const children: any[] = res?.data?.children ?? [];
      for (const c of children) {
        if (c.kind === "t5") all.push(mapRedditCommunity(c));
      }
      after = res?.data?.after ?? undefined;
      if (!after || children.length === 0) break;
    }
    return all.sort((a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
  }

  async setSubscription(id: JanusId, subscribed: boolean): Promise<Community> {
    const name = parseId(id).nativeId;
    await this.orWebApp(
      () =>
        this.transport.request(`${BASE}/api/subscribe`, {
          method: "POST",
          requireAuth: true,
          auth: this.auth,
          body: { action: subscribed ? "sub" : "unsub", sr_name: name },
          parse: "json",
        }),
      async () => {
        // The web app subscribes by t5_ id, not name.
        const about = await this.transport.request<any>(
          withParams(`/r/${name}/about`, {}),
          { auth: this.auth },
        );
        const subredditId: string | undefined = about?.data?.name;
        if (!subredditId?.startsWith("t5_"))
          throw new NotFoundError("Couldn't find that community's id.");
        return this.webGql("UpdateSubredditSubscriptions", {
          input: {
            inputs: [
              {
                subredditId,
                subscribeState: subscribed ? "SUBSCRIBED" : "NONE",
              },
            ],
          },
        });
      },
    );
    return this.getCommunity(id);
  }
  async searchCommunities(
    q: string,
    page: PageRequest,
  ): Promise<Page<Community>> {
    const url = withParams("/subreddits/search", {
      q,
      limit: page.limit ?? 25,
      after: typeof page.cursor === "string" ? page.cursor : undefined,
      include_over_18: "on",
    });
    const res = await this.transport.request<any>(url, {
      auth: this.auth,
      signal: page.signal,
    });
    const children: any[] = res?.data?.children ?? [];
    return {
      items: children.filter((c) => c.kind === "t5").map(mapRedditCommunity),
      nextCursor: res?.data?.after ?? undefined,
    };
  }
  async getTrendingCommunities(): Promise<Community[]> {
    const res = await this.transport.request<any>(
      withParams("/subreddits/popular", { limit: 25 }),
      { auth: this.auth },
    );
    const children: any[] = res?.data?.children ?? [];
    return children.filter((c) => c.kind === "t5").map(mapRedditCommunity);
  }

  /** The signed-in user's custom multireddits (curated subreddit collections). */
  async getMultireddits(): Promise<Multireddit[]> {
    if (!this.auth.modhash) return [];
    const res = await this.transport.request<any>(
      withParams("/api/multi/mine", {}),
      { requireAuth: true, auth: this.auth },
    );
    const list: any[] = Array.isArray(res) ? res : [];
    return list
      .filter((m) => m?.kind === "LabeledMulti" || m?.data)
      .map((m) => {
        const d = m.data ?? m;
        // path like "/user/alice/m/news/" -> "user/alice/m/news"
        const path = String(d.path ?? "").replace(/^\/+|\/+$/g, "");
        return {
          id: rid("multireddit", path),
          dedupKey: rkey(path),
          source: "reddit" as const,
          instance: REDDIT_INSTANCE,
          name: d.display_name || d.name || "multireddit",
          communities: (d.subreddits ?? []).map((s: any) => {
            const name = s.name ?? s.display_name ?? "";
            return {
              id: rid("community", name),
              name,
              handle: `r/${name}`,
            };
          }),
          permalinkRoute: {
            source: "reddit" as const,
            instance: REDDIT_INSTANCE,
            kind: "multireddit" as const,
            params: { path },
          },
        };
      });
  }
  async submitPost(input: SubmitPostInput): Promise<Post> {
    const sr = parseId(input.communityId).nativeId;
    // Reddit's submit kinds: self / link / image. Image posts carry the
    // uploaded i.redd.it (S3) URL from uploadImage in `url`.
    const kind =
      input.kind === "self"
        ? "self"
        : input.kind === "image"
          ? "image"
          : "link";
    // Image submits resolve by polling "my newest submissions" — note what's
    // already there, so an earlier same-title post can't be mistaken for it.
    const before =
      kind === "image" ? await this.recentSubmissionNames() : undefined;
    let res: any;
    try {
      res = await this.transport.request<any>(`${BASE}/api/submit`, {
        method: "POST",
        requireAuth: true,
        auth: this.auth,
        body: {
          api_type: "json",
          sr,
          kind,
          title: input.title,
          text: kind === "self" ? (input.markdown ?? "") : undefined,
          url: kind === "self" ? undefined : (input.url ?? input.imageRef),
          nsfw: input.nsfw ? "true" : "false",
          spoiler: input.spoiler ? "true" : undefined,
          flair_id: input.flairId || undefined,
          resubmit: "true",
        },
        parse: "json",
      });
    } catch (e) {
      // A text post can go through reddit.com's own composer (CreatePost);
      // link and image posts have no verified web shape yet.
      if (kind !== "self" || !this.webAppOk(e)) throw e;
      const out = await this.webGql("CreatePost", {
        input: {
          subredditName: sr,
          title: input.title,
          content: { markdown: input.markdown ?? "" },
          isNsfw: !!input.nsfw,
          isSpoiler: !!input.spoiler,
          isCommercialCommunication: false,
          targetLanguage: "",
          correlationId: "",
          ...(input.flairId ? { flair: { id: input.flairId } } : {}),
        },
      });
      const postId = (out.post as { id?: string } | undefined)?.id;
      if (!postId)
        throw new NotFoundError("Reddit didn't return the new post.");
      return this.getPost(rid("post", postId));
    }
    const errs = res?.json?.errors;
    if (Array.isArray(errs) && errs.length) {
      throw new NotFoundError(
        `Reddit rejected the post: ${errs[0]?.[1] ?? "unknown error"}`,
      );
    }
    const fullname: string | undefined = res?.json?.data?.name;
    if (fullname) return this.getPost(rid("post", fullname));
    if (kind === "image")
      return this.awaitImageSubmission(sr, input.title, before ?? null);
    throw new NotFoundError("Reddit didn't return the new post.");
  }

  /**
   * W4: Reddit processes `kind=image` submissions asynchronously — the submit
   * response carries `websocket_url`/`user_submitted_page` but no `name`, and
   * PRAW waits on that websocket for the result. We can't easily hold a
   * websocket here, so poll the user's newest submissions for a post in the
   * same subreddit with the same title, created since we started. If it hasn't
   * appeared after ~10 s, throw {@link SubmissionPendingError}: the post WAS
   * made, so the UI must not offer a retry (it would duplicate).
   *
   * UNVERIFIED against a live image submit — the shape is inferred from PRAW
   * and Reddit's web client. Conservative by design: every failure mode ends
   * in "pending", never in an error that invites a resubmit.
   */
  /** Fullnames of my 5 newest submissions (null when unknown). */
  private async recentSubmissionNames(): Promise<Set<string> | null> {
    const me = this.account.username;
    if (!me || this.account.isGuest) return null;
    try {
      const listing = await this.transport.request<any>(
        withParams(`/user/${me}/submitted`, { limit: 5, sort: "new" }),
        { requireAuth: true, auth: this.auth },
      );
      return new Set(
        (listing?.data?.children ?? [])
          .map((c: any) => c?.data?.name)
          .filter((n: unknown): n is string => typeof n === "string"),
      );
    } catch {
      return null;
    }
  }

  private async awaitImageSubmission(
    sr: string,
    title: string,
    /** My submissions from before the submit (null: couldn't fetch). */
    before: Set<string> | null,
  ): Promise<Post> {
    const me = this.account.username;
    const since = Date.now() / 1000 - 120;
    for (let attempt = 0; attempt < IMAGE_POLL_ATTEMPTS; attempt++) {
      await this.sleep(IMAGE_POLL_INTERVAL_MS);
      if (!me || this.account.isGuest) break;
      try {
        const listing = await this.transport.request<any>(
          withParams(`/user/${me}/submitted`, { limit: 5, sort: "new" }),
          { requireAuth: true, auth: this.auth },
        );
        const hit = (listing?.data?.children ?? []).find(
          (c: any) =>
            c?.kind === "t3" &&
            String(c.data?.subreddit ?? "").toLowerCase() ===
              sr.toLowerCase() &&
            c.data?.title === title &&
            // With a baseline, "new" means "not there before" — immune to
            // device clock skew; without one, fall back to a time window.
            (before
              ? !before.has(c.data?.name)
              : (c.data?.created_utc ?? 0) >= since),
        );
        if (hit) return mapPost(hit);
      } catch {
        /* keep polling; the submission itself succeeded */
      }
    }
    throw new SubmissionPendingError(
      "Posted — Reddit is still processing your image.",
    );
  }

  async submitComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment> {
    let res: any;
    try {
      res = await this.transport.request<any>(`${BASE}/api/comment`, {
        method: "POST",
        requireAuth: true,
        auth: this.auth,
        body: {
          api_type: "json",
          thing_id: parseId(input.parentId).nativeId,
          text: input.markdown,
        },
        parse: "json",
      });
    } catch (e) {
      // Only a clear refusal reaches the web form: a comment that timed out
      // may have landed.
      if (!this.webAppOk(e)) throw e;
      return this.webComment(input);
    }
    const errs = res?.json?.errors;
    if (Array.isArray(errs) && errs.length) {
      throw new NotFoundError(
        `Reddit rejected the comment: ${errs[0]?.[1] ?? "unknown error"}`,
      );
    }
    const thing = res?.json?.data?.things?.[0];
    if (!thing || thing.kind !== "t1")
      throw new NotFoundError("Reddit didn't return the new comment.");
    const { comments } = flattenRedditComments([thing], input.postId);
    if (!comments.length)
      throw new NotFoundError("Could not map the new comment.");
    return comments[0];
  }
  async editContent(id: JanusId, markdown: string): Promise<Post | Comment> {
    const res = await this.transport.request<any>(`${BASE}/api/editusertext`, {
      method: "POST",
      requireAuth: true,
      auth: this.auth,
      body: {
        api_type: "json",
        thing_id: parseId(id).nativeId,
        text: markdown,
      },
      parse: "json",
    });
    const errs = res?.json?.errors;
    if (Array.isArray(errs) && errs.length) {
      throw new NotFoundError(
        `Reddit rejected the edit: ${errs[0]?.[1] ?? "unknown error"}`,
      );
    }
    const thing = res?.json?.data?.things?.[0];
    if (!thing)
      throw new NotFoundError("Reddit didn't return the edited content.");
    if (thing.kind === "t3") return mapPost(thing);
    const postId = rid("post", thing.data?.link_id ?? "t3_unknown");
    const { comments } = flattenRedditComments([thing], postId);
    if (!comments.length)
      throw new NotFoundError("Could not map the edited comment.");
    return comments[0];
  }

  /**
   * W33: Reddit titles are immutable, so `title`/`url` are ignored. The self
   * text goes through /api/editusertext; NSFW and spoiler have their own
   * toggles (/api/marknsfw|unmarknsfw, /api/spoiler|unspoiler). Resolves the
   * post as Reddit now has it.
   */
  async editPost(input: EditPostInput): Promise<Post> {
    const fullname = parseId(input.id).nativeId;
    let edited: Post | undefined;
    if (input.markdown !== undefined) {
      const r = await this.editContent(input.id, input.markdown);
      if ("title" in r) edited = r;
    }
    const toggle = async (path: string) => {
      await this.transport.request(`${BASE}${path}`, {
        method: "POST",
        requireAuth: true,
        auth: this.auth,
        body: { id: fullname },
        parse: "json",
      });
    };
    if (input.nsfw !== undefined)
      await toggle(input.nsfw ? "/api/marknsfw" : "/api/unmarknsfw");
    if (input.spoiler !== undefined)
      await toggle(input.spoiler ? "/api/spoiler" : "/api/unspoiler");
    if (edited && input.nsfw === undefined && input.spoiler === undefined)
      return edited;
    return this.getPost(input.id);
  }

  async deleteContent(id: JanusId): Promise<void> {
    const native = parseId(id).nativeId;
    await this.orWebApp(
      () =>
        this.transport.request(`${BASE}/api/del`, {
          method: "POST",
          requireAuth: true,
          auth: this.auth,
          body: { id: native },
          parse: "json",
        }),
      () =>
        native.startsWith("t1_")
          ? this.webGql("DeleteComment", { input: { commentId: native } })
          : this.webGql("DeletePost", { input: { postId: native } }),
    );
  }
  /**
   * Reddit's two-step media upload: lease an S3 slot via `/api/media/asset.json`
   * (returns a presigned POST policy), then multipart-POST the file to S3. The
   * public i.redd.it-style URL is `<action>/<key>`, which submitPost(kind:image)
   * then posts. Needs an authenticated (modhash) session.
   */
  async uploadImage(
    file: JanusFile,
  ): Promise<{ url: string; deleteToken?: string }> {
    if (!this.auth.modhash) throw new NotAuthenticatedError();
    let lease: any;
    try {
      lease = await this.transport.request<any>(
        `${BASE}/api/media/asset.json`,
        {
          method: "POST",
          requireAuth: true,
          auth: this.auth,
          body: { filepath: file.name, mimetype: file.mimeType },
          parse: "json",
        },
      );
    } catch (e) {
      // Reported 403 for cookie sessions (Oct 2026): lease the upload the way
      // reddit.com's composer does.
      if (!this.webAppOk(e)) throw e;
      return this.webUploadImage(file);
    }
    const action: string | undefined = lease?.args?.action;
    const fields: { name: string; value: string }[] = lease?.args?.fields ?? [];
    if (!action || fields.length === 0) {
      throw new NetworkError("Reddit didn't grant an upload lease.");
    }
    // `action` is protocol-relative ("//bucket.s3.amazonaws.com").
    const uploadUrl = action.startsWith("http") ? action : `https:${action}`;
    const form = new FormData();
    for (const f of fields) form.append(f.name, f.value);
    form.append("file", {
      uri: file.uri,
      name: file.name,
      type: file.mimeType,
    } as unknown as Blob);
    const res = await this.uploadFetch(uploadUrl, {
      method: "POST",
      body: form,
    });
    if (!res.ok) {
      throw new NetworkError(`Image upload failed (HTTP ${res.status}).`);
    }
    const key = fields.find((f) => f.name === "key")?.value;
    if (!key)
      throw new NetworkError("Reddit upload response was missing a key.");
    return { url: `${uploadUrl}/${key}` };
  }
  async moderate(target: JanusId, action: ModAction): Promise<void> {
    const id = parseId(target).nativeId; // fullname (t3_/t1_)
    const post = (path: string, body: Record<string, string | boolean>) =>
      this.transport.request(`${BASE}${path}`, {
        method: "POST",
        requireAuth: true,
        auth: this.auth,
        body: { ...body, id },
        parse: "json",
      });
    switch (action.kind) {
      case "remove":
        await post("/api/remove", { spam: false });
        return;
      case "approve":
        await post("/api/approve", {});
        return;
      case "lock":
        await post(action.locked ? "/api/lock" : "/api/unlock", {});
        return;
      case "pin":
        await post("/api/set_subreddit_sticky", { state: action.pinned });
        return;
      case "distinguish":
        await post("/api/distinguish", {
          how: action.distinguished ? "yes" : "no",
        });
        return;
      case "markNsfw":
        await post(action.nsfw ? "/api/marknsfw" : "/api/unmarknsfw", {});
        return;
    }
  }

  async getUser(id: JanusId): Promise<User> {
    const name = parseId(id).nativeId;
    const res = await this.transport.request<any>(
      withParams(`/user/${name}/about`, {}),
      { auth: this.auth },
    );
    if (!res || res.kind !== "t2") throw new NotFoundError("User not found.");
    return mapRedditUser(res);
  }

  async getUserContent(
    id: JanusId,
    kind: UserContentKind,
    page: PageRequest,
  ): Promise<Page<Post | Comment>> {
    const name = parseId(id).nativeId;
    const section =
      kind === "posts"
        ? "submitted"
        : kind === "comments"
          ? "comments"
          : kind === "saved"
            ? "saved"
            : "overview";
    const cursor = typeof page.cursor === "string" ? page.cursor : undefined;
    if (cursor?.startsWith("w:"))
      return this.profileFromWeb(cursor.slice(2), page.signal);
    if (!cursor && pageFirst("user")) {
      try {
        return await this.profileFromWeb(
          `/user/${name}/${section}/`,
          page.signal,
        );
      } catch (e) {
        if (noFallback(e, page.signal)) throw e;
      }
    }
    const url = withParams(`/user/${name}/${section}`, {
      limit: page.limit ?? 25,
      after: cursor,
      sr_detail: "true",
    });
    let res: any;
    try {
      res = await this.transport.request<any>(url, {
        auth: this.auth,
        signal: page.signal,
      });
    } catch (e) {
      // The profile's own web page: posts and comments, in order.
      if (!this.webOk("user", e, page.signal) || pageFirst("user")) throw e;
      return this.profileFromWeb(`/user/${name}/${section}/`, page.signal);
    }
    const children: any[] = res?.data?.children ?? [];
    const items: (Post | Comment)[] = [];
    for (const child of children) {
      if (child.kind === "t3") items.push(mapPost(child));
      else if (child.kind === "t1") {
        const d = child.data ?? {};
        const postId = rid("post", d.link_id ?? "t3_unknown");
        const { comments } = flattenRedditComments([child], postId);
        if (comments.length) {
          // The /user listing carries the comment's post + subreddit; surface
          // it so the profile can show context instead of a bare body.
          // NOTE: `sr_detail` is only expanded on links (t3) — Reddit's
          // comment JSON template has no sr_detail — so the icon is normally
          // absent here; it's backfilled below from this page's links, and
          // otherwise by the UI's icon resolver (getCommunityIcons).
          comments[0].context = {
            community: communityRef(d.subreddit, subredditIcon(d.sr_detail)),
            postTitle: d.link_title ? decodeEntities(d.link_title) : undefined,
          };
          items.push(comments[0]);
        }
      }
    }
    // Free backfill: an overview/saved page mixes links (with sr_detail) and
    // comments, often in the same subreddits.
    const icons = new Map<string, string>();
    for (const item of items) {
      if ("title" in item && item.community.icon)
        icons.set(item.community.id.toLowerCase(), item.community.icon);
    }
    for (const item of items) {
      const ref = "title" in item ? undefined : item.context?.community;
      if (ref && !ref.icon) ref.icon = icons.get(ref.id.toLowerCase());
    }
    return { items, nextCursor: res?.data?.after ?? undefined };
  }

  /** `/user/<me>/upvoted` — private to the signed-in user (see SourceAdapter). */
  async getUpvotedPosts(page: PageRequest): Promise<Page<Post>> {
    const me = this.account.username;
    if (!me || this.account.isGuest)
      throw new NotAuthenticatedError("Sign in to Reddit to see your upvotes.");
    const res = await this.transport.request<any>(
      withParams(`/user/${me}/upvoted`, {
        limit: page.limit ?? 25,
        after: typeof page.cursor === "string" ? page.cursor : undefined,
        sr_detail: "true",
      }),
      { auth: this.auth, signal: page.signal },
    );
    const children: any[] = res?.data?.children ?? [];
    return {
      items: children.filter((c) => c?.kind === "t3").map((c) => mapPost(c)),
      nextCursor: res?.data?.after ?? undefined,
    };
  }

  async blockUser(id: JanusId, blocked: boolean): Promise<void> {
    const name = parseId(id).nativeId;
    await this.transport.request(
      `${BASE}/api/${blocked ? "block_user" : "unfriend"}`,
      {
        method: "POST",
        requireAuth: true,
        auth: this.auth,
        body: blocked ? { name } : { name, type: "enemy" },
        parse: "json",
      },
    );
  }

  // --- Public-archive recovery ----------------------------------------------

  async recoverUserContent(
    id: JanusId,
    kind: UserContentKind,
    page: PageRequest,
  ): Promise<Page<Post | Comment>> {
    const author = parseId(id).nativeId;
    // Saved is a private, account-scoped list — no public archive of it exists.
    if (kind === "saved") return { items: [] };
    const before =
      typeof page.cursor === "number"
        ? page.cursor
        : typeof page.cursor === "string"
          ? Number(page.cursor) || undefined
          : undefined;
    const q = { limit: page.limit ?? 50, before, signal: page.signal };

    const fetchKind = async (
      k: ArchiveKind,
    ): Promise<{ items: (Post | Comment)[]; nextBefore?: number }> => {
      const res = await archiveAuthorContent(k, author, q, this.archiveFetch);
      const items =
        k === "posts"
          ? res.items.map((r) => archivedPostToPost(r, res.provider))
          : res.items.map((r) =>
              archivedCommentToComment(
                r,
                rid("post", r.linkId ?? "t3_unknown"),
                res.provider,
              ),
            );
      return { items, nextBefore: res.nextBefore };
    };

    if (kind === "posts" || kind === "comments") {
      const { items, nextBefore } = await fetchKind(kind);
      return { items, nextCursor: nextBefore };
    }
    // Overview: interleave posts + comments newest-first, one merged cursor.
    const [posts, comments] = await Promise.all([
      fetchKind("posts"),
      fetchKind("comments"),
    ]);
    const merged = [...posts.items, ...comments.items].sort(
      (a, b) => b.createdAt - a.createdAt,
    );
    const nextBefore = [posts.nextBefore, comments.nextBefore].filter(
      (n): n is number => typeof n === "number",
    );
    return {
      items: merged,
      // Page on while EITHER stream still has older content.
      nextCursor: nextBefore.length ? Math.max(...nextBefore) : undefined,
    };
  }

  async recoverRemovedComments(
    _postId: JanusId,
    comments: Comment[],
  ): Promise<Map<JanusId, RecoveredComment>> {
    const out = new Map<JanusId, RecoveredComment>();
    // Only spend a request when something is actually missing.
    const gaps = comments.filter((c) => removalReasonOf(c) !== null);
    if (gaps.length === 0) return out;

    // Look the missing comments up by their exact ids — exact and complete,
    // unlike scraping the thread (which caps at the newest 100).
    const ids = gaps.map((c) => parseId(c.id).nativeId); // t1_<id>
    const res = await archiveCommentsByIds(ids, this.archiveFetch);
    const byFullname = new Map(res.items.map((r) => [r.fullname, r]));
    for (const live of gaps) {
      const fullname = parseId(live.id).nativeId; // t1_<id>
      const rec = byFullname.get(fullname);
      const text = rec?.body?.trim();
      // The archive must actually hold the original — skip if it too is stripped.
      if (!rec || !text || text === "[removed]" || text === "[deleted]")
        continue;
      const reason = removalReasonOf(live);
      out.set(live.id, {
        text,
        author:
          reason === "user-deleted" && rec.author !== "[deleted]"
            ? rec.author
            : undefined,
        provenance: { source: res.provider, reason: reason ?? "unknown" },
      });
    }
    return out;
  }

  async getUnreadCount(): Promise<number> {
    if (!this.auth.modhash) return 0;
    try {
      const res = await this.transport.request<any>(
        withParams("/message/unread", { limit: 100 }),
        { auth: this.auth },
      );
      return (res?.data?.children ?? []).length;
    } catch {
      return 0;
    }
  }

  async getUnreadCounts(): Promise<UnreadCounts> {
    if (!this.auth.modhash) return { inbox: 0, messages: 0 };
    try {
      const res = await this.transport.request<any>(
        withParams("/message/unread", { limit: 100 }),
        { auth: this.auth },
      );
      const children: any[] = res?.data?.children ?? [];
      // t4 = private message; t1 = comment reply / username mention.
      const messages = children.filter(
        (c) => c?.kind === "t4" && !c?.data?.was_comment,
      ).length;
      return { inbox: children.length - messages, messages };
    } catch {
      return { inbox: 0, messages: 0 };
    }
  }

  async getInbox(
    filter: "all" | "replies" | "mentions" | "messages",
    page: PageRequest,
  ): Promise<Page<Notification>> {
    const section =
      filter === "replies"
        ? "comments"
        : filter === "mentions"
          ? "mentions"
          : filter === "messages"
            ? "messages"
            : "inbox";
    const url = withParams(`/message/${section}`, {
      limit: page.limit ?? 25,
      after: typeof page.cursor === "string" ? page.cursor : undefined,
    });
    const res = await this.transport.request<any>(url, {
      requireAuth: true,
      auth: this.auth,
      signal: page.signal,
    });
    const children: any[] = res?.data?.children ?? [];
    return {
      items: children.map((c) => mapRedditNotification(c)),
      nextCursor: res?.data?.after ?? undefined,
    };
  }

  async markRead(id: JanusId, read: boolean): Promise<void> {
    await this.transport.request(
      `${BASE}/api/${read ? "read_message" : "unread_message"}`,
      {
        method: "POST",
        requireAuth: true,
        auth: this.auth,
        body: { id: parseId(id).nativeId },
        parse: "json",
      },
    );
  }

  async markAllRead(): Promise<void> {
    await this.orWebApp(
      () =>
        this.transport.request(`${BASE}/api/read_all_messages`, {
          method: "POST",
          requireAuth: true,
          auth: this.auth,
          parse: "json",
        }),
      () =>
        this.webGql("MarkInboxAsRead", {
          input: { types: ["NOTIFICATIONS"] },
        }),
    );
  }

  async sendMessage(input: {
    to: JanusId;
    markdown: string;
    subject?: string;
  }): Promise<void> {
    await this.transport.request(`${BASE}/api/compose`, {
      method: "POST",
      requireAuth: true,
      auth: this.auth,
      body: {
        api_type: "json",
        to: parseId(input.to).nativeId,
        subject: input.subject?.trim().slice(0, 100) || "message",
        text: input.markdown,
      },
      parse: "json",
    });
  }
  /** Raw `/message/messages` thread listing → flat, mapped DirectMessage[]. */
  private async fetchMessages(page: PageRequest): Promise<{
    messages: DirectMessage[];
    nextCursor?: string;
  }> {
    const me = this.account.username;
    const url = withParams("/message/messages", {
      limit: page.limit ?? 50,
      after: typeof page.cursor === "string" ? page.cursor : undefined,
    });
    const res = await this.transport.request<any>(url, {
      requireAuth: true,
      auth: this.auth,
      signal: page.signal,
    });
    const children: any[] = res?.data?.children ?? [];
    const messages = flattenRedditMessages(children).map((d) =>
      mapRedditMessage(d, me),
    );
    return { messages, nextCursor: res?.data?.after ?? undefined };
  }

  async getConversations(page: PageRequest): Promise<Page<Conversation>> {
    const { messages, nextCursor } = await this.fetchMessages(page);
    return { items: groupConversations(messages), nextCursor };
  }

  async getMessageThread(
    correspondentId: JanusId,
    page: PageRequest,
  ): Promise<Page<DirectMessage>> {
    const name = parseId(correspondentId).nativeId;
    const { messages, nextCursor } = await this.fetchMessages(page);
    return { items: threadWith(messages, name), nextCursor };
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
    if (kind === "communities") {
      return this.searchCommunities(q, opts);
    }
    if (kind === "users") {
      const url = withParams("/users/search", {
        q,
        limit: opts.limit ?? 25,
        after: typeof opts.cursor === "string" ? opts.cursor : undefined,
      });
      const res = await this.transport.request<any>(url, {
        auth: this.auth,
        signal: opts.signal,
      });
      const children: any[] = res?.data?.children ?? [];
      return {
        items: children
          .filter((c) => c.kind === "t2")
          .map((c) => mapRedditUser(c.data)),
        nextCursor: res?.data?.after ?? undefined,
      };
    }
    // In-community search restricts to one subreddit via /r/{sub}/search + restrict_sr.
    const sub = opts.communityId
      ? parseId(opts.communityId).nativeId
      : undefined;
    // A page cursor names the route that made it ("j:" JSON, "p:" the
    // search page), so load-more stays on that route.
    const cursor = typeof opts.cursor === "string" ? opts.cursor : undefined;
    const order = routeOrder("search");
    const pageOk = order.includes("page");
    if (!cursor?.startsWith("p:") && order[0] !== "page") {
      // The JSON hosts (oauth, old — www blocks search; routes.ts): full
      // posts, 25 a page.
      try {
        const res = await this.transport.request<any>(
          withParams(sub ? `/r/${sub}/search` : "/search", {
            q,
            sort: opts.sort ?? "relevance",
            t: opts.timeWindow,
            limit: opts.limit ?? 25,
            after: cursor?.startsWith("j:") ? cursor.slice(2) : undefined,
            type: "link",
            sr_detail: "true",
            restrict_sr: sub ? "on" : undefined,
          }),
          { auth: this.auth, signal: opts.signal },
        );
        const children: any[] = res?.data?.children ?? [];
        const after: string | undefined = res?.data?.after ?? undefined;
        return {
          items: this.remember(
            children.filter((c) => c.kind === "t3").map(mapPost),
          ),
          nextCursor: after ? `j:${after}` : undefined,
        };
      } catch (e) {
        // Mid-pagination a JSON cursor means nothing to the search page.
        if (noFallback(e, opts.signal) || !pageOk || cursor?.startsWith("j:"))
          throw e;
      }
    }
    // Reddit's own search page (searchPage.ts): signed in or not.
    const who = this.account.id;
    const html = await this.transport.request<string>(
      searchPartialUrl({
        q,
        sort: opts.sort,
        timeWindow: opts.timeWindow,
        subreddit: sub,
        cursor: cursor?.startsWith("p:") ? cursor.slice(2) : undefined,
      }),
      { auth: this.auth, signal: opts.signal, parse: "text" },
    );
    const page = parseSearchPartial(html);
    if (!page.items.length && /blocked by network security/i.test(html)) {
      noteRouteBlocked(who, "search", "page", "FORBIDDEN");
      throw new ForbiddenError("Reddit blocked the search.");
    }
    noteRouteOk(who, "search", "page");
    if (!page.items.length) noteEmptyPage("search", html);
    return {
      items: this.remember(page.items),
      nextCursor:
        page.cursor && page.items.length ? `p:${page.cursor}` : undefined,
    };
  }

  resolveRemoteUrl(_url: string): Promise<ResolvedRemote> {
    // Reddit has no federation.
    return Promise.reject(new CapabilityError("resolveRemoteUrl"));
  }
}

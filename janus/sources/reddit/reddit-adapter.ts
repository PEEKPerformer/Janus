/**
 * RedditAdapter — implements the unified SourceAdapter over Reddit's web
 * `.json` endpoints via the engineered RedditTransport. The browse path
 * (feed / post / comments) is fully implemented; auth-gated writes are wired
 * but require login (which the prototype reaches anonymously, so they throw a
 * typed NotAuthenticatedError until accounts land). The rest are explicitly
 * marked not-yet-implemented rather than silently faked.
 *
 * Each read and write says what every route would do (the JSON request,
 * Reddit's app GraphQL, Reddit's web page or web app) and runs over its
 * op's routes (routeRunner.ts, routes.ts), so a route Reddit blocks hands
 * over to the next one. What the app API sends and how it maps lives in
 * gql/; here each plan only names the gql read to call.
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
  OwnPostList,
  UserContentKind,
  VoteResult,
  ResolvedRemote,
  ModAction,
  RecoveredComment,
  ReportOptions,
  InboxView,
  UnreadCounts,
  UploadedImage,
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
  PostRequirements,
  RichText,
} from "../../core/model";
import type { Page, PageRequest } from "../../core/pagination";
import { hangContinuation } from "../../core/comment-tree";
import { Vote } from "../../core/vote";
import { parseId, buildId, type JanusId } from "../../core/ids";
import {
  CapabilityError,
  ForbiddenError,
  NetworkError,
  NotFoundError,
  NotAuthenticatedError,
  ParseError,
} from "../../core/errors";
import {
  RedditTransport,
  type RedditAuth,
  type RawResponse,
  type RequestOptions,
} from "./transport";
import { jsonAccessError } from "./accessAnswer";
import {
  heldLease,
  priorityView,
  type HeldLease,
  type RequestPriority,
} from "../../core/requestBudget";
import { REDDIT_CAPABILITIES } from "./capabilities";
import {
  REDDIT_INSTANCE,
  rid,
  rkey,
  richText,
  communityRef,
  communityRoute,
  subredditIcon,
} from "./mappers/shared";
import { decode as decodeEntities } from "html-entities";
import { mapPost } from "./mappers/post";
import { redrawBody } from "./mappers/bodyMedia";
import { oldListingUrl, parseOldListing } from "./oldRedditPage";
import { parseSearchPartial, searchPartialUrl } from "./searchPage";
import {
  identifySession,
  type PageIdentity,
  type RedditIdentity,
} from "./identity";
import { sessionAccountId } from "./gql/token";
import {
  DEFAULT_ROUTES,
  isJsonHost,
  isRouteBlock,
  noFallback,
  noteEmptyPage,
  reportRouteEvent,
  routedTransport,
  routesToTry,
  type HealthOp,
  type RoutedOptions,
  type RouteOp,
  type WriteEndpoint,
} from "./routes";
import {
  isRefused,
  preflight,
  runRead,
  runWrite,
  upstream,
  type ReadPlan,
  type RouteCall,
  type RouteImpl,
  type RunnerEnv,
  type WritePlan,
} from "./routeRunner";
import { FULLNAME, jsonAfter, type ParsedCursor } from "./cursor";
import {
  createGqlRoute,
  GQL_CAPTURE_OPS,
  gqlRouteEvent,
  type GqlReads,
  type GqlRoute,
  type GqlRouteDeps,
} from "./gql";
import type { GqlCtx, GqlEvent, GqlStatus } from "./gql/context";
import { clearDeadHashes, type GqlOpName } from "./gql/operations";
import {
  craftedChildrenCursor,
  craftedRootsCursor,
} from "./gql/reads/comments";
import { dropSubredditInfo, dropUserProfile } from "./gql/reads/lookup";
import {
  notificationsPartialUrl,
  parseNotificationsPartial,
  type InboxPageFilter,
} from "./notificationsPage";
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
import { flattenRedditComments, mapPostedComment } from "./mappers/comment";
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

/**
 * Who restore and completeLogin read as. The adapter is still the guest
 * while they ask, but who the session is is a signed-in question: its JSON
 * hosts' health is kept apart from the guest's.
 */
const RESTORING_ACCOUNT = rid("user", "__restoring__");

/**
 * The most community names one getCommunityIcons call asks the app API:
 * each is its own request, and icons are optional.
 */
const GQL_ICONS_PER_CALL = 10;

/**
 * How long a modhash lookup JSON refused waits before it's asked again
 * (RedditAdapter.signedInAuth): a blocked JSON mustn't cost a request
 * per write.
 */
const MODHASH_RETRY_MS = 5 * 60_000;

/**
 * `transport` with every request it sends inside the account switch's
 * hold `lease`: what restore and completeLogin ask goes out even after an
 * await. Its priority views stay inside it too.
 */
function leaseBound(
  transport: RedditTransport,
  lease: HeldLease,
): RedditTransport {
  const view = Object.create(transport) as RedditTransport;
  view.request = <T = unknown>(url: string, options?: RequestOptions) =>
    lease(() => transport.request<T>(url, options));
  view.at = (priority) => leaseBound(transport.at(priority), lease);
  return view;
}

/**
 * The notification ids an inbox row from the notifications page or the app
 * API carries (several, comma-joined, when one row stands for a reply and
 * a mention of it). Undefined for a fullname: the JSON inbox's t1_/t4_ ids.
 */
function notificationIds(nativeId: string): string[] | undefined {
  if (FULLNAME.test(nativeId)) return undefined;
  const ids = nativeId
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length ? ids : undefined;
}

/**
 * The unread rows of an inbox page from a route that can't list just those.
 * Unread ones sit at the top, so a page with none ends the list instead of
 * reading back through everything you've seen.
 */
function unreadOf(page: Page<Notification>): Page<Notification> {
  const items = page.items.filter((n) => !n.read);
  return items.length > 0 ? { ...page, items } : { items };
}

function redditUser({ username, restriction }: RedditIdentity): AccountRef {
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
    ...(restriction ? { restriction } : null),
  };
}

/** Pure parser for the `/user/me/about.json` (t2) response. */
export function parseUserMe(res: any): {
  username: string;
  modhash?: string;
  isLoggedIn: boolean;
} {
  const d = res?.data ?? {};
  // Only the signed-in user's own t2 has these. Any one will do: Reddit has
  // been trimming this answer, and one field going missing must not read as
  // "signed out".
  const own =
    d.inbox_count !== undefined ||
    d.has_mail !== undefined ||
    d.pref_nightmode !== undefined ||
    !!d.modhash;
  return {
    username: d.name ?? "",
    modhash: d.modhash || undefined,
    isLoggedIn: own && !!d.name,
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

type RedditMoreRef = Extract<LoadMoreRef, { kind: "reddit" }>;

/**
 * Comments in a thread's first JSON page: what reddit.com itself asks for,
 * and what the app API's crafted page holds. Still one request.
 */
const THREAD_COMMENTS = 200;
/** Hidden replies JSON loads per tap, at one request each. */
const MORE_BY_ID = 20;

/** A comment's id without its `t1_`, as JSON's `more` stubs list them. */
const commentId36 = (c: Comment) => parseId(c.id).nativeId.replace(/^t1_/, "");

/**
 * What the app API is asked for a JSON thread's stub. It can't fetch replies
 * by id, but a cursor built from the parent's id lists all of its replies,
 * and one naming the roots already shown lists the roots after them. With no
 * list of those the only root cursor is the first page's, which would bring
 * back what's on screen.
 */
function appApiStub(
  more: RedditMoreRef,
): Extract<LoadMoreRef, { kind: "reddit-gql" }> | undefined {
  const base = {
    kind: "reddit-gql",
    missingCount: more.missingCount ?? more.childIds.length,
    depth: more.depth,
    ...(more.sort && { sort: more.sort }),
  } as const;
  if (more.parentId?.startsWith("t1_"))
    return {
      ...base,
      cursor: craftedChildrenCursor(more.parentId),
      parentId: more.parentId,
    };
  return more.shownRoots?.length
    ? { ...base, cursor: craftedRootsCursor(more.shownRoots), topLevel: true }
    : undefined;
}

/**
 * The app API's answer for a JSON stub, minus the comments of that level the
 * thread already shows, with their replies. What it says is still missing
 * goes on the last one kept.
 */
function onlyHidden(comments: Comment[], more: RedditMoreRef): Comment[] {
  const hidden = new Set(more.childIds);
  const shown = new Set(more.shownRoots);
  const wanted = (c: Comment) =>
    more.shownRoots
      ? !shown.has(commentId36(c))
      : !hidden.size || hidden.has(commentId36(c));
  let keep = true;
  const kept = comments.filter((c) => {
    if (c.depth === more.depth) keep = wanted(c);
    return keep;
  });
  // Nothing, or only what's on screen: a cursor it ignored, or the hidden
  // ones past its page. JSON can still fetch them by id.
  if (!kept.length && (comments.length || hidden.size))
    throw upstream(new ParseError("Reddit sent no new comments."));
  const rest = comments.find(
    (c) => c.depth === more.depth && c.continuation,
  )?.continuation;
  if (rest) hangContinuation(kept, rest, { depth: more.depth });
  return kept;
}

/**
 * A cursor the web pages can't continue (another route's) still lets them
 * start the list over: the UI drops the items it already has.
 */
const restartable = (c: ParsedCursor) =>
  c.route === "neutral" || c.route === "unknown";

/**
 * A real comment's fullname. The app API names the gaps it can't fill
 * `t1_deleted_<n>`, which mean nothing anywhere else.
 */
const COMMENT_FULLNAME = /^t1_[a-z0-9]+$/;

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

/**
 * A web page Reddit served whole that held nothing Janus could read: its
 * markup changed, most likely. A route block, not "not found", so with
 * "Web pages" first a read still moves on to JSON or the app API.
 */
function unreadablePage(what: "post" | "posts" | "comments"): ParseError {
  return new ParseError(`Janus couldn't read the ${what} on Reddit's page.`);
}

/** Comments shown above one opened on its own, the most Reddit gives. */
const CONTEXT = 8;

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
) => Promise<{ ok: boolean; status: number; text?: () => Promise<string> }>;

/** The text of an XML element in S3's reply (entities decoded). */
function xmlText(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  const v = m?.[1]
    ?.replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
  return v || undefined;
}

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
  /** Multipart upload fetch (the app's is index.ts'; else global fetch). */
  uploadFetch?: RedditUploadFetch;
  /**
   * Plain fetch for public archive providers (Arctic Shift / PullPush) — NOT
   * routed through the Reddit transport (different hosts, no auth). Defaults to
   * global fetch; injectable for tests.
   */
  archiveFetch?: ArchiveFetch;
  /** Delay used while polling for an async image submission (tests: instant). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Reddit's app GraphQL (gql/): the pieces that need the app, which
   * index.ts wires. Absent (most tests, the demo), no plan has an app API
   * route.
   */
  gql?: GqlRouteDeps;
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
  /** deps.transport and its routing, for {@link identityTransport}. */
  private readonly baseTransport: RedditTransport;
  private readonly routing: RoutedOptions;
  private readonly webCookie: (name: string) => Promise<string | undefined>;
  private readonly browser?: RedditBrowserBridge;
  private readonly csrfToken = () => this.webCookie("csrf_token");
  private auth: RedditAuth;
  /** The shared modhash lookup in flight (signedInAuth). */
  private modhashLookup?: Promise<void>;
  /** A modhash lookup JSON refused: not asked again before this. */
  private modhashRetryAt = 0;
  /** The modhash stored with the session: from its sign-in, however old. */
  private storedModhash?: string;
  private readonly uploadFetch: RedditUploadFetch;
  private readonly archiveFetch: ArchiveFetch;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Reddit's app GraphQL as a route (gql/index.ts); absent without deps.gql. */
  private readonly gqlRoute?: GqlRoute;

  constructor(deps: RedditAdapterDeps) {
    this.sleep =
      deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.webCookie = deps.webCookie ?? (async () => undefined);
    this.browser = deps.browser;
    // The route reads the adapter's account at each call: a switch is seen
    // at once, and reset() (login, restore, logout) drops what it kept.
    const gql = deps.gql
      ? createGqlRoute({
          ...deps.gql,
          webCookie: (name) => this.webCookie(name),
          account: () => this.account,
          onEvent: (e, routeOp) => this.reportGql(e, routeOp),
        })
      : undefined;
    this.gqlRoute = gql;
    // Every JSON read goes through the route table (routes.ts): when Reddit
    // blocks a host for one kind of read, the next host answers.
    this.baseTransport = deps.transport;
    this.routing = {
      cookie: (name) => this.webCookie(name),
      // The oauth write route's bearer: a signed-in token for this session,
      // not whatever token_v2 the jar holds (a stale or a guest one).
      bearer: gql && (() => gql.userBearer(deps.transport)),
    };
    this.transport = routedTransport(
      deps.transport,
      () => this.account.id,
      this.routing,
    );
    this.account = deps.account ?? guestAccount();
    this.auth = deps.auth ?? {};
    this.uploadFetch =
      deps.uploadFetch ??
      ((url, init) =>
        fetch(url, init) as Promise<{
          ok: boolean;
          status: number;
          text(): Promise<string>;
        }>);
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

  // --- Routes ---------------------------------------------------------------

  /** Signed in: the account says so, whether or not there's a modhash. */
  private get signedIn(): boolean {
    return !this.account.isGuest;
  }

  private env(): RunnerEnv {
    return { account: this.account.id, guest: this.account.isGuest };
  }

  /** A read over its op's routes (routeRunner.ts). */
  private read<T>(plan: ReadPlan<T>, env: RunnerEnv = this.env()): Promise<T> {
    return runRead(env, plan);
  }

  /** A write over its routes: never sent twice when it may have landed. */
  private write<T>(plan: WritePlan<T>): Promise<T> {
    return runWrite(this.env(), plan);
  }

  // --- Reddit's app API (gql/) ----------------------------------------------

  /**
   * An app API ctx for one call. A method, not a closure kept from the
   * constructor: on a withPriority() view `this.transport` is the view's,
   * so the app API's own window judges a background read as background.
   */
  private gqlCtx(routeOp: HealthOp, signal?: AbortSignal): GqlCtx {
    return this.gqlRoute!.ctx(this.transport, {
      routeOp,
      signal,
      remember: (posts) => this.remember(posts),
      postMeta: (id) => this.postMeta.get(id),
    });
  }

  /** A plan's app API route: `read` with a ctx, or none without the route. */
  private viaGql<T>(
    routeOp: HealthOp,
    read: (r: GqlReads, ctx: GqlCtx, c: RouteCall) => Promise<T>,
  ): RouteImpl<T> | undefined {
    const g = this.gqlRoute;
    return g && ((c) => read(g.reads, this.gqlCtx(routeOp, c.signal), c));
  }

  /** The app API's telemetry, as the route events the JSON hosts report. */
  private reportGql(e: GqlEvent, routeOp: string): void {
    reportRouteEvent(gqlRouteEvent(e, routeOp));
  }

  /** Settings → About: the app API's token, window and retired queries. */
  gqlStatus(): GqlStatus | undefined {
    return this.gqlRoute?.status();
  }

  /**
   * Settings → About → "Retry all hosts": forget the token, its mint
   * cooldown, the session's lookups and every retired query.
   */
  resetGqlState(): void {
    this.gqlRoute?.reset();
    clearDeadHashes();
  }

  /**
   * Settings → About's capture: one app API answer only a signed-in
   * session sees (gql/index.ts GQL_CAPTURE_OPS), as Reddit sent it. The
   * request isn't part of it, so the token never is.
   */
  async fetchGqlForDiagnostics(op: string): Promise<string> {
    const g = this.gqlRoute;
    const known = Object.prototype.hasOwnProperty.call(GQL_CAPTURE_OPS, op);
    const vars = known ? GQL_CAPTURE_OPS[op as GqlOpName] : undefined;
    if (!g || !vars) throw new CapabilityError(`capturing ${op}`);
    if (!this.signedIn)
      throw new NotAuthenticatedError(
        "Sign in to Reddit to capture its app data.",
      );
    return g.diagnostics(this.transport, op as GqlOpName, vars());
  }

  /**
   * A classic write: POST www /api/<path>, which routedWrite sends to the
   * runner's hosts under the write's own health key. A write that mustn't
   * land twice is never resent by the transport either.
   */
  private async apiPost<T = any>(
    path: string,
    w: { endpoint: WriteEndpoint; idempotent: boolean },
    c: RouteCall,
    body?: RequestOptions["body"],
  ): Promise<T> {
    return this.transport.request<T>(`${BASE}/api/${path}`, {
      method: "POST",
      requireAuth: true,
      auth: await this.signedInAuth(),
      body,
      parse: "json",
      routes: c.hosts,
      onRoute: c.onRoute,
      routeKey: `write:${w.endpoint}`,
      idempotent: w.idempotent,
    });
  }

  /** A JSON read's request, sent to the runner's hosts. */
  private async getJson(
    path: string,
    params: Record<string, string | number | undefined>,
    c: RouteCall,
    options: Pick<RequestOptions, "requireAuth" | "forgiveBlocks"> = {},
  ): Promise<any> {
    return this.transport.request<any>(withParams(path, params), {
      ...options,
      auth: options.requireAuth ? await this.signedInAuth() : this.auth,
      signal: c.signal,
      routes: c.hosts,
      onRoute: c.onRoute,
    });
  }

  /**
   * The auth for a request only a signed-in session may send, with its
   * modhash. A session the app API restored has none: the first request
   * that needs one asks JSON's /user/me for it, then it's kept. Callers
   * meanwhile share that one lookup. When JSON refuses, it isn't asked
   * again for {@link MODHASH_RETRY_MS} and the request goes with the one
   * stored at sign-in, which may still do. Without that either, the
   * transport refuses it before sending, and the next route takes over.
   */
  private async signedInAuth(): Promise<RedditAuth> {
    if (
      this.signedIn &&
      !this.auth.modhash &&
      Date.now() >= this.modhashRetryAt
    )
      await (this.modhashLookup ??= this.lookUpModhash().finally(() => {
        this.modhashLookup = undefined;
      }));
    if (this.signedIn && !this.auth.modhash && this.storedModhash)
      return { modhash: this.storedModhash };
    return this.auth;
  }

  private async lookUpModhash(): Promise<void> {
    const account = this.account;
    // Every JSON host has refused profile reads often enough to be cooling
    // down: this one would be refused too. routes.ts says when to ask again.
    if (!routesToTry(account.id, "user").some(isJsonHost)) return;
    try {
      const me = parseUserMe(
        await this.transport.request<any>(withParams("/user/me/about", {}), {
          auth: this.auth,
          // Shared by whoever needs it: a write may be waiting, so never a
          // background caller's tier.
          priority: "interactive",
        }),
      );
      // The session changed meanwhile: the answer is someone else's.
      if (this.account !== account) return;
      if (
        me.modhash &&
        me.username.toLowerCase() === account.username.toLowerCase()
      )
        this.auth = { modhash: me.modhash };
      else this.modhashRetryAt = Date.now() + MODHASH_RETRY_MS;
    } catch (e) {
      // Only a refusal says JSON is closed. A lost signal or a rate limit
      // doesn't, so the next request that needs it asks again.
      if (isRouteBlock(e) && this.account === account)
        this.modhashRetryAt = Date.now() + MODHASH_RETRY_MS;
    }
  }

  /** A new session: its modhash, if it has none, may be asked at once. */
  private forgetModhashLookup(stored?: string): void {
    this.modhashLookup = undefined;
    this.modhashRetryAt = 0;
    this.storedModhash = stored;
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
    // A single community's feed can come from Reddit's own feed page, its
    // cursor "p:"-tagged so load-more stays on it. Home, r/all, r/popular, a
    // multi or a+b read the reddit.com page at the JSON's own path ("w:").
    const sub =
      query.communityId && !query.multiId
        ? parseId(query.communityId).nativeId
        : undefined;
    const communitySub =
      sub && !/^(all|popular)$/i.test(sub) && !sub.includes("+")
        ? sub
        : undefined;
    const all = sub
      ? /^all$/i.test(sub)
      : !query.multiId && query.listingType === "all";
    // Reddit refuses r/all's JSON for some sorts (new, rising) while its hosts
    // serve every other feed. Old Reddit's page and the app API read it in
    // any sort, so they go first, and no JSON host is marked down for it.
    const viaOldReddit = all && this.signedIn;
    return this.read<Page<Post>>({
      op: "listing",
      cursor: typeof page.cursor === "string" ? page.cursor : undefined,
      signal: page.signal,
      prefer: viaOldReddit ? "gql" : undefined,
      json: (c) => this.feedFromJson(query, page.limit, c, viaOldReddit),
      gql: this.viaGql("listing", (r, ctx, c) =>
        all
          ? this.allFromOldReddit(query, r, ctx, c)
          : r.feed(ctx, query, { cursor: c.cursor, limit: page.limit }),
      ),
      page: (c) => this.feedFromWeb(query, communitySub, c),
      accepts: {
        // A post's fullname is both JSON's `after` and, in base64, the app
        // API's: a feed can change between them mid-scroll.
        gql: (c) => c.route === "neutral" || c.tag === "g",
        page: (c) =>
          c.tag === "w" || (c.tag === "p" ? !!communitySub : restartable(c)),
      },
    });
  }

  private async feedFromJson(
    query: FeedQuery,
    limit: number | undefined,
    c: RouteCall,
    forgiveBlocks: boolean,
  ): Promise<Page<Post>> {
    const res = await this.getJson(
      this.feedPath(query),
      {
        limit: limit ?? 25,
        after: jsonAfter(c.cursor),
        sr_detail: "true",
        t: query.timeWindow,
      },
      c,
      { forgiveBlocks },
    );
    // An answer about the community in place of a listing. It comes with a
    // 403 or 404, which the transport reads; a 200 is read here.
    const denied = jsonAccessError(
      res,
      query.communityId ? parseId(query.communityId).nativeId : undefined,
    );
    if (denied) throw denied;
    const children: any[] = res?.data?.children ?? [];
    return {
      items: this.remember(
        children.filter((c) => c.kind === "t3").map(mapPost),
      ),
      nextCursor: res?.data?.after ?? undefined,
    };
  }

  /**
   * r/all for the app API route: Reddit's app has no such feed any more, so
   * old Reddit's page says which posts are on it (oldRedditPage.ts). What
   * goes wrong with that page is no mark against the app API, which serves
   * every other feed.
   */
  private async allFromOldReddit(
    query: FeedQuery,
    r: GqlReads,
    ctx: GqlCtx,
    c: RouteCall,
  ): Promise<Page<Post>> {
    // Old Reddit sends a guest to its login page.
    if (!this.signedIn) throw preflight(new NotAuthenticatedError());
    const url = oldListingUrl(this.feedPath(query), {
      timeWindow: query.timeWindow,
      after: jsonAfter(c.cursor),
    });
    let html: string;
    try {
      html = await this.transport.request<string>(url, {
        auth: this.auth,
        signal: c.signal,
        parse: "text",
      });
    } catch (e) {
      throw isRouteBlock(e) ? upstream(e as Error) : e;
    }
    const { ids, more } = parseOldListing(html);
    if (!ids.length) {
      if (c.cursor) return { items: [] };
      throw upstream(new ParseError("Reddit sent no posts for r/all."));
    }
    const posts = await r.postsByIds(ctx, ids);
    return {
      items: posts.filter((p): p is Post => p !== null),
      nextCursor: more ? ids[ids.length - 1] : undefined,
    };
  }

  /** A feed off Reddit's web pages: its own next page, else the first. */
  private feedFromWeb(
    query: FeedQuery,
    communitySub: string | undefined,
    c: RouteCall,
  ): Promise<Page<Post>> {
    if (c.cursor?.tag === "p" && communitySub)
      return this.feedFromPage(communitySub, query, c.cursor.value, c.signal);
    if (c.cursor?.tag === "w")
      return this.listingFromWeb(c.cursor.value, "listing", c.signal, true);
    if (communitySub)
      return this.feedFromPage(communitySub, query, undefined, c.signal);
    // Home, r/all, r/popular, a multi: the reddit.com page at the same path
    // the JSON lives at (/best.json ↔ /best/).
    const t = query.timeWindow
      ? `?t=${encodeURIComponent(query.timeWindow)}`
      : "";
    return this.listingFromWeb(
      `${this.feedPath(query)}/${t}`,
      "listing",
      c.signal,
    );
  }

  /** One page of a community's feed from Reddit's own feed page. */
  private async feedFromPage(
    subreddit: string,
    query: FeedQuery,
    after: string | undefined,
    signal?: AbortSignal,
  ): Promise<Page<Post>> {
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
    if (!parsed.items.length && /blocked by network security/i.test(html))
      throw new ForbiddenError("Reddit blocked this feed.");
    if (!parsed.items.length) {
      noteEmptyPage("listing", html);
      if (!after) throw unreadablePage("posts");
    }
    return {
      items: this.remember(parsed.items),
      nextCursor:
        parsed.after && parsed.items.length ? `p:${parsed.after}` : undefined,
    };
  }

  /**
   * Post → its subreddit and permalink. The thread page fallback needs the
   * subreddit (Reddit's comment partial asks for it, and getComments only
   * gets the post id). Filled from every post the adapter maps. Bounded; the
   * oldest entries go first.
   */
  private readonly postMeta = new Map<
    JanusId,
    { sub: string; permalink?: string; comments?: number }
  >();
  private remember(posts: Post[]): Post[] {
    for (const p of posts) {
      this.postMeta.delete(p.id);
      this.postMeta.set(p.id, {
        sub: p.community.name,
        permalink: p.permalinkRoute?.params?.permalink,
        // A thread page with no comments for a post that has some is a
        // page Janus failed to read, not an empty thread.
        comments: p.commentCount,
      });
    }
    while (this.postMeta.size > 2000) {
      const oldest = this.postMeta.keys().next().value;
      if (oldest === undefined) break;
      this.postMeta.delete(oldest);
    }
    return posts;
  }

  async getPost(id: JanusId): Promise<Post> {
    const kept = this.threadPost;
    this.threadPost = undefined;
    if (kept?.post.id === id && Date.now() - kept.at < 5_000)
      return this.remember([kept.post])[0];
    return this.read<Post>({
      op: "comments",
      json: async (c) => {
        const res = await this.getJson(
          `/comments/${base36(parseId(id).nativeId)}`,
          { sr_detail: "true", limit: 1 },
          c,
        );
        const child = res?.[0]?.data?.children?.[0];
        if (!child) throw new NotFoundError("Post not found.");
        return this.remember([mapPost(child)])[0];
      },
      gql: this.viaGql("comments", (r, ctx) => r.post(ctx, id)),
      page: () => this.postFromWeb(id),
    });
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
    return this.read<Page<Comment>>({
      op: "comments",
      signal: opts.signal,
      json: async (c) => {
        const res = await this.threadJson(
          `/comments/${base36(parseId(postId).nativeId)}`,
          { sort: opts.sort, limit: opts.limit ?? THREAD_COMMENTS },
          c,
        );
        const { comments, topLevelMore } = flattenRedditComments(
          res?.[1]?.data?.children ?? [],
          postId,
          { sort: opts.sort },
        );
        // The roots Reddit held back load from a row after the last one.
        if (topLevelMore)
          hangContinuation(comments, {
            ...topLevelMore,
            shownRoots: comments.filter((x) => !x.parentId).map(commentId36),
          });
        return { items: comments };
      },
      gql: this.viaGql("comments", (r, ctx) =>
        r.comments(ctx, postId, { sort: opts.sort, limit: opts.limit }),
      ),
      page: (c) => this.commentsFromWeb(postId, opts.sort, c.signal),
    });
  }

  /**
   * A thread's JSON leads with the post. Kept for a moment, for the getPost
   * a pull-to-refresh makes when the comments are in, so the post's new
   * score, lock or edit doesn't cost a request of its own.
   */
  private threadPost?: { post: Post; at: number };
  private async threadJson(
    path: string,
    params: Record<string, string | number | undefined>,
    c: RouteCall,
  ): Promise<any> {
    const res = await this.getJson(path, params, c);
    const child = res?.[0]?.data?.children?.[0];
    if (child?.kind === "t3")
      this.threadPost = { post: mapPost(child), at: Date.now() };
    return res;
  }

  /**
   * One comment where it was said: up to {@link CONTEXT} comments above it,
   * topmost first, and its replies. It's what reddit.com shows for a link to
   * a comment, and one request on every route.
   */
  private conversation(
    postId: JanusId,
    commentId: JanusId,
    opts: { sort?: string; signal?: AbortSignal },
  ): Promise<Comment[]> {
    const post = base36(parseId(postId).nativeId);
    const fullname = parseId(commentId).nativeId;
    const path = `/comments/${post}/comment/${fullname.replace(/^t1_/, "")}`;
    const has = (items: Comment[]) => items.some((c) => c.id === commentId);
    return this.read<Comment[]>({
      op: "comments",
      signal: opts.signal,
      json: async (c) => {
        const res = await this.getJson(
          path,
          { context: CONTEXT, sort: opts.sort },
          c,
        );
        const top: any[] = res?.[1]?.data?.children ?? [];
        const { comments } = flattenRedditComments(top, postId);
        // Deleted without a trace, or removed: Reddit sends the post alone.
        if (!has(comments)) throw new NotFoundError("Comment not found.");
        // Where the topmost one hangs, for a thread that has its parent.
        const parent: unknown = top.find((t) => t.kind === "t1")?.data
          ?.parent_id;
        if (typeof parent === "string" && parent.startsWith("t1_"))
          comments[0].parentId = rid("comment", parent);
        return comments;
      },
      gql: this.viaGql("comments", (r, ctx) =>
        r.conversation(ctx, postId, fullname, {
          sort: opts.sort,
          parents: CONTEXT,
        }),
      ),
      page: async (c) => {
        const html = await this.webPage(
          `${path}/?context=${CONTEXT}`,
          c.signal,
        );
        const { items } = parseCommentsPartial(html, postId);
        if (!has(items)) {
          noteEmptyPage("comments", html);
          throw unreadablePage("comments");
        }
        return items;
      },
    });
  }

  /** Comments read off a post's web page by getPost, for getComments. */
  private readonly webComments = new Map<
    string,
    { items: Comment[]; topLevel?: LoadMoreRef; expected: number }
  >();

  /**
   * A reddit.com web page as HTML, answering Reddit's JS check on the way
   * (webChallenge.ts). A block page or a check we can't answer is a
   * ForbiddenError (the runner records it against the page route).
   */
  private async webPage(path: string, signal?: AbortSignal): Promise<string> {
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
    if (html === undefined || refused(html))
      throw new ForbiddenError("Reddit wouldn't show this page.");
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
    /** A later page: an empty one is the end of the list. */
    continued = false,
  ): Promise<Page<Post>> {
    const html = await this.webPage(path, signal);
    const parsed = parseListingPartial(html);
    if (!parsed.items.length) {
      noteEmptyPage(op, html);
      if (!continued) throw unreadablePage("posts");
    }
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
    const html = await this.webPage(`/comments/${native}/`);
    const post = parseListingPartial(html).items[0];
    // The page came back but held no post Janus could read: Reddit changed
    // its markup, more likely than the post being gone (that's a 404).
    if (!post) {
      noteEmptyPage("comments", html);
      throw unreadablePage("post");
    }
    const { items, topLevel } = parseCommentsPartial(html, id);
    this.webComments.set(id, { items, topLevel, expected: post.commentCount });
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
    const sub = this.postMeta.get(postId)?.sub;
    if (sub) return this.commentsFromPage(postId, sub, sort, signal);
    const kept = this.webComments.get(postId);
    if (kept) {
      this.webComments.delete(postId);
      if (!kept.items.length && kept.expected > 0)
        throw unreadablePage("comments");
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
    /** A later page: an empty one is the end of the list. */
    continued = false,
  ): Promise<Page<Post | Comment>> {
    let html = await this.webPage(path, signal);
    let parsed = parseProfileListing(html);
    // Some profile pages arrive as an empty shell that the browser fills in
    // (Oct 2026: /user/<u>/overview/ does, /submitted/ and /comments/ don't).
    // The tab's own partial carries the same rows.
    const tab = /^\/user\/([^/]+)\/([a-z]+)\/$/.exec(path);
    if (!parsed.items.length && tab) {
      const section = tab[2] === "submitted" ? "posts" : tab[2];
      html = await this.webPage(
        `/svc/shreddit/profiles/profile_${section}-more-posts/new/?name=${tab[1]}`,
        signal,
      );
      parsed = parseProfileListing(html);
    }
    if (!parsed.items.length) {
      noteEmptyPage("user", html);
      if (!continued) throw unreadablePage("posts");
    }
    this.remember(parsed.items.filter((i): i is Post => "title" in i));
    return {
      items: parsed.items,
      nextCursor:
        parsed.next && parsed.items.length ? `w:${parsed.next}` : undefined,
    };
  }

  /**
   * One reddit.com GraphQL operation, as its own client sends it: POST
   * /svc/shreddit/graphql with {operation, variables, csrf_token} (the
   * token must match the cookie). If Reddit turns the app's request away,
   * the hidden browser sends it from reddit.com itself. Success means
   * `data.<op>.ok`, no errors, no warnings (a warning is a silent
   * rejection). Signed out there's nothing to send it as (so webUploadImage
   * isn't sent either): the write's other routes say why.
   */
  private async webGql(
    operation: string,
    variables: object,
  ): Promise<Record<string, unknown>> {
    if (!this.signedIn) throw preflight(new NotAuthenticatedError());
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
    if (!this.signedIn) throw preflight(new NotAuthenticatedError());
    const post = parseId(input.postId).nativeId;
    const parent = parseId(input.parentId).nativeId;
    const fields: Record<string, string> = {
      csrf_token: (await this.csrfToken()) ?? "",
      content: input.markdown,
      mode: "markdown",
      recaptchaToken: "",
    };
    if (parent.startsWith("t1_")) fields.parentId = parent;
    const sub = this.postMeta.get(input.postId)?.sub;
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
      // Neither a refusal nor the comment: it may well be up (outbox.ts).
      if (!failed)
        throw new ParseError("Reddit didn't return the new comment.");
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
    return this.webPage(path);
  }

  /** A thread's comments from Reddit's own thread page. */
  private async commentsFromPage(
    postId: JanusId,
    subreddit: string,
    sort: string | undefined,
    signal?: AbortSignal,
  ): Promise<Page<Comment>> {
    const html = await this.transport.request<string>(
      postCommentsUrl({
        subreddit,
        postFullname: base36(parseId(postId).nativeId),
        sort,
      }),
      { auth: this.auth, signal, parse: "text" },
    );
    const parsed = parseCommentsPartial(html, postId);
    if (!parsed.items.length && /blocked by network security/i.test(html))
      throw new ForbiddenError("Reddit blocked this thread.");
    if (!parsed.items.length) {
      noteEmptyPage("comments", html);
      if ((this.postMeta.get(postId)?.comments ?? 0) > 0)
        throw unreadablePage("comments");
    }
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
   * follow-on keeps what's loaded. The stub still unfollowed, the failed
   * one included, is the last root's continuation, so the rest of the
   * thread stays a tap away.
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
    if (ref) hangContinuation(out, ref);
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
    switch (more.kind) {
      case "reddit-page":
        // A stub from a page-sourced thread means nothing to another route.
        return this.read({
          op: "comments",
          pinned: "page",
          page: (c) => this.pageMoreComments(postId, more, c.signal),
        });
      case "reddit-gql": {
        // A stub the app API made: only the app API can follow it, even
        // while it's cooling down.
        const gql = this.viaGql("comments", (r, ctx) =>
          r.moreComments(ctx, postId, more),
        );
        if (!gql) throw new CapabilityError("loadMoreComments(reddit-gql)");
        return this.read({ op: "comments", pinned: "gql", gql });
      }
      case "reddit": {
        const ref = appApiStub(more);
        return this.read({
          op: "comments",
          json: (c) => this.jsonMoreComments(postId, more, c),
          gql:
            ref &&
            this.viaGql("comments", async (r, ctx) =>
              onlyHidden(await r.moreComments(ctx, postId, ref), more),
            ),
          // JSON takes a request per hidden reply, the app API one for the
          // lot. For a single reply JSON's brings just that one.
          prefer: more.childIds.length === 1 ? undefined : "gql",
        });
      }
      default:
        throw new CapabilityError(
          "loadMoreComments expects a reddit LoadMoreRef",
        );
    }
  }

  /**
   * A stub from a page-sourced thread: POST it like reddit.com does. If
   * Reddit says the stub's level goes on (more roots, or more of the same
   * parent's replies), that stub is the continuation of the last comment
   * at the stub's level.
   */
  private async pageMoreComments(
    postId: JanusId,
    more: Extract<LoadMoreRef, { kind: "reddit-page" }>,
    signal?: AbortSignal,
  ): Promise<Comment[]> {
    const { items, rest } = await this.postMoreComments(postId, more, signal);
    if (rest) hangContinuation(items, rest, { depth: more.depth });
    return items;
  }

  /**
   * Hidden replies by id, a request each, so at most {@link MORE_BY_ID} of
   * them: the others, and any that failed, are the continuation of the last
   * one loaded. When none loads, the failure, so the next route gets the
   * read (or the row says so) rather than an empty answer.
   */
  private async jsonMoreComments(
    postId: JanusId,
    more: RedditMoreRef,
    c: RouteCall,
  ): Promise<Comment[]> {
    if (!more.childIds.length) return this.jsonDeeperReplies(postId, more, c);
    const ids = more.childIds.slice(0, MORE_BY_ID);
    const results = await Promise.all(
      ids.map((id) =>
        this.jsonComment(postId, id, more.sort, c).then(
          (child) => ({ id, child, error: undefined }),
          (error: unknown) => ({ id, child: undefined, error }),
        ),
      ),
    );
    const children = results.map((r) => r.child).filter(Boolean);
    const { comments } = flattenRedditComments(children, postId, {
      depth: more.depth,
      sort: more.sort,
    });
    // A 404 is a comment that's gone; anything else may load next time.
    const failed = results.filter(
      (r) => r.error && !(r.error instanceof NotFoundError),
    );
    if (!comments.length && failed.length)
      throw (failed.find((r) => isRouteBlock(r.error)) ?? failed[0]).error;
    const left = [
      ...failed.map((r) => r.id),
      ...more.childIds.slice(MORE_BY_ID),
    ];
    if (!left.length) return comments;
    const { missingCount, shownRoots, ...stub } = more;
    const count = (missingCount ?? more.childIds.length) - comments.length;
    const rest: RedditMoreRef = {
      ...stub,
      childIds: left,
      ...(count > left.length && { missingCount: count }),
      ...(shownRoots && {
        shownRoots: [
          ...shownRoots,
          ...comments.filter((x) => !x.parentId).map(commentId36),
        ],
      }),
    };
    // Every one of these was gone: the next ones, rather than "no more".
    if (!comments.length) return this.jsonMoreComments(postId, rest, c);
    hangContinuation(comments, rest);
    return comments;
  }

  /** One comment with its replies. The path resolves without the subreddit. */
  private async jsonComment(
    postId: JanusId,
    id: string,
    sort: string | undefined,
    c: RouteCall,
  ): Promise<any> {
    const res = await this.getJson(
      `/comments/${base36(parseId(postId).nativeId)}/comment/${id}`,
      { sort },
      c,
    );
    return res?.[1]?.data?.children?.[0];
  }

  /**
   * "Continue this thread": Reddit stops a thread at its depth limit with a
   * stub that names no replies. Read from their parent, they come with it.
   */
  private async jsonDeeperReplies(
    postId: JanusId,
    more: RedditMoreRef,
    c: RouteCall,
  ): Promise<Comment[]> {
    if (!more.parentId?.startsWith("t1_")) return [];
    const parent = await this.jsonComment(
      postId,
      more.parentId.slice(3),
      more.sort,
      c,
    );
    if (!parent) return [];
    const [owner, ...replies] = flattenRedditComments([parent], postId, {
      depth: more.depth - 1,
      sort: more.sort,
    }).comments;
    // The parent is on screen already: what's behind its own stub is more
    // of the replies' level.
    if (owner?.loadMore)
      hangContinuation(replies, owner.loadMore, { parentId: owner.id });
    return replies;
  }

  // --- Write / interactions -------------------------------------------------

  async vote(target: JanusId, vote: Vote): Promise<VoteResult> {
    const id = parseId(target).nativeId;
    const state = vote > 0 ? "UP" : vote < 0 ? "DOWN" : "NONE";
    const w = { endpoint: "vote", idempotent: true } as const;
    const g = this.gqlRoute;
    await this.write<unknown>({
      ...w,
      classic: (c) => this.apiPost("vote", w, c, { id, dir: vote }),
      gql:
        g &&
        ((c) => g.writes.vote(this.gqlCtx("write:vote", c.signal), id, vote)),
      web: () =>
        id.startsWith("t1_")
          ? this.webGql("UpdateCommentVoteState", {
              input: { commentId: id, voteState: state },
            })
          : this.webGql("UpdatePostVoteState", {
              input: { postId: id, voteState: state },
            }),
    });
    // No route's answer carries the new score.
    return { userVote: vote };
  }

  async save(target: JanusId, saved: boolean): Promise<void> {
    const id = parseId(target).nativeId;
    const saveState = saved ? "SAVED" : "NONE";
    const w = {
      endpoint: saved ? "save" : "unsave",
      idempotent: true,
    } as const;
    const g = this.gqlRoute;
    await this.write<unknown>({
      ...w,
      classic: (c) => this.apiPost(w.endpoint, w, c, { id }),
      gql:
        g &&
        ((c) =>
          g.writes.save(
            this.gqlCtx(`write:${w.endpoint}`, c.signal),
            id,
            saved,
          )),
      web: () =>
        id.startsWith("t1_")
          ? this.webGql("UpdateCommentSaveState", {
              input: { commentId: id, saveState },
            })
          : this.webGql("UpdatePostSaveState", {
              input: { postId: id, saveState },
            }),
    });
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
    // Two reports are two reports.
    const w = { endpoint: "report", idempotent: false } as const;
    const fullname = parseId(target).nativeId;
    const g = this.gqlRoute;
    await this.write({
      ...w,
      classic: async (c) => {
        const res = await this.apiPost("report", w, c, {
          api_type: "json",
          thing_id: fullname,
          reason: (reason.trim() || rule || "other").slice(0, 100),
          rule_reason: rule || undefined,
        });
        // A 200 all the same when Reddit didn't take it.
        const errs = res?.json?.errors;
        if (Array.isArray(errs) && errs.length)
          throw new NotFoundError(
            `Reddit rejected the report: ${errs[0]?.[1] ?? "unknown error"}`,
          );
      },
      // Last, and unverified signed in: the UI's WebView hand-off follows.
      gql:
        g &&
        ((c) =>
          g.writes.report(
            this.gqlCtx("write:report", c.signal),
            fullname,
            reason,
            opts,
          )),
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
   * we just ask whose it is ({@link identify}). Answered by the app API there
   * is no modhash: the first classic write that needs one asks JSON for it,
   * and the writes step aside for the app API's and the web app's if JSON
   * won't say.
   */
  async completeLogin(
    input: LoginInput,
  ): Promise<{ account: AccountRef; secret: SecretBundle }> {
    // Before the first await: only then is an account switch's hold on the
    // stack to be taken along.
    const lease = heldLease();
    // A new session: no token, lookup or cooldown of the last one carries over.
    this.gqlRoute?.reset();
    this.forgetModhashLookup();
    const web = input.mode === "webview" ? input : undefined;
    const me = await this.identify(lease, web?.page).catch((e) => {
      if (e instanceof NotAuthenticatedError)
        throw new NotAuthenticatedError(
          "Reddit login didn't complete. Please try again.",
        );
      throw e;
    });
    this.auth = me.modhash ? { modhash: me.modhash } : {};
    this.account = redditUser(me);
    const sessionCookie = web?.capturedCookie ?? "";
    return {
      account: this.account,
      secret: { source: "reddit", sessionCookie, modhash: me.modhash ?? "" },
    };
  }

  /**
   * Rehydrate on launch — the cookie must already be back in the jar (RN
   * side). Throws NotAuthenticatedError only when Reddit says the session is
   * over; anything else means it couldn't be asked.
   */
  async restore(secret: SecretBundle): Promise<AccountRef> {
    // Before the first await, as in completeLogin.
    const lease = heldLease();
    if (secret.source !== "reddit")
      throw new Error("restore() got a non-reddit secret");
    this.auth = {};
    this.gqlRoute?.reset();
    this.forgetModhashLookup(secret.modhash);
    const me = await this.identify(lease);
    if (me.modhash) this.auth = { modhash: me.modhash };
    this.account = redditUser(me);
    return this.account;
  }

  /**
   * Whose session is live, asked while the app is already using it (a
   * launch signs in from the stored identity first). Nothing in flight is
   * disturbed: no reset, and the app API's token is the one reads use.
   */
  async confirmSession(): Promise<AccountRef> {
    const account = this.account;
    const me = await this.identify();
    if (this.account === account && me.modhash)
      this.auth = { modhash: me.modhash };
    return redditUser(me);
  }

  /**
   * Whose session the cookie jar holds (restore, completeLogin), asked while
   * the adapter is still the guest; identity.ts weighs the answers.
   *
   * The app API goes first: it is what still answers, and its "nobody" is
   * about this very session. It is told to expect a signed-in token: by the
   * adapter's account it would mint a guest one, whose answer reads as
   * "session expired". The JSON hosts are the fallback. Neither is skipped
   * for cooling down: a person is waiting on this one question, and a route
   * that refused an hour ago is worth a request.
   */
  private identify(
    lease?: HeldLease,
    page?: PageIdentity,
  ): Promise<RedditIdentity> {
    const transport = this.identityTransport(lease);
    const g = this.gqlRoute;
    return identifySession({
      app:
        g &&
        (async () => {
          const me = await g.reads.account(
            g.ctx(transport, {
              routeOp: "user",
              remember: (posts) => posts,
              postMeta: () => undefined,
            }),
          );
          return {
            username: me.username,
            accountId: me.accountId,
            restriction: me.restriction,
          };
        }),
      json: async () => {
        const me = parseUserMe(
          await transport.request<any>(withParams("/user/me/about", {}), {
            routes: DEFAULT_ROUTES.user.filter(isJsonHost),
          }),
        );
        return me.isLoggedIn ? me : null;
      },
      page,
      hasSession: async () => !!(await this.webCookie("reddit_session")),
      sessionAccount: async () =>
        sessionAccountId(await this.webCookie("reddit_session")),
    });
  }

  /**
   * The transport {@link identify} asks through.
   *  - Inside an account switch's hold (AccountManager) only the switch's
   *    own requests go out, and `run` covers only what it issues before
   *    its first await. The JSON hosts after a refused one, and the app
   *    API's token and request (which wait on cookies first), go out
   *    later: each re-enters the hold the switch was in when it called
   *    restore or completeLogin.
   *  - Its JSON hosts' health is kept under an account of its own, not the
   *    guest's the adapter still is.
   */
  private identityTransport(lease?: HeldLease): RedditTransport {
    const base = lease
      ? leaseBound(this.baseTransport, lease)
      : this.baseTransport;
    return routedTransport(base, () => RESTORING_ACCOUNT, this.routing);
  }

  /**
   * Sign in from a stored identity without the network (restore couldn't
   * reach Reddit — an offline cold start). The session cookie lives in the
   * native cookie jar; the first request that needs a modhash asks for a
   * new one ({@link signedInAuth}). A dead session surfaces as an auth error
   * on the first real request.
   */
  restoreOffline(secret: SecretBundle, account: AccountRef): AccountRef {
    if (secret.source !== "reddit" || account.isGuest) return this.account;
    this.auth = {};
    this.account = account;
    this.gqlRoute?.reset();
    this.forgetModhashLookup(secret.modhash);
    return this.account;
  }
  async logout(): Promise<void> {
    this.auth = {};
    this.account = guestAccount();
    this.gqlRoute?.reset();
    this.forgetModhashLookup();
  }
  async getCommunity(id: JanusId): Promise<Community> {
    const name = parseId(id).nativeId;
    return this.read({
      op: "community",
      json: async (c) => {
        const res = await this.getJson(`/r/${name}/about`, {}, c);
        if (!res || res.kind !== "t5")
          throw new NotFoundError("Community not found.");
        return mapRedditCommunity(res);
      },
      gql: this.viaGql("community", (r, ctx) => r.community(ctx, name)),
    });
  }

  /**
   * Batch icon lookup via `/api/info?sr_name=a,b,c` (≤100 names per call) —
   * one request for a whole profile page, where /r/{name}/about would be one
   * per subreddit. Unknown/banned names are simply absent from the listing,
   * so they stay absent here (not authoritative). The app API asks one name
   * a request and {@link GQL_ICONS_PER_CALL} a call: the ids it didn't get
   * to go to `opts.notAsked`, absent from the result too, for the caller to
   * ask again (app/communityIcons.ts).
   */
  async getCommunityIcons(
    ids: JanusId[],
    opts?: { signal?: AbortSignal; notAsked?: (ids: JanusId[]) => void },
  ): Promise<Record<string, string | null>> {
    const byName = new Map<string, JanusId[]>();
    for (const id of ids) {
      const name = parseId(id).nativeId.toLowerCase();
      if (!name) continue;
      byName.set(name, [...(byName.get(name) ?? []), id]);
    }
    const names = [...byName.keys()];
    if (!names.length) return {};
    return this.read({
      op: "info",
      signal: opts?.signal,
      json: async (c) => {
        const out: Record<string, string | null> = {};
        for (let i = 0; i < names.length; i += 100) {
          const chunk = names.slice(i, i + 100);
          const res = await this.getJson(
            "/api/info",
            { sr_name: chunk.join(",") },
            c,
          );
          for (const child of res?.data?.children ?? []) {
            if (child?.kind !== "t5") continue;
            const community = mapRedditCommunity(child);
            for (const id of byName.get(community.name.toLowerCase()) ?? []) {
              out[id] = community.icon ?? null;
            }
          }
        }
        return out;
      },
      // One name at a time, so it's known which were asked: a budget
      // running low or a failure stops the call, and the names after it
      // were never asked, not missing.
      gql: this.viaGql("info", async (r, ctx) => {
        const out: Record<string, string | null> = {};
        let asked = 0;
        for (const name of names.slice(0, GQL_ICONS_PER_CALL)) {
          let icons: Record<string, string | null>;
          try {
            icons = await r.communityIcons(ctx, [name]);
          } catch (e) {
            // Nothing answered: the runner may ask another route. Else the
            // ones answered are still worth showing.
            const aborted =
              ctx.signal?.aborted || (e as Error | null)?.name === "AbortError";
            if (!asked || aborted) throw e;
            break;
          }
          asked++;
          for (const [n, icon] of Object.entries(icons))
            for (const id of byName.get(n) ?? []) out[id] = icon;
        }
        const later = names.slice(asked).flatMap((n) => byName.get(n) ?? []);
        if (later.length) opts?.notAsked?.(later);
        return out;
      }),
    });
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
    const w = { endpoint: "multi", idempotent: true } as const;
    await this.write({
      ...w,
      classic: (c) =>
        this.apiPost(`multi/${path}`, w, c, {
          model: JSON.stringify({ display_name: name.trim() }),
        }),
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
    await this.multiWrite("DELETE", parseId(id).nativeId);
  }

  async addToMultireddit(id: JanusId, communityId: JanusId): Promise<void> {
    const sr = parseId(communityId).nativeId;
    const path = parseId(id).nativeId;
    const g = this.gqlRoute;
    await this.multiWrite(
      "PUT",
      `${path}/r/${sr}`,
      { model: JSON.stringify({ name: sr }) },
      {
        gql:
          g &&
          ((c) =>
            g.writes.addToMulti(
              this.gqlCtx("write:multi", c.signal),
              path,
              sr,
            )),
      },
    );
  }

  async removeFromMultireddit(
    id: JanusId,
    communityId: JanusId,
  ): Promise<void> {
    const sr = parseId(communityId).nativeId;
    const path = parseId(id).nativeId;
    await this.multiWrite("DELETE", `${path}/r/${sr}`, undefined, {
      // Reddit's app can't remove one (Hydra's Multireddit.ts); reddit.com's
      // custom feed editor can, by the multireddit's path and t5 ids.
      web: async () =>
        this.webGql("CustomFeedRemoveSubreddits", {
          label: `/${path}/`,
          subredditIds: [await this.subredditId(sr)],
        }),
    });
  }

  /**
   * A PUT or DELETE on /api/multi/<path>. Not a POST, so www only: the
   * oauth route takes classic POSTs.
   */
  private multiWrite(
    method: "PUT" | "DELETE",
    path: string,
    body?: RequestOptions["body"],
    more: Pick<WritePlan<unknown>, "gql" | "web"> = {},
  ): Promise<unknown> {
    return this.write({
      ...more,
      endpoint: "multi",
      idempotent: true,
      classic: async () => {
        const out = await this.transport.request(`${BASE}/api/multi/${path}`, {
          method,
          requireAuth: true,
          auth: await this.signedInAuth(),
          body,
          parse: body ? "json" : "text",
          idempotent: true,
        });
        // A removal answers with nothing. A web page is a wall in its place.
        if (typeof out === "string" && /^\s*</.test(out))
          throw new ParseError(
            "Reddit sent a web page where data was expected.",
          );
        return out;
      },
    });
  }

  async optInToCommunity(
    id: JanusId,
    kind: "quarantine" | "gated",
  ): Promise<void> {
    const sr = parseId(id).nativeId;
    const g = this.gqlRoute;
    await this.write({
      endpoint: kind,
      idempotent: true,
      // Not under /api/, so www only.
      classic: async () =>
        this.transport.request(`${BASE}/${kind}`, {
          method: "POST",
          requireAuth: true,
          auth: await this.signedInAuth(),
          body: { sr_name: sr, accept: "yes" },
          parse: "text",
          idempotent: true,
        }),
      gql:
        g &&
        ((c) =>
          g.writes.optIn(this.gqlCtx(`write:${kind}`, c.signal), sr, kind)),
    });
    // Whichever route opted in, the app API's cached status still says the
    // community is closed: the feed's next read must ask again.
    if (g) dropSubredditInfo(this.gqlCtx("community"), sr);
  }

  async getCommunityRules(id: JanusId): Promise<CommunityRule[]> {
    const name = parseId(id).nativeId;
    return this.read({
      op: "community",
      json: async (c) => {
        const res = await this.getJson(`/r/${name}/about/rules`, {}, c);
        const rules: any[] = Array.isArray(res?.rules) ? res.rules : [];
        return rules.map((r) => ({
          name: String(r?.short_name ?? r?.violation_reason ?? "Rule"),
          description: richText(r?.description, r?.description_html),
        }));
      },
      gql: this.viaGql("community", (r, ctx) => r.rules(ctx, name)),
    });
  }

  async getPostFlairs(id: JanusId): Promise<PostFlairChoice[]> {
    const name = parseId(id).nativeId;
    return this.read({
      op: "community",
      json: (c) => this.flairsFromJson(name, c),
      gql: this.viaGql("community", (r, ctx) => r.postFlairs(ctx, name)),
    }).catch((e) => {
      // JSON answers 403 where flair is off or yours to pick isn't, which
      // looks just like a host turning Janus away. The app API tells the two
      // apart (it answers none), so with it a 403 left over here means nobody
      // would say. "None" would then hide a flair the community may insist on.
      if (e instanceof ForbiddenError && !this.gqlRoute) return [];
      throw e;
    });
  }

  /**
   * Only the app API has this (it's what Reddit's own composer asks); the
   * classic API says it one rejected post at a time.
   */
  async getPostRequirements(id: JanusId): Promise<PostRequirements | null> {
    const name = parseId(id).nativeId;
    const gql = this.viaGql("community", (r, ctx) =>
      r.postRequirements(ctx, name),
    );
    return gql ? this.read({ op: "community", gql }) : null;
  }

  private async flairsFromJson(
    name: string,
    c: RouteCall,
  ): Promise<PostFlairChoice[]> {
    const res = await this.getJson(`/r/${name}/api/link_flair_v2`, {}, c, {
      requireAuth: true,
      // A 403 here is about this community's flair, not about the host.
      forgiveBlocks: true,
    });
    const list: any[] = Array.isArray(res) ? res : [];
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
    // Signed out every route refuses before sending. Say so in the words
    // callers have always had, not the app API's own (it would be the one
    // a guest's order asks first).
    if (!this.signedIn) throw preflight(new NotAuthenticatedError());
    // Reddit caps each page at 100 and returns an `after` cursor; a single
    // request silently truncates users with more subs (the "some show, some
    // don't" bug). Page through until exhausted (bounded so a misbehaving
    // cursor can't loop forever).
    const all = await this.read({
      op: "subreddits",
      json: async (c) => {
        const out: Community[] = [];
        let after: string | undefined;
        for (let i = 0; i < 20; i++) {
          const res = await this.getJson(
            "/subreddits/mine/subscriber",
            { limit: 100, after },
            c,
            { requireAuth: true },
          );
          const children: any[] = res?.data?.children ?? [];
          for (const child of children) {
            if (child.kind === "t5") out.push(mapRedditCommunity(child));
          }
          after = res?.data?.after ?? undefined;
          if (!after || children.length === 0) break;
        }
        return out;
      },
      // Thinner rows (no subscriber counts) but the same communities.
      gql: this.viaGql("subreddits", (r, ctx) => r.subscriptions(ctx)),
    });
    return all.sort((a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
  }

  async setSubscription(id: JanusId, subscribed: boolean): Promise<Community> {
    const name = parseId(id).nativeId;
    const w = { endpoint: "subscribe", idempotent: true } as const;
    const g = this.gqlRoute;
    // The app API says what the subscription now is; the other routes don't.
    const state = await this.write<{ subscribed: boolean } | undefined>({
      ...w,
      classic: async (c) => {
        await this.apiPost("subscribe", w, c, {
          action: subscribed ? "sub" : "unsub",
          sr_name: name,
        });
        return undefined;
      },
      gql:
        g &&
        ((c) =>
          g.writes.subscribe(
            this.gqlCtx("write:subscribe", c.signal),
            name,
            subscribed,
          )),
      web: async () =>
        this.webGql("UpdateSubredditSubscriptions", {
          input: {
            inputs: [
              {
                // The web app subscribes by t5_ id, not name.
                subredditId: await this.subredditId(name),
                subscribeState: subscribed ? "SUBSCRIBED" : "NONE",
              },
            ],
          },
        }).then(() => undefined),
    });
    // The session's cached community still has the old subscription.
    if (g) dropSubredditInfo(this.gqlCtx("community"), name);
    // The change is made whatever becomes of this read (a private community
    // just left, a followed profile): a failed one is never "couldn't join".
    const community = await this.getCommunity(id).catch(
      (): Community => ({
        id,
        dedupKey: rkey(name),
        source: "reddit",
        instance: REDDIT_INSTANCE,
        name,
        handle: `r/${name}`,
        subscriberCount: 0,
        subscription: subscribed ? "subscribed" : "none",
        isNSFW: false,
        isModerator: false,
        postingRestrictedToMods: false,
        permalinkRoute: communityRoute(name),
        ext: { source: "reddit" },
      }),
    );
    // Reddit's own lists lag behind a change made through the app API, so
    // the community read back may not show it yet: the write's answer wins.
    if (!state) return community;
    return {
      ...community,
      subscription: state.subscribed ? "subscribed" : "none",
    };
  }

  /** A community's t5_ id. */
  private subredditId(name: string): Promise<string> {
    return this.read({
      op: "community",
      json: async (c) => {
        const about = await this.getJson(`/r/${name}/about`, {}, c);
        const subredditId: string | undefined = about?.data?.name;
        if (!subredditId?.startsWith("t5_"))
          throw new NotFoundError("Couldn't find that community's id.");
        return subredditId;
      },
      gql: this.viaGql("community", (r, ctx) => r.subredditId(ctx, name)),
    });
  }

  async searchCommunities(
    q: string,
    page: PageRequest,
  ): Promise<Page<Community>> {
    return this.read({
      op: "subreddits",
      cursor: typeof page.cursor === "string" ? page.cursor : undefined,
      signal: page.signal,
      json: async (c) => {
        const res = await this.getJson(
          "/subreddits/search",
          {
            q,
            limit: page.limit ?? 25,
            after: jsonAfter(c.cursor),
            include_over_18: "on",
          },
          c,
        );
        const children: any[] = res?.data?.children ?? [];
        return {
          items: children
            .filter((child) => child.kind === "t5")
            .map(mapRedditCommunity),
          nextCursor: res?.data?.after ?? undefined,
        };
      },
      gql: this.viaGql("subreddits", (r, ctx, c) =>
        r.searchCommunities(ctx, q, { cursor: c.cursor, limit: page.limit }),
      ),
      // Search offsets: only the route that made one can continue it.
      accepts: { gql: (c) => c.tag === "g" },
    });
  }
  async getTrendingCommunities(): Promise<Community[]> {
    return this.read({
      op: "subreddits",
      json: async (c) => {
        const res = await this.getJson("/subreddits/popular", { limit: 25 }, c);
        const children: any[] = res?.data?.children ?? [];
        return children
          .filter((child) => child.kind === "t5")
          .map(mapRedditCommunity);
      },
      gql: this.viaGql("subreddits", (r, ctx) => r.trending(ctx)),
    });
  }

  /** The signed-in user's custom multireddits (curated subreddit collections). */
  async getMultireddits(): Promise<Multireddit[]> {
    if (!this.signedIn) return [];
    return this.read({
      op: "multi",
      json: async (c) => {
        const res = await this.getJson("/api/multi/mine", {}, c, {
          requireAuth: true,
        });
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
      },
      gql: this.viaGql("multi", (r, ctx) => r.multireddits(ctx)),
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
    const body = input.markdown?.trim() ? input.markdown : undefined;
    const isGallery = kind === "image" && (input.gallery?.length ?? 0) > 1;
    if (isGallery && input.gallery!.some((i) => !i.mediaId))
      throw new NotFoundError(
        "Reddit rejected the post: one of the images has to be added again before Reddit takes them together.",
      );
    let before: Set<string> | null = null;
    const w = { endpoint: "submit", idempotent: false } as const;
    const g = this.gqlRoute;
    let viaGql = false;
    // The new post's fullname, when Reddit says it. Read back only after the
    // write is done: a failed read mustn't send the post down another route.
    const fullname = await this.write<string | undefined>({
      ...w,
      // The app API is how Reddit's own app sends a body with a link or a
      // picture; whether classic /api/submit keeps one is unknown. It also
      // names a new image post at once, where classic has to be polled.
      prefer: kind === "image" || (kind === "link" && body) ? "gql" : undefined,
      // Only the app API makes a gallery.
      classic: isGallery
        ? undefined
        : async (c) => {
            // Image submits resolve by polling "my newest submissions": note
            // what's already there, so an earlier same-title post can't be
            // mistaken for it.
            if (kind === "image") before = await this.recentSubmissionNames();
            const res = await this.apiPost("submit", w, c, {
              api_type: "json",
              sr,
              kind,
              title: input.title,
              text: kind === "self" ? (input.markdown ?? "") : body,
              url: kind === "self" ? undefined : (input.url ?? input.imageRef),
              nsfw: input.nsfw ? "true" : "false",
              spoiler: input.spoiler ? "true" : undefined,
              flair_id: input.flairId || undefined,
              resubmit: "true",
            });
            const errs = res?.json?.errors;
            if (Array.isArray(errs) && errs.length) {
              throw new NotFoundError(
                `Reddit rejected the post: ${errs[0]?.[1] ?? "unknown error"}`,
              );
            }
            return res?.json?.data?.name;
          },
      gql:
        g &&
        (async (c) => {
          const { postFullname, captionsDropped } = await g.writes.submitPost(
            this.gqlCtx("write:submit", c.signal),
            input,
          );
          viaGql = true;
          if (captionsDropped) input.onOmitted?.("captions");
          return postFullname;
        }),
      // A text post can go through reddit.com's own composer (CreatePost);
      // link and image posts have no verified web shape yet.
      web:
        kind === "self"
          ? async () => {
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
                throw new ParseError("Reddit didn't return the new post.");
              return postId;
            }
          : undefined,
    }).catch((e) => {
      // Nothing was posted, and Reddit gives no reason. "Try again" would
      // send the same gallery down the only route there is.
      if (isGallery && isRefused(e) && e instanceof ParseError)
        throw new NotFoundError(
          "Reddit rejected the post: Reddit turned this gallery down without a reason. Try fewer images, or one.",
        );
      throw e;
    });
    // No error and no post: it may well be up, and the user is told so.
    if (!fullname && kind !== "image")
      throw new ParseError("Reddit didn't return the new post.");
    const post = fullname
      ? await this.readBackPost(rid("post", fullname))
      : await this.awaitImageSubmission(sr, input.title, before, !!body);
    // A post that came back without the flair it was sent with says the
    // app API reads that input another way now.
    if (viaGql && input.flairId && !post.flair)
      this.reportGql(
        {
          kind: "op",
          op: "CreateSubredditPost",
          outcome: "partial_data",
          code: "flair",
        },
        "write:submit",
      );
    if (body && kind !== "self" && !(post.body.markdown ?? "").trim())
      input.onOmitted?.("body");
    return post;
  }

  /**
   * The post just made. It's up whatever happens to this read, so a failed
   * one is never "couldn't post": the user would post it again.
   */
  private async readBackPost(id: JanusId): Promise<Post> {
    try {
      return await this.getPost(id);
    } catch {
      throw new SubmissionPendingError(
        "Posted — Reddit hasn't shown the new post yet.",
      );
    }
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
        { requireAuth: true, auth: await this.signedInAuth() },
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
    /** It was sent with text that this route may not have kept. */
    withBody: boolean,
  ): Promise<Post> {
    const me = this.account.username;
    const since = Date.now() / 1000 - 120;
    for (let attempt = 0; attempt < IMAGE_POLL_ATTEMPTS; attempt++) {
      await this.sleep(IMAGE_POLL_INTERVAL_MS);
      if (!me || this.account.isGuest) break;
      try {
        const listing = await this.transport.request<any>(
          withParams(`/user/${me}/submitted`, { limit: 5, sort: "new" }),
          { requireAuth: true, auth: await this.signedInAuth() },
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
      withBody
        ? "Posted — Reddit is still processing your image. Check that your text is under it."
        : "Posted — Reddit is still processing your image.",
    );
  }

  async submitComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment> {
    // Only a clear refusal reaches the web form: a comment that timed out,
    // or that Reddit answered with a page we can't read, may have landed.
    const w = { endpoint: "comment", idempotent: false } as const;
    const g = this.gqlRoute;
    return this.write({
      ...w,
      classic: async (c) => {
        const res = await this.apiPost("comment", w, c, {
          api_type: "json",
          thing_id: parseId(input.parentId).nativeId,
          text: input.markdown,
        });
        const errs = res?.json?.errors;
        if (Array.isArray(errs) && errs.length) {
          throw new NotFoundError(
            `Reddit rejected the comment: ${errs[0]?.[1] ?? "unknown error"}`,
          );
        }
        const thing = res?.json?.data?.things?.[0];
        // No error and no comment: it may well be up (outbox.ts).
        if (!thing || thing.kind !== "t1")
          throw new ParseError("Reddit didn't return the new comment.");
        return mapPostedComment(thing.data, {
          postId: input.postId,
          parentId: parseId(input.parentId).nativeId.startsWith("t1_")
            ? input.parentId
            : undefined,
          markdown: input.markdown,
          author: this.account.username,
          now: Date.now(),
        });
      },
      gql:
        g &&
        ((c) =>
          g.writes.createComment(
            this.gqlCtx("write:comment", c.signal),
            input,
          )),
      web: () => this.webComment(input),
    });
  }
  async editContent(id: JanusId, markdown: string): Promise<Post | Comment> {
    const fullname = parseId(id).nativeId;
    const w = { endpoint: "editusertext", idempotent: true } as const;
    const g = this.gqlRoute;
    const out = await this.write<{ res?: any; viaGql?: true }>({
      ...w,
      classic: async (c) => ({
        res: await this.apiPost("editusertext", w, c, {
          api_type: "json",
          thing_id: fullname,
          text: markdown,
        }),
      }),
      gql:
        g &&
        (async (c) => {
          await g.writes.edit(
            this.gqlCtx("write:editusertext", c.signal),
            fullname,
            markdown,
          );
          return { viaGql: true };
        }),
    });
    if (out.viaGql) return this.readBackEdit(id);
    const res = out.res;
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

  redrawBody(markdown: string, known: readonly RichText[]): string {
    return redrawBody(markdown, known);
  }

  /**
   * The app API's edit answers only `ok`, so the edited post or comment is
   * read back. The edit already landed: a read that fails says so, never
   * "not saved", or the user would edit again.
   */
  private async readBackEdit(id: JanusId): Promise<Post | Comment> {
    try {
      return parseId(id).nativeId.startsWith("t1_")
        ? await this.commentById(id)
        : await this.getPost(id);
    } catch {
      throw new SubmissionPendingError(
        "Saved. Reddit is slow to show the edit.",
      );
    }
  }

  /** One comment by id, outside its thread: /api/info, or the app API. */
  private commentById(id: JanusId): Promise<Comment> {
    const fullname = parseId(id).nativeId;
    const missing = () => new NotFoundError("Couldn't find that comment.");
    return this.read({
      op: "info",
      json: async (c) => {
        const res = await this.getJson("/api/info", { id: fullname }, c);
        const thing = (res?.data?.children ?? []).find(
          (x: any) => x?.kind === "t1",
        );
        if (!thing) throw missing();
        const postId = rid("post", thing.data?.link_id ?? "t3_unknown");
        const [comment] = flattenRedditComments([thing], postId).comments;
        if (!comment) throw missing();
        return comment;
      },
      gql: this.viaGql("info", async (r, ctx) => {
        const [comment] = await r.commentsByIds(ctx, [fullname]);
        if (!comment) throw missing();
        // As on the JSON route, a comment carries no out-of-thread context.
        const { context: _context, ...rest } = comment;
        return rest;
      }),
    });
  }

  /**
   * W33: Reddit titles are immutable, so `title`/`url` are ignored. The self
   * text goes through /api/editusertext; NSFW and spoiler have their own
   * toggles (/api/marknsfw|unmarknsfw, /api/spoiler|unspoiler). Resolves the
   * post as Reddit now has it.
   */
  async editPost(input: EditPostInput): Promise<Post> {
    const fullname = parseId(input.id).nativeId;
    const toggles = input.nsfw !== undefined || input.spoiler !== undefined;
    let edited: Post | undefined;
    // The body was saved but not read back yet: the toggles still go out.
    let pending: SubmissionPendingError | undefined;
    if (input.markdown !== undefined) {
      try {
        const r = await this.editContent(input.id, input.markdown);
        // www answers with its "api-html" render, which maps to a post with
        // no id or title (see mapPostedComment): read that one back.
        if ("title" in r && r.id === input.id) edited = r;
      } catch (e) {
        if (!(e instanceof SubmissionPendingError) || !toggles) throw e;
        pending = e;
      }
    }
    if (input.nsfw !== undefined) await this.setNsfw(fullname, input.nsfw);
    if (input.spoiler !== undefined) {
      const spoiler = input.spoiler;
      const w = {
        endpoint: spoiler ? "spoiler" : "unspoiler",
        idempotent: true,
      } as const;
      await this.write({
        ...w,
        classic: (c) => this.apiPost(w.endpoint, w, c, { id: fullname }),
        // Reddit's app has no spoiler op; reddit.com's post menu does.
        web: () =>
          this.webGql("UpdatePostSpoilerState", {
            input: {
              postId: fullname,
              spoilerState: spoiler ? "SPOILER" : "NONE",
            },
          }),
      });
    }
    if (edited && !toggles) return edited;
    try {
      return await this.getPost(input.id);
    } catch (e) {
      throw pending ?? e;
    }
  }

  /** Mark a post NSFW or not: its author's toggle and its moderators'. */
  private async setNsfw(fullname: string, nsfw: boolean): Promise<void> {
    const w = {
      endpoint: nsfw ? "marknsfw" : "unmarknsfw",
      idempotent: true,
    } as const;
    const g = this.gqlRoute;
    await this.write({
      ...w,
      classic: (c) => this.apiPost(w.endpoint, w, c, { id: fullname }),
      gql:
        g &&
        ((c) =>
          g.writes.setNsfw(
            this.gqlCtx(`write:${w.endpoint}`, c.signal),
            fullname,
            nsfw,
          )),
    });
  }

  async deleteContent(id: JanusId): Promise<void> {
    const native = parseId(id).nativeId;
    const w = { endpoint: "del", idempotent: true } as const;
    const g = this.gqlRoute;
    await this.write<unknown>({
      ...w,
      classic: (c) => this.apiPost("del", w, c, { id: native }),
      gql:
        g &&
        ((c) => g.writes.delete(this.gqlCtx("write:del", c.signal), native)),
      web: () =>
        native.startsWith("t1_")
          ? this.webGql("DeleteComment", { input: { commentId: native } })
          : this.webGql("DeletePost", { input: { postId: native } }),
    });
  }
  /**
   * Reddit's two-step media upload: lease an S3 slot via `/api/media/asset.json`
   * (returns a presigned POST policy), then multipart-POST the file to S3. The
   * public i.redd.it-style URL is `<action>/<key>`, which submitPost(kind:image)
   * then posts. Needs an authenticated (modhash) session.
   */
  async uploadImage(file: JanusFile): Promise<UploadedImage> {
    if (!this.signedIn) throw new NotAuthenticatedError();
    // A lease nobody uploads to is harmless, so it may be asked twice.
    const w = { endpoint: "media/asset", idempotent: true } as const;
    const g = this.gqlRoute;
    return this.write<UploadedImage>({
      ...w,
      // The app API's lease is the one a gallery is known to take the id of,
      // and the picture may yet get company.
      prefer: "gql",
      classic: async (c) =>
        this.uploadToLease(
          await this.apiPost("media/asset.json", w, c, {
            filepath: file.name,
            mimetype: file.mimeType,
          }),
          file,
        ),
      gql:
        g &&
        (async (c) => {
          const lease = await g.writes.uploadLease(
            this.gqlCtx("write:media/asset", c.signal),
            file,
          );
          const { url } = await this.uploadToS3(
            lease.uploadUrl,
            lease.fields,
            file,
            lease.assetUrl,
          );
          return { url, mediaId: lease.mediaId };
        }),
      // Reported 403 for cookie sessions (Oct 2026): lease the upload the way
      // reddit.com's composer does.
      web: () => this.webUploadImage(file),
    });
  }

  /**
   * The file, multipart-POSTed to an app API lease's S3 slot: every field
   * the lease gave, in order, then the file (S3 ignores fields after it).
   * S3's reply names where the image now is (<Location>), which is what a
   * post takes; when it can't be read, the lease's own guess stands. A
   * refusal comes with S3's reason (an expired policy, a file too large).
   */
  private async uploadToS3(
    uploadUrl: string,
    fields: { name: string; value: string }[],
    file: JanusFile,
    assetUrl: string,
  ): Promise<{ url: string }> {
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
    const text = res.text ? await res.text().catch(() => "") : "";
    if (!res.ok) {
      const reason = xmlText(text, "Message");
      throw new NetworkError(
        `Image upload failed (HTTP ${res.status})${reason ? `: ${reason}` : "."}`,
      );
    }
    const location = xmlText(text, "Location");
    // As sent (Hydra posts it so in production), key escapes and all.
    return { url: location ?? assetUrl };
  }

  /** The file, multipart-POSTed to the S3 slot a classic lease granted. */
  private async uploadToLease(
    lease: any,
    file: JanusFile,
  ): Promise<UploadedImage> {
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
    const assetId = lease?.asset?.asset_id;
    return {
      url: `${uploadUrl}/${key}`,
      ...(typeof assetId === "string" && assetId && { mediaId: assetId }),
    };
  }
  async moderate(target: JanusId, action: ModAction): Promise<void> {
    const id = parseId(target).nativeId; // fullname (t3_/t1_)
    const post = (
      endpoint: WriteEndpoint,
      body: Record<string, string | boolean>,
    ) => {
      const w = { endpoint, idempotent: true };
      return this.write({
        ...w,
        classic: (c) => this.apiPost(endpoint, w, c, { ...body, id }),
      });
    };
    switch (action.kind) {
      case "remove":
        await post("remove", { spam: false });
        return;
      case "approve":
        await post("approve", {});
        return;
      case "lock":
        await post(action.locked ? "lock" : "unlock", {});
        return;
      case "pin":
        await post("set_subreddit_sticky", { state: action.pinned });
        return;
      case "distinguish":
        await post("distinguish", {
          how: action.distinguished ? "yes" : "no",
        });
        return;
      case "markNsfw":
        await this.setNsfw(id, action.nsfw);
        return;
    }
  }

  async getUser(id: JanusId): Promise<User> {
    const name = parseId(id).nativeId;
    return this.read({
      op: "user",
      json: async (c) => {
        const res = await this.getJson(`/user/${name}/about`, {}, c);
        if (!res || res.kind !== "t2")
          throw new NotFoundError("User not found.");
        return mapRedditUser(res);
      },
      gql: this.viaGql("user", (r, ctx) => r.user(ctx, name)),
    });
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
    return this.read<Page<Post | Comment>>({
      op: "user",
      cursor: typeof page.cursor === "string" ? page.cursor : undefined,
      signal: page.signal,
      json: (c) => this.userContentFromJson(name, section, page.limit, c),
      gql: this.viaGql("user", (r, ctx, c) =>
        r.userContent(ctx, name, kind, { cursor: c.cursor, limit: page.limit }),
      ),
      // The profile's own web page: posts and comments, in order.
      page: (c) =>
        c.cursor?.tag === "w"
          ? this.profileFromWeb(c.cursor.value, c.signal, true)
          : this.profileFromWeb(`/user/${name}/${section}/`, c.signal),
      accepts: {
        // Posts and comments page by fullname on JSON and the app API
        // alike; the overview and saved lists merge two app API streams
        // into cursors of their own.
        gql:
          kind === "overview"
            ? (c) => c.tag === "gqo"
            : kind === "saved"
              ? (c) => c.tag === "gqs"
              : (c) => c.route === "neutral" || c.tag === "g",
        page: (c) => c.tag === "w" || restartable(c),
      },
    });
  }

  private async userContentFromJson(
    name: string,
    section: string,
    limit: number | undefined,
    c: RouteCall,
  ): Promise<Page<Post | Comment>> {
    const res = await this.getJson(
      `/user/${name}/${section}`,
      { limit: limit ?? 25, after: jsonAfter(c.cursor), sr_detail: "true" },
      c,
    );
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
    return this.getOwnPosts("upvoted", page);
  }

  /** `/user/<me>/upvoted`, `/downvoted` and `/hidden`, all three private. */
  async getOwnPosts(list: OwnPostList, page: PageRequest): Promise<Page<Post>> {
    const me = this.account.username;
    if (!me || this.account.isGuest)
      throw new NotAuthenticatedError(
        `Sign in to Reddit to see your ${list} posts.`,
      );
    return this.read({
      op: "user",
      cursor: typeof page.cursor === "string" ? page.cursor : undefined,
      signal: page.signal,
      json: async (c) => {
        const res = await this.getJson(
          `/user/${me}/${list}`,
          {
            limit: page.limit ?? 25,
            after: jsonAfter(c.cursor),
            sr_detail: "true",
          },
          c,
        );
        const children: any[] = res?.data?.children ?? [];
        return {
          items: children
            .filter((child) => child?.kind === "t3")
            .map((child) => mapPost(child)),
          nextCursor: res?.data?.after ?? undefined,
        };
      },
      gql: this.viaGql("user", (r, ctx, c) =>
        r.ownPosts(ctx, list, { cursor: c.cursor, limit: page.limit }),
      ),
      // The app API's cursor here may decode to a fullname, but whether
      // JSON could continue it is unverified: it keeps its own.
      accepts: { gql: (c) => c.tag === "g" },
    });
  }

  async blockUser(id: JanusId, blocked: boolean): Promise<void> {
    const name = parseId(id).nativeId;
    const w = {
      endpoint: blocked ? "block_user" : "unfriend",
      idempotent: true,
    } as const;
    const g = this.gqlRoute;
    await this.write({
      ...w,
      classic: async (c) =>
        this.apiPost(
          w.endpoint,
          w,
          c,
          blocked
            ? { name }
            : {
                name,
                type: "enemy",
                // Unfriend serves every kind of list. For this one Reddit
                // wants to be told whose it is, by the account's t2 id.
                container: sessionAccountId(
                  await this.webCookie("reddit_session"),
                ),
              },
        ),
      gql:
        g &&
        ((c) =>
          g.writes.block(
            this.gqlCtx(`write:${w.endpoint}`, c.signal),
            name,
            blocked,
          )),
    });
    // The app API's cached profile still says what it was.
    if (g) dropUserProfile(this.gqlCtx("user"), name);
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
    // Only spend a request when something is actually missing, and only on
    // comments the archives could know.
    const gaps = comments.filter(
      (c) =>
        removalReasonOf(c) !== null &&
        COMMENT_FULLNAME.test(parseId(c.id).nativeId),
    );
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
    const { inbox, messages } = await this.getUnreadCounts();
    return inbox + messages;
  }

  /** Throws when Reddit won't say: not knowing isn't zero unread. */
  async getUnreadCounts(): Promise<UnreadCounts> {
    if (!this.signedIn) return { inbox: 0, messages: 0 };
    return this.unreadCounts();
  }

  private unreadCounts(): Promise<UnreadCounts> {
    return this.read({
      op: "inbox",
      json: async (c) => {
        const res = await this.getJson("/message/unread", { limit: 100 }, c);
        const children: any[] = res?.data?.children ?? [];
        // t4 = private message; t1 = comment reply / username mention.
        const messages = children.filter(
          (child) => child?.kind === "t4" && !child?.data?.was_comment,
        ).length;
        return { inbox: children.length - messages, messages };
      },
      // Neither knows private messages: replies and mentions only.
      page: async (c) => ({
        inbox: (await this.notificationsPage(undefined, c.signal)).unread,
        messages: 0,
      }),
      gql: this.viaGql("inbox", (r, ctx) => r.unreadCounts(ctx)),
    });
  }

  async getInbox(
    filter: InboxView,
    page: PageRequest,
  ): Promise<Page<Notification>> {
    const section =
      filter === "replies"
        ? "comments"
        : filter === "all" || filter === "activity"
          ? "inbox"
          : filter;
    // JSON lists private messages among the rest.
    const activityOnly = filter === "activity" || filter === "unread";
    const unread = filter === "unread";
    const notifications =
      filter === "messages" ? undefined : activityOnly ? "all" : filter;
    return this.read({
      op: "inbox",
      cursor: typeof page.cursor === "string" ? page.cursor : undefined,
      signal: page.signal,
      json: async (c) => {
        const res = await this.getJson(
          `/message/${section}`,
          { limit: page.limit ?? 25, after: jsonAfter(c.cursor) },
          c,
          { requireAuth: true },
        );
        const children: any[] = res?.data?.children ?? [];
        return {
          items: children
            .map((child) => mapRedditNotification(child))
            .filter((n) => !activityOnly || n.kind !== "privateMessage"),
          nextCursor: res?.data?.after ?? undefined,
        };
      },
      // Private messages are JSON's alone. The notifications page and the
      // app API list replies and mentions under notification ids, so each
      // continues only its own cursor.
      page:
        notifications &&
        (async (c) => {
          const out = await this.inboxFromPage(notifications, c);
          return unread ? unreadOf(out) : out;
        }),
      gql: notifications
        ? this.viaGql("inbox", async (r, ctx, c) => {
            const out = await r.inbox(ctx, notifications, {
              cursor: c.cursor,
              limit: page.limit,
            });
            return unread ? unreadOf(out) : out;
          })
        : undefined,
      accepts: { page: (c) => c.tag === "w", gql: (c) => c.tag === "g" },
    });
  }

  /**
   * One page of reddit.com's notifications partial. Signed out it is the
   * login page: nothing is asked.
   */
  private async notificationsPage(
    next: string | undefined,
    signal?: AbortSignal,
    filter: InboxPageFilter = "all",
  ): Promise<ReturnType<typeof parseNotificationsPartial>> {
    if (!this.signedIn) throw preflight(new NotAuthenticatedError());
    const html = await this.webPage(notificationsPartialUrl(next), signal);
    if (!/<notification-item[\s>]/.test(html)) noteEmptyPage("inbox", html);
    return parseNotificationsPartial(html, filter);
  }

  /**
   * The inbox off reddit.com's notifications page: replies and mentions,
   * paged by `w:` + the next page's path. Reddit's own suggestions fill
   * most rows, so a page can hold none of ours: up to 3 more are read
   * past before the list ends.
   */
  private async inboxFromPage(
    filter: "all" | "replies" | "mentions",
    c: RouteCall,
  ): Promise<Page<Notification>> {
    const wanted = (n: Notification) =>
      filter === "all" ||
      (filter === "mentions"
        ? n.kind === "mention"
        : n.kind === "commentReply" || n.kind === "postReply");
    let next = c.cursor?.tag === "w" ? c.cursor.value : undefined;
    for (let followed = 0; followed <= 3; followed++) {
      // The filter decides which row stands for a reply that also mentions
      // you (the mention, on the Mentions tab).
      const page = await this.notificationsPage(next, c.signal, filter);
      const items = page.items.filter(wanted);
      if (items.length || !page.next)
        return {
          items,
          nextCursor: page.next ? `w:${page.next}` : undefined,
        };
      next = page.next;
    }
    return { items: [] };
  }

  async markRead(id: JanusId, read: boolean): Promise<void> {
    const notifications = notificationIds(parseId(id).nativeId);
    if (notifications) return this.markNotificationsRead(notifications, read);
    const w = {
      endpoint: read ? "read_message" : "unread_message",
      idempotent: true,
    } as const;
    await this.write({
      ...w,
      classic: (c) =>
        this.apiPost(w.endpoint, w, c, { id: parseId(id).nativeId }),
    });
  }

  /**
   * An inbox row the notifications page or the app API listed: notification
   * ids, which the classic API doesn't know (and a JSON row's fullname
   * means nothing to these two). Reddit has no way to mark one unread.
   */
  private async markNotificationsRead(
    ids: string[],
    read: boolean,
  ): Promise<void> {
    if (!read)
      throw new CapabilityError("Reddit can't mark a notification unread.");
    const g = this.gqlRoute;
    await this.write({
      endpoint: "read_message",
      idempotent: true,
      gql:
        g &&
        ((c) =>
          g.writes.markRead(this.gqlCtx("write:read_message", c.signal), ids)),
      web: async () => {
        for (const notificationId of ids)
          await this.webGql("MarkNotificationRead", {
            input: { notificationId, groupType: "", groupContentId: "" },
          });
      },
    });
  }

  async markAllRead(): Promise<void> {
    const w = { endpoint: "read_all_messages", idempotent: true } as const;
    const g = this.gqlRoute;
    await this.write<unknown>({
      ...w,
      classic: (c) => this.apiPost("read_all_messages", w, c),
      gql:
        g &&
        ((c) =>
          g.writes.markAllRead(
            this.gqlCtx("write:read_all_messages", c.signal),
          )),
      web: () =>
        this.webGql("MarkInboxAsRead", {
          input: { types: ["NOTIFICATIONS"] },
        }),
    });
  }

  async sendMessage(input: {
    to: JanusId;
    markdown: string;
    subject?: string;
  }): Promise<void> {
    // Two messages are two messages.
    const w = { endpoint: "compose", idempotent: false } as const;
    await this.write({
      ...w,
      classic: async (c) => {
        const res = await this.apiPost("compose", w, c, {
          api_type: "json",
          to: parseId(input.to).nativeId,
          subject: input.subject?.trim().slice(0, 100) || "message",
          text: input.markdown,
        });
        // A 200 all the same: nobody by that name, or they don't take
        // messages from you.
        const errs = res?.json?.errors;
        if (Array.isArray(errs) && errs.length)
          throw new NotFoundError(
            `Reddit rejected the message: ${errs[0]?.[1] ?? "unknown error"}`,
          );
      },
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
      auth: await this.signedInAuth(),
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
      communityIds?: JanusId[];
    } & PageRequest,
  ): Promise<Page<any>> {
    if (kind === "communities") {
      return this.searchCommunities(q, opts);
    }
    const cursor = typeof opts.cursor === "string" ? opts.cursor : undefined;
    if (kind === "users") {
      // /users/search is a "user" read to the route table.
      return this.read({
        op: "user",
        cursor,
        signal: opts.signal,
        json: async (c) => {
          const res = await this.getJson(
            "/users/search",
            { q, limit: opts.limit ?? 25, after: jsonAfter(c.cursor) },
            c,
          );
          const children: any[] = res?.data?.children ?? [];
          return {
            items: children
              .filter((child) => child.kind === "t2")
              .map((child) => mapRedditUser(child.data)),
            nextCursor: res?.data?.after ?? undefined,
          };
        },
        gql: this.viaGql("user", (r, ctx, c) =>
          r.searchUsers(ctx, q, { cursor: c.cursor, limit: opts.limit }),
        ),
        accepts: { gql: (c) => c.tag === "g" },
      });
    }
    if (kind === "comments")
      // Only the app API searches comments: neither the JSON hosts nor the
      // search page Janus reads can.
      return this.read<Page<Comment>>({
        op: "search",
        cursor,
        signal: opts.signal,
        gql: this.viaGql("search", (r, ctx, c) =>
          r.searchComments(ctx, q, { cursor: c.cursor, limit: opts.limit }),
        ),
        accepts: { gql: (c) => c.tag === "g" },
      });
    // In-community search restricts to one subreddit via /r/{sub}/search + restrict_sr.
    // A multireddit is its communities, named together: "a+b" in that path.
    const several = opts.communityIds?.map((id) => parseId(id).nativeId);
    // With nobody named, it would cover all of Reddit.
    if (several && !several.length) return { items: [] };
    const sub = opts.communityId
      ? parseId(opts.communityId).nativeId
      : several?.join("+");
    return this.read<Page<Post>>({
      op: "search",
      cursor,
      signal: opts.signal,
      json: (c) => this.searchFromJson(q, sub, opts, c),
      gql: this.viaGql("search", (r, ctx, c) =>
        r.searchPosts(ctx, q, {
          sort: opts.sort,
          timeWindow: opts.timeWindow,
          communityName: several?.join(",") ?? sub,
          cursor: c.cursor,
          limit: opts.limit,
        }),
      ),
      // The search page is only known to keep to one community.
      page: several ? undefined : (c) => this.searchFromPage(q, sub, opts, c),
      // A page cursor names the route that made it ("j:" JSON, "g:" the
      // app API, "p:" the search page), so load-more stays on that route:
      // mid-pagination one route's offset means nothing to another. An
      // untagged one (an older build's) starts over on JSON or the page.
      accepts: {
        json: (c) => c.tag === "j" || c.tag === "",
        gql: (c) => c.tag === "g",
        page: (c) => c.tag === "p" || c.tag === "",
      },
    });
  }

  /**
   * Search on the JSON hosts (oauth, old: www blocks search; routes.ts):
   * full posts, 25 a page.
   */
  private async searchFromJson(
    q: string,
    sub: string | undefined,
    opts: { sort?: string; timeWindow?: string; limit?: number },
    c: RouteCall,
  ): Promise<Page<Post>> {
    const res = await this.getJson(
      sub ? `/r/${sub}/search` : "/search",
      {
        q,
        sort: opts.sort ?? "relevance",
        t: opts.timeWindow,
        limit: opts.limit ?? 25,
        after: c.cursor?.tag === "j" ? c.cursor.value : undefined,
        type: "link",
        sr_detail: "true",
        restrict_sr: sub ? "on" : undefined,
      },
      c,
    );
    const children: any[] = res?.data?.children ?? [];
    const after: string | undefined = res?.data?.after ?? undefined;
    return {
      items: this.remember(
        children.filter((child) => child.kind === "t3").map(mapPost),
      ),
      nextCursor: after ? `j:${after}` : undefined,
    };
  }

  /** Reddit's own search page (searchPage.ts): signed in or not. */
  private async searchFromPage(
    q: string,
    sub: string | undefined,
    opts: { sort?: string; timeWindow?: string },
    c: RouteCall,
  ): Promise<Page<Post>> {
    const html = await this.transport.request<string>(
      searchPartialUrl({
        q,
        sort: opts.sort,
        timeWindow: opts.timeWindow,
        subreddit: sub,
        cursor: c.cursor?.tag === "p" ? c.cursor.value : undefined,
      }),
      { auth: this.auth, signal: c.signal, parse: "text" },
    );
    const page = parseSearchPartial(html);
    if (!page.items.length && /blocked by network security/i.test(html))
      throw new ForbiddenError("Reddit blocked the search.");
    if (!page.items.length) noteEmptyPage("search", html);
    return {
      items: this.remember(page.items),
      nextCursor:
        page.cursor && page.items.length ? `p:${page.cursor}` : undefined,
    };
  }

  /** Share links already followed: following one is a request of its own. */
  private readonly shareLinks = new Map<string, string>();

  /**
   * Reddit answers a share link with a redirect to the post or comment, so
   * a HEAD does: the permalink is where it ends up. When Reddit answers the
   * app with a refusal instead, the page (which the hidden browser can load)
   * names its permalink as the canonical address.
   */
  async resolveShareLink(url: string): Promise<string | null> {
    const known = this.shareLinks.get(url);
    if (known) return known;
    const isThread = (u?: string) => !!u && /\/comments\/[a-z0-9]+/i.test(u);
    const head = await this.transport.request<RawResponse>(url, {
      method: "HEAD",
      parse: "raw",
      resendOnTimeout: false,
    });
    let found = [head.url, head.headers.location].find(isThread);
    if (!found) {
      const html = await this.webPage(url).catch(() => "");
      const tag = /<link\b[^>]*\brel="canonical"[^>]*>/i.exec(html)?.[0] ?? "";
      const canonical = /\bhref="([^"]+)"/i.exec(tag)?.[1];
      if (isThread(canonical)) found = decodeEntities(canonical!);
    }
    if (!found) return null;
    if (found.startsWith("/")) found = `${BASE}${found}`;
    // "Today's thread" is another thread tomorrow.
    if (!/\/about\/sticky\b/.test(url)) this.shareLinks.set(url, found);
    return found;
  }

  resolveRemoteUrl(_url: string): Promise<ResolvedRemote> {
    // Reddit has no federation.
    return Promise.reject(new CapabilityError("resolveRemoteUrl"));
  }
}

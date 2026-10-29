import type { AccountRef } from "../../../core/adapter";
import { ForbiddenError, NotAuthenticatedError } from "../../../core/errors";
import type { RequestPriority } from "../../../core/requestBudget";
import { loadGqlFixture } from "../gql/testing/fixtures";
import { testJwt } from "../gql/testing/jwt";
import { GQL_OP_NAMES, gqlOperation, type GqlOpName } from "../gql/operations";
import { REDDIT_INSTANCE, rid } from "../mappers/shared";
import { RedditAdapter, type RedditUploadFetch } from "../reddit-adapter";
import { preflight } from "../routeMarks";
import { setRouteEventHandler, type RouteEvent } from "../routes";
import type {
  RawResponse,
  RedditTransport,
  RequestOptions,
} from "../transport";

/**
 * A RedditAdapter with the app API route wired, over a fake network, for
 * the adapter tests that go through gql (__tests__/gqlAdapter.test.ts).
 * Everything above the request is real: the route runner and orders, the
 * token manager, the client, the classifier and every gql read. Lives
 * outside __tests__ because jest runs every file there as a test.
 *
 * What the fake network answers:
 *  - POST gql-fed: by the registry key the request's hash belongs to (so a
 *    backup document is told apart from its primary), else by its wire
 *    name. A fixture name, a response, or a function of the variables and
 *    of how many times that op was asked before.
 *  - POST www /svc/shreddit/token: an unsigned test JWT, a guest one signed
 *    out and a user one ("t2_me") signed in, unless `token` says otherwise.
 *    It also lands in the jar as token_v2, as Reddit's Set-Cookie would.
 *  - POST www /svc/shreddit/graphql: `{}` is the cookie mint's fallback
 *    (400); anything else is the web app's GraphQL (`web`).
 *  - JSON (`.json`, classic /api/ writes, on any host): `json`, else a
 *    403 (Reddit's JSON refused).
 *  - A signed-in-only request without a modhash is refused before
 *    sending, as the real transport does, and isn't recorded.
 *  - Anything else (web pages and partials): `page`, else a 403.
 * Every request is recorded, gql ones with their op and variables.
 */

export type HarnessResponse = {
  file?: string;
  body?: unknown;
  status?: number;
  headers?: Record<string, string>;
};
export type HarnessRoute =
  | string
  | HarnessResponse
  | ((vars: any, n: number) => string | HarnessResponse);

export interface HarnessCall {
  url: string;
  method: string;
  /** gql-fed: the registry key the request's hash belongs to. */
  op?: string;
  vars?: any;
  priority?: RequestPriority;
  headers?: Record<string, string>;
  body?: string;
}

export const HARNESS_USER = "me";
/** The signed-in account's t2 id: in its token and its reddit_session. */
export const HARNESS_T2 = "t2_me";

/** A signed-in AccountRef, as completeLogin and restore make it. */
export function redditAccount(username = HARNESS_USER): AccountRef {
  return {
    id: rid("user", username),
    source: "reddit",
    instance: REDDIT_INSTANCE,
    username,
    isGuest: false,
  };
}

/** A token_v2 like /svc/shreddit/token's, for a guest or the account. */
export function harnessToken(kind: "guest" | "user"): string {
  const now = Math.floor(Date.now() / 1000);
  return testJwt({
    sub: kind === "guest" ? "loid" : "user",
    lid: kind === "guest" ? "t2_guestloid" : HARNESS_T2,
    exp: now + 86_400,
    iat: now,
  });
}

const POST_POOL: any[] = [
  "PostsByIds-variety",
  "PostsByIds-sequential",
  "PostsByIds-profile",
].flatMap((f) =>
  (JSON.parse(loadGqlFixture(f)).data.postsInfoByIds as any[]).filter(Boolean),
);
const POST_TEMPLATE = POST_POOL.find((n) => n.id === "t3_1x65iks");

/**
 * PostsByIds for whatever ids were asked: the fixture node where one
 * exists, else a copy of a self post under that id.
 */
export function postsByIdsFor(vars: { ids: string[] }): HarnessResponse {
  return {
    body: {
      data: {
        postsInfoByIds: vars.ids.map(
          (id) =>
            POST_POOL.find((n) => n.id === id) ?? {
              ...POST_TEMPLATE,
              id,
              permalink: `/r/pics/comments/${id.slice(3)}/x/`,
            },
        ),
      },
    },
  };
}

const opByHash = (hash: string): GqlOpName | undefined =>
  GQL_OP_NAMES.find((name) => gqlOperation(name).hash === hash);

function raw(url: string, r: HarnessResponse): RawResponse {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {}))
    headers[k.toLowerCase()] = v;
  const text =
    r.file !== undefined
      ? loadGqlFixture(r.file)
      : typeof r.body === "string"
        ? r.body
        : JSON.stringify(r.body ?? null);
  return { status: r.status ?? 200, text, url, headers };
}

const isGqlFed = (url: string) =>
  /^https:\/\/(cf\.)?gql-fed\.reddit\.com\//.test(url);
const isJson = (url: string) =>
  /^https:\/\/(www|oauth|old)\.reddit\.com\//.test(url) &&
  (/\.json(\?|$)/.test(url) || /\.reddit\.com\/api\//.test(url));

export function gqlAdapter(
  opts: {
    /** Default "guest". */
    account?: "guest" | "me";
    /** "me" only: the modhash classic writes need. */
    modhash?: string;
    /** gql-fed's answers, by registry key (or wire name). */
    gql?: Record<string, HarnessRoute>;
    /** JSON hosts and classic writes. Return an Error to throw it. */
    json?: (url: string, options: RequestOptions) => unknown;
    /** Web pages and partials. */
    page?: (url: string, options: RequestOptions) => string | Error;
    /** The web app's GraphQL (webGql): its response text, or an Error. */
    web?: (operation: string, variables: any) => string | Error;
    /** What /svc/shreddit/token hands out; default by account. */
    token?: "guest" | "user" | string;
    /** On top of the jar's defaults (loid, csrf_token; reddit_session signed in). */
    cookies?: Record<string, string | undefined>;
    /** The image upload's POST to S3 (not through the transport). */
    uploadFetch?: RedditUploadFetch;
  } = {},
): {
  adapter: RedditAdapter;
  calls: HarnessCall[];
  gqlCalls(): HarnessCall[];
  jsonCalls(): HarnessCall[];
  events: RouteEvent[];
  jar: Map<string, string>;
} {
  const signedIn = opts.account === "me";
  const jar = new Map<string, string>();
  const defaults: Record<string, string | undefined> = {
    loid: "000000000guestloid.2.1793207000000.sig",
    csrf_token: "csrf",
    ...(signedIn && { reddit_session: testJwt({ sub: HARNESS_T2 }) }),
    ...opts.cookies,
  };
  for (const [k, v] of Object.entries(defaults)) if (v) jar.set(k, v);

  const calls: HarnessCall[] = [];
  const events: RouteEvent[] = [];
  setRouteEventHandler((e) => events.push(e));

  const mintToken = () =>
    opts.token === "guest" || opts.token === "user"
      ? harnessToken(opts.token)
      : (opts.token ?? harnessToken(signedIn ? "user" : "guest"));

  async function handle(url: string, o: RequestOptions): Promise<unknown> {
    // The real transport refuses this before sending: nothing went out.
    if (o.requireAuth && !o.auth?.modhash)
      throw preflight(new NotAuthenticatedError());
    const method = (o.method ?? "GET").toUpperCase();
    const call: HarnessCall = {
      url,
      method,
      priority: o.priority,
      headers: o.headers,
      body: o.rawBody,
    };
    calls.push(call);

    if (isGqlFed(url)) {
      const sent = JSON.parse(o.rawBody ?? "{}");
      const op =
        opByHash(sent.extensions?.persistedQuery?.sha256Hash) ??
        sent.operationName;
      Object.assign(call, { op, vars: sent.variables });
      const route = opts.gql?.[op] ?? opts.gql?.[sent.operationName];
      if (route === undefined) throw new Error(`no fake response for ${op}`);
      const n = calls.filter((c) => c.op === op).length - 1;
      const r = typeof route === "function" ? route(sent.variables, n) : route;
      return raw(url, typeof r === "string" ? { file: r } : r);
    }
    if (url === "https://www.reddit.com/svc/shreddit/token") {
      const token = mintToken();
      jar.set("token_v2", token);
      return raw(url, { body: { token, expires: "" } });
    }
    if (url === "https://www.reddit.com/svc/shreddit/graphql") {
      if (o.rawBody === "{}") return raw(url, { status: 400, body: "" });
      const sent = JSON.parse(o.rawBody ?? "{}");
      const r =
        opts.web?.(sent.operation, sent.variables) ??
        new ForbiddenError("web app refused");
      if (r instanceof Error) throw r;
      return r;
    }
    if (isJson(url)) {
      const r = opts.json ? opts.json(url, o) : new ForbiddenError();
      if (r instanceof Error) throw r;
      return r;
    }
    const r = opts.page ? opts.page(url, o) : new ForbiddenError();
    if (r instanceof Error) throw r;
    return r;
  }

  /** The transport, and its priority views (RedditTransport.at). */
  const view = (priority?: RequestPriority): RedditTransport =>
    ({
      priority,
      request: (url: string, o: RequestOptions = {}) =>
        handle(url, { ...o, priority: o.priority ?? priority }),
      at: (p: RequestPriority) => view(p),
    }) as unknown as RedditTransport;

  const adapter = new RedditAdapter({
    transport: view(),
    account: signedIn ? redditAccount() : undefined,
    auth: signedIn && opts.modhash ? { modhash: opts.modhash } : undefined,
    webCookie: async (name) => jar.get(name),
    uploadFetch: opts.uploadFetch,
    gql: {
      clearWebCookie: async (name) => {
        jar.delete(name);
      },
    },
  });
  return {
    adapter,
    calls,
    gqlCalls: () => calls.filter((c) => isGqlFed(c.url)),
    jsonCalls: () => calls.filter((c) => isJson(c.url)),
    events,
    jar,
  };
}

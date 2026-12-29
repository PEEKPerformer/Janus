import { readFileSync } from "fs";
import { join } from "path";

import {
  CapabilityError,
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
  SessionSwitchError,
  isConnectivityError,
} from "../../../core/errors";
import { SubmissionPendingError } from "../../../core/adapter";
import type { JanusId } from "../../../core/ids";
import { Vote } from "../../../core/vote";
import { b64encode } from "../cursor";
import { gqlRouteEvent } from "../gql";
import {
  __resetGqlRegistryForTests,
  gqlOperation,
  setGqlOverrides,
} from "../gql/operations";
import {
  CRAFTED_FIRST_PAGE,
  craftedChildrenCursor,
} from "../gql/reads/comments";
import { testJwt } from "../gql/testing/jwt";
import { listingFixture } from "../__fixtures__/redditSamples";
import { rid } from "../mappers/shared";
import { SessionUnconfirmedError, isRedditSignedOut } from "../identity";
import { RedditAdapter } from "../reddit-adapter";
import { redirected } from "../routeMarks";
import {
  __resetRoutesForTests,
  isRouteCooling,
  noteRouteBlocked,
  setReadPreference,
  setRouteOverrides,
} from "../routes";
import {
  gqlAdapter,
  harnessToken,
  HARNESS_T2,
  postsByIdsFor,
  redditAccount,
  type HarnessRoute,
} from "../testing/gqlHarness";
import {
  RedditTransport,
  type HttpResponse,
  type RequestOptions,
} from "../transport";
import { writeErrorMessage } from "../../../ui/writeErrors";

/**
 * The adapter with Reddit's app API wired (deps.gql), through the real
 * route runner, orders, token manager and client, over a fake network
 * (testing/gqlHarness.ts). What each gql read maps is tested in gql/; here
 * it's the routing: which route asks, with which cursor, and what a route
 * failing hands to the next.
 */

const fixture = (name: string) =>
  readFileSync(join(__dirname, "../__fixtures__", name), "utf8");
const listingHtml = fixture("shredditListing.html");
const notificationsHtml = fixture("notificationsPartial.html");

const pics = rid("community", "pics") as JanusId;
const PICS_1_LAST = "t3_1xhkoze";
const PICS_2_LAST = "t3_1xgzldy";

/** r/pics hot: page 1 without `after`, page 2 with it. */
const picsFeed = (vars: { after?: string }) =>
  vars.after
    ? "SubredditFeedSdui-pics-hot-page2"
    : "SubredditFeedSdui-pics-hot";

const ok = (root: string, extra: object = {}) => ({
  body: { data: { [root]: { ok: true, errors: null, ...extra } } },
});

const UUID_A = "00000000-0000-11f1-0000-0000000000a1";
const UUID_B = "00000000-0000-11f1-0000-0000000000b2";

beforeEach(() => {
  __resetRoutesForTests();
  __resetGqlRegistryForTests();
});

describe("1. a guest's feed", () => {
  it("goes to the app API first and never asks JSON", async () => {
    const r = gqlAdapter({
      gql: { SubredditFeedSdui: picsFeed, PostsByIds: postsByIdsFor },
    });
    const page = await r.adapter.getFeed({ communityId: pics }, {});
    // One mint, then the feed (a short page 1 brings page 2 along) and one
    // PostsByIds for both.
    expect(r.calls[0].url).toBe("https://www.reddit.com/svc/shreddit/token");
    expect(r.gqlCalls().map((c) => [c.op, c.vars.after])).toEqual([
      ["SubredditFeedSdui", undefined],
      ["SubredditFeedSdui", b64encode(PICS_1_LAST)],
      ["PostsByIds", undefined],
    ]);
    expect(r.jsonCalls()).toEqual([]);
    expect(page.items.length).toBe(9);
    // A neutral cursor: the last post's fullname.
    expect(page.nextCursor).toBe(PICS_2_LAST);

    await r.adapter.getFeed({ communityId: pics }, { cursor: page.nextCursor });
    const next = r.gqlCalls().filter((c) => c.op === "SubredditFeedSdui")[2];
    expect(next.vars.after).toBe(b64encode(PICS_2_LAST));
    expect(r.jsonCalls()).toEqual([]);
  });

  it("falls to the feed page when the app API refuses, still no JSON", async () => {
    const r = gqlAdapter({
      gql: { SubredditFeedSdui: { status: 403, body: "<html>edge</html>" } },
      page: () => listingHtml,
    });
    const page = await r.adapter.getFeed({ communityId: pics }, {});
    expect(page.nextCursor).toMatch(/^p:/);
    expect(r.jsonCalls()).toEqual([]);
    const web = r.calls.filter((c) => c.url.includes("community-more-posts"));
    expect(web).toHaveLength(1);
  });
});

describe("2. a feed changes route mid-scroll, both ways", () => {
  it("JSON's fullname cursor continues on the app API, and back", async () => {
    let jsonUp = true;
    const r = gqlAdapter({
      account: "me",
      json: () =>
        jsonUp
          ? { ...listingFixture, data: { ...listingFixture.data } }
          : new ForbiddenError(),
      gql: { SubredditFeedSdui: picsFeed, PostsByIds: postsByIdsFor },
    });
    const first = await r.adapter.getFeed({ communityId: pics }, {});
    expect(first.nextCursor).toBe("t3_abc300");
    expect(r.gqlCalls()).toEqual([]);

    jsonUp = false;
    const second = await r.adapter.getFeed(
      { communityId: pics },
      { cursor: first.nextCursor },
    );
    // www and oauth refused, then the app API from the same post.
    expect(r.gqlCalls()[0]).toMatchObject({
      op: "SubredditFeedSdui",
      vars: { after: b64encode("t3_abc300") },
    });
    expect(second.nextCursor).toBe(PICS_2_LAST);

    jsonUp = true;
    const before = r.jsonCalls().length;
    await r.adapter.getFeed(
      { communityId: pics },
      { cursor: second.nextCursor },
    );
    const json = r.jsonCalls().slice(before);
    expect(json).toHaveLength(1);
    expect(json[0].url).toContain(`after=${PICS_2_LAST}`);
  });
});

describe("3. a guest's search", () => {
  it("runs on the app API with g: cursors, and only there", async () => {
    let refuse = false;
    const r = gqlAdapter({
      gql: {
        SearchPosts: () =>
          refuse
            ? {
                status: 400,
                body: {
                  errors: [
                    { message: "no", extensions: { code: "BAD_REQUEST" } },
                  ],
                },
              }
            : "SearchPosts-killshot2-relevance",
      },
      page: () => new Error("the search page must not be asked"),
    });
    const page = await r.adapter.search("killshot 2", "posts", {});
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.nextCursor).toBe("g:MjQ=");

    await r.adapter.search("killshot 2", "posts", { cursor: page.nextCursor });
    expect(r.gqlCalls()[1].vars.afterCursor).toBe("MjQ=");

    // A g: cursor means nothing to the search page or JSON: the app API's
    // refusal stands.
    refuse = true;
    const e = await r.adapter
      .search("killshot 2", "posts", { cursor: page.nextCursor })
      .catch((x) => x);
    expect(e).toBeInstanceOf(ParseError);
    expect(r.jsonCalls()).toEqual([]);
    expect(r.calls.some((c) => c.url.includes("/svc/shreddit/search"))).toBe(
      false,
    );
  });

  it("a multireddit's search never reaches the search page, which can't keep to it", async () => {
    let refuse = false;
    const r = gqlAdapter({
      gql: {
        SearchPosts: () =>
          refuse
            ? { status: 403, body: "" }
            : "SearchPosts-killshot2-relevance",
      },
      page: () => new Error("the search page must not be asked"),
    });
    const communityIds = [
      rid("community", "sneakers") as JanusId,
      rid("community", "u_spez") as JanusId,
    ];
    await r.adapter.search("killshot 2", "posts", { communityIds });
    // Commas alone: Reddit drops a name that follows a space.
    expect(r.gqlCalls()[0].vars.filters).toEqual([
      { key: "subreddit_names", value: "sneakers,u_spez" },
    ]);
    refuse = true;
    await expect(
      r.adapter.search("killshot 2", "posts", { communityIds }),
    ).rejects.toThrow();
    expect(r.calls.some((c) => c.url.includes("/svc/shreddit/search"))).toBe(
      false,
    );
  });

  it("comments are searched on the app API alone, and only by it", async () => {
    const r = gqlAdapter({
      gql: {
        SearchComments: {
          status: 400,
          body: {
            errors: [{ message: "no", extensions: { code: "BAD_REQUEST" } }],
          },
        },
        SearchPosts: "SearchPosts-killshot2-relevance",
      },
      page: () => new Error("the search page must not be asked"),
    });
    const e = await r.adapter.search("cats", "comments", {}).catch((x) => x);
    expect(e).toBeInstanceOf(ParseError);
    expect(r.jsonCalls()).toEqual([]);
    // Its refusal isn't held against searching posts.
    const { items } = await r.adapter.search("killshot 2", "posts", {});
    expect(items.length).toBeGreaterThan(0);
  });

  it("an account Reddit won't search comments for still searches posts there", async () => {
    const r = gqlAdapter({
      gql: {
        SearchComments: {
          body: {
            data: { search: { general: { comments: null } } },
            errors: [
              {
                message: "no",
                path: ["search", "general", "comments"],
                extensions: { code: "FORBIDDEN" },
              },
            ],
          },
        },
        SearchPosts: "SearchPosts-killshot2-relevance",
      },
      page: () => new Error("the search page must not be asked"),
    });
    // Three refusals in a row are what put a route on hold.
    for (const q of ["cat", "cats", "cats pur"])
      await expect(r.adapter.search(q, "comments", {})).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    const { items } = await r.adapter.search("killshot 2", "posts", {});
    expect(items.length).toBeGreaterThan(0);
  });

  it("people search too, under the profile reads' route op", async () => {
    const r = gqlAdapter({ gql: { SearchPeople: "SearchPeople-spez" } });
    const page = await r.adapter.search("spez", "users", {});
    expect(page.items[0]).toMatchObject({ username: "spez" });
    expect(r.jsonCalls()).toEqual([]);
  });
});

describe("4. the silent-ok guard", () => {
  it("a guest's save sends nothing at all, though Reddit would say ok", async () => {
    const r = gqlAdapter({
      gql: { UpdatePostSaveState: "UpdatePostSaveState-guest-silent-ok" },
      web: () => new Error("the web app must not be asked"),
    });
    const e = await r.adapter.save(rid("post", "t3_abc"), true).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(r.calls).toEqual([]);
  });

  it("a signed-in account whose session lapsed (a guest token) sends no write", async () => {
    const r = gqlAdapter({
      account: "me",
      token: "guest",
      gql: { UpdatePostSaveState: "UpdatePostSaveState-guest-silent-ok" },
      web: () => new ForbiddenError("web app refused"),
    });
    await expect(r.adapter.save(rid("post", "t3_abc"), true)).rejects.toThrow();
    expect(r.gqlCalls()).toEqual([]);
  });
});

describe("5. a signed-in vote with the classic API blocked", () => {
  it("goes to the app API at once, once, with no modhash asked for", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () => new ForbiddenError(),
      gql: { UpdatePostVoteState: ok("updatePostVoteState") },
      web: () => new Error("the web app must not be asked"),
    });
    await r.adapter.vote(rid("post", "t3_abc"), Vote.Up);
    expect(r.gqlCalls()).toEqual([
      expect.objectContaining({
        op: "UpdatePostVoteState",
        vars: { input: { postId: "t3_abc", voteState: "UP" } },
      }),
    ]);
    expect(r.jsonCalls()).toEqual([]);
  });

  /** A vote the app API turns away, and what www says to it. */
  const vote = (gql: HarnessRoute, json: () => unknown) => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      json,
      gql: { UpdatePostVoteState: gql },
      web: () => new ForbiddenError(),
    });
    return { r, sent: r.adapter.vote(rid("post", "t3_abc"), Vote.Up) };
  };
  const hosts = (r: ReturnType<typeof gqlAdapter>) =>
    r.jsonCalls().map((c) => new URL(c.url).host);

  it.each([
    ["a block page", { status: 403, body: "<html>blocked</html>" }],
    ["a session it won't take", "UpdatePostVoteState-guest"],
    ["a retired document", "GetSubredditRules-err-unknown-hash"],
    ["a backend that failed", { status: 502, body: "Bad gateway" }],
  ])("www takes it after %s", async (_, answer) => {
    const { r, sent } = vote(answer, () => ({}));
    await expect(sent).resolves.toEqual({ userVote: Vote.Up });
    expect(hosts(r)).toEqual(["www.reddit.com"]);
  });

  const timedOut: HarnessRoute = () => {
    throw new NetworkError("Network request timed out");
  };

  it.each([
    ["the app API hangs", timedOut],
    ["its own rate window has run out", () => ({ status: 429, body: "" })],
  ] as [string, HarnessRoute][])(
    "www gets a vote and a save once when %s",
    async (_, gql) => {
      const { r, sent } = vote(gql, () => ({}));
      await expect(sent).resolves.toEqual({ userVote: Vote.Up });
      expect(r.gqlCalls()).toHaveLength(1);
      expect(hosts(r)).toEqual(["www.reddit.com"]);

      const s = gqlAdapter({
        account: "me",
        modhash: "mh",
        json: () => ({}),
        gql: { UpdatePostSaveState: gql },
      });
      await s.adapter.save(rid("post", "t3_abc"), true);
      expect(s.gqlCalls()).toHaveLength(1);
      expect(s.jsonCalls().map((c) => c.url)).toEqual([
        "https://www.reddit.com/api/save",
      ]);
    },
  );

  it("a vote no route takes after a timeout is still one to send later", async () => {
    const { r, sent } = vote(timedOut, () => new ForbiddenError());
    const e = await sent.catch((x) => x);
    expect(isConnectivityError(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("Reddit's own no is final: no other route is asked", async () => {
    const no = { body: { data: { updatePostVoteState: { ok: false } } } };
    const { r, sent } = vote(no, () => ({}));
    await expect(sent).rejects.toBeInstanceOf(NotFoundError);
    expect(r.gqlCalls()).toHaveLength(1);
    expect(hosts(r)).toEqual([]);
  });
});

describe("6. a comment is never sent twice", () => {
  const hi = {
    parentId: rid("post", "t3_1abcde"),
    postId: rid("post", "t3_1abcde"),
    markdown: "hello **world**",
  };

  it.each<[string, string | undefined, () => unknown]>([
    ["a 403", "mh", () => new ForbiddenError()],
    ["a 401", "mh", () => new NotAuthenticatedError()],
    ["a login wall", "mh", () => redirected(new ParseError("a web page"))],
    ["no modhash to be had", undefined, () => new ForbiddenError()],
    [
      "a 200 that says to log in",
      "mh",
      () => ({
        json: { errors: [["USER_REQUIRED", "Please log in to do that.", ""]] },
      }),
    ],
  ])("the app API gets it once after %s", async (_, modhash, json) => {
    const r = gqlAdapter({
      account: "me",
      modhash,
      json,
      gql: { CreateComment: "CreateComment-amqx-synthetic-ok" },
      page: () => new Error("the comment form must not be asked"),
    });
    const made = await r.adapter.submitComment(hi);
    expect(made.id).toBe(rid("comment", "t1_newc0mm"));
    expect(r.gqlCalls().map((c) => [c.op, c.vars])).toEqual([
      [
        "CreateComment",
        {
          input: {
            postId: "t3_1abcde",
            content: { markdown: "hello **world**" },
          },
        },
      ],
    ]);
  });

  it("one www answered with a page it can't read isn't sent to the app API", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => new ParseError("a web page"),
      gql: { CreateComment: "CreateComment-amqx-synthetic-ok" },
    });
    await expect(r.adapter.submitComment(hi)).rejects.toBeInstanceOf(
      ParseError,
    );
    expect(r.gqlCalls()).toEqual([]);
  });

  it("a timeout on the app API stops there: no web form", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () => new ForbiddenError(),
      gql: {
        CreateComment: () => {
          throw new NetworkError("Request timed out.");
        },
      },
      page: () => new Error("the comment form must not be asked"),
    });
    const e = await r.adapter
      .submitComment({
        parentId: rid("post", "t3_abc"),
        postId: rid("post", "t3_abc"),
        markdown: "hi",
      })
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(r.gqlCalls()).toHaveLength(1);
    expect(r.calls.some((c) => c.url.includes("create-comment"))).toBe(false);
  });
});

describe("7. mint guards", () => {
  it("a signed-in session minted a guest token: the app API steps aside", async () => {
    const r = gqlAdapter({
      account: "me",
      token: "guest",
      gql: { SubredditFeedSdui: picsFeed, PostsByIds: postsByIdsFor },
      page: () => listingHtml,
    });
    const page = await r.adapter.getFeed({ communityId: pics }, {});
    expect(page.nextCursor).toMatch(/^p:/);
    expect(r.gqlCalls()).toEqual([]);
    expect(r.events).toContainEqual({
      op: "token",
      route: "gql",
      outcome: "token_wrong_kind",
      code: "guest",
    });
  });

  it("restore through the app API: no modhash, so writes skip the classic API", async () => {
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      gql: {
        GetAccount: {
          body: {
            data: { identity: { redditor: { id: HARNESS_T2, name: "me" } } },
          },
        },
        UpdatePostVoteState: ok("updatePostVoteState"),
      },
    });
    expect(r.adapter.account.isGuest).toBe(true);
    const account = await r.adapter.restore({
      source: "reddit",
      sessionCookie: "",
      modhash: "",
    });
    expect(account).toEqual(redditAccount("me"));
    // Asked as the guest it still was, for a signed-in token.
    expect(r.gqlCalls()[0].op).toBe("GetAccount");
    expect(r.gqlCalls()[0].headers?.Authorization).toBe(
      `Bearer ${r.jar.get("token_v2")}`,
    );

    await r.adapter.vote(rid("post", "t3_abc"), Vote.Down);
    expect(r.jsonCalls().filter((c) => c.method === "POST")).toEqual([]);
    expect(r.gqlCalls()[1]).toMatchObject({
      op: "UpdatePostVoteState",
      vars: { input: { postId: "t3_abc", voteState: "DOWN" } },
    });
  });

  it("completeLogin takes an app API identity without a modhash", async () => {
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      gql: {
        GetAccount: {
          body: {
            data: { identity: { redditor: { id: HARNESS_T2, name: "me" } } },
          },
        },
      },
    });
    const { account, secret } = await r.adapter.completeLogin({
      mode: "webview",
      capturedCookie: "ck",
    });
    expect(account).toEqual(redditAccount("me"));
    expect(secret).toEqual({
      source: "reddit",
      sessionCookie: "ck",
      modhash: "",
    });
  });

  it("a session that only mints guest tokens is over", async () => {
    // Reddit's own word on this session: it has no account behind it.
    const r = gqlAdapter({
      token: "guest",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      gql: { GetAccount: "GetAccount-guest" },
    });
    const e = await r.adapter
      .restore({ source: "reddit", sessionCookie: "", modhash: "" })
      .catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(r.gqlCalls()).toEqual([]);
    expect(r.adapter.account.isGuest).toBe(true);
  });

  it("a jar with no session at all is signed out", async () => {
    const r = gqlAdapter({ json: () => ({ data: { name: "" } }) });
    await expect(
      r.adapter.restore({ source: "reddit", sessionCookie: "", modhash: "" }),
    ).rejects.toThrow("Your Reddit session expired.");
    expect(r.gqlCalls()).toEqual([]);
  });

  it("every route refusing says nothing about the session", async () => {
    // Dec 2026: a live session, /user/me closed on every JSON host, and the
    // app API turned away. That signed people out, and every new sign-in
    // failed the same way.
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: () => new ForbiddenError(),
      gql: { GetAccount: { status: 403, body: "<html>blocked</html>" } },
    });
    const e = await r.adapter
      .restore({ source: "reddit", sessionCookie: "", modhash: "" })
      .catch((x) => x);
    expect(e).toBeInstanceOf(SessionUnconfirmedError);
    expect(isRedditSignedOut(e)).toBe(false);
    expect((e as SessionUnconfirmedError).trace).toMatch(/^app:\S+ json:\S+$/);
  });

  it("JSON answering without the fields that mark your own account isn't a sign-out", async () => {
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: () => ({ kind: "t2", data: { name: "me" } }),
      gql: { GetAccount: { status: 403, body: "<html>blocked</html>" } },
    });
    await expect(
      r.adapter.restore({ source: "reddit", sessionCookie: "", modhash: "" }),
    ).rejects.toBeInstanceOf(SessionUnconfirmedError);
  });

  it("completeLogin takes the login page's word when no route will say", async () => {
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: () => new ForbiddenError(),
      gql: { GetAccount: { status: 403, body: "<html>blocked</html>" } },
    });
    const { account } = await r.adapter.completeLogin({
      mode: "webview",
      capturedCookie: "ck",
      page: { username: "me", accountId: HARNESS_T2 },
    });
    expect(account).toEqual(redditAccount("me"));
  });

  it("but not about another account than the jar's", async () => {
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: () => new ForbiddenError(),
      gql: { GetAccount: { status: 403, body: "<html>blocked</html>" } },
    });
    await expect(
      r.adapter.completeLogin({
        mode: "webview",
        capturedCookie: "ck",
        page: { username: "someone", accountId: "t2_else" },
      }),
    ).rejects.toBeInstanceOf(SessionUnconfirmedError);
    expect(r.adapter.account.isGuest).toBe(true);
  });
});

describe("7b. who the session is", () => {
  const ME_JSON = {
    kind: "t2",
    data: { name: "me", modhash: "MH", inbox_count: 0 },
  };
  const GET_ACCOUNT = {
    body: { data: { identity: { redditor: { id: HARNESS_T2, name: "me" } } } },
  };
  const NO_MODHASH = {
    source: "reddit",
    sessionCookie: "",
    modhash: "",
  } as const;
  const meCalls = (r: ReturnType<typeof gqlAdapter>) =>
    r.calls.filter((c) => c.url.includes("/user/me/about"));

  /** The jar's session is "me"; JSON answers while `up()`. */
  const session = (
    up: () => boolean,
    json: (url: string, o: RequestOptions) => unknown = () => ({}),
  ) =>
    gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: (url, o) => {
        if (!up()) return new ForbiddenError();
        if (url.includes("/user/me/about")) return ME_JSON;
        return json(url, o);
      },
      gql: { GetAccount: GET_ACCOUNT },
    });

  it("is asked of the app API first, whatever the preference or a remote order says", async () => {
    setReadPreference("page");
    setRouteOverrides({ version: 1, ops: { user: ["www", "page"] } });
    const r = session(() => true);
    await r.adapter.restore(NO_MODHASH);
    expect(r.gqlCalls().map((c) => c.op)).toEqual(["GetAccount"]);
    expect(meCalls(r)).toEqual([]);
  });

  it("falls back to JSON, whose answer brings the modhash", async () => {
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: () => ME_JSON,
      gql: { GetAccount: { status: 403, body: "<html>blocked</html>" } },
    });
    const { secret } = await r.adapter.completeLogin({
      mode: "webview",
      capturedCookie: "ck",
    });
    expect(secret).toEqual({
      source: "reddit",
      sessionCookie: "ck",
      modhash: "MH",
    });
  });

  it("a session the app API restored gets its modhash from JSON when a PM needs it", async () => {
    let up = false;
    let composed: RequestOptions | undefined;
    const r = session(
      () => up,
      (url, o) => {
        if (url.includes("/message/messages"))
          return { data: { children: [], after: null } };
        if (url.includes("/api/compose")) composed = o;
        return { json: { errors: [] } };
      },
    );
    await r.adapter.restore(NO_MODHASH);
    expect(r.gqlCalls().map((c) => c.op)).toEqual(["GetAccount"]);

    up = true;
    await r.adapter.sendMessage({
      to: rid("user", "bob") as JanusId,
      markdown: "hi",
    });
    expect(composed?.auth).toEqual({ modhash: "MH" });
    // Kept: the messages tab needs it too, and asks nothing more for it.
    const asked = meCalls(r).length;
    await expect(r.adapter.getInbox("messages", {})).resolves.toEqual({
      items: [],
      nextCursor: undefined,
    });
    expect(meCalls(r)).toHaveLength(asked);
  });

  it("a PM www reads as signed out goes to oauth, once", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      json: (url) => ({
        json: {
          errors: url.startsWith("https://www.")
            ? [["USER_REQUIRED", "Please log in to do that.", ""]]
            : [],
        },
      }),
    });
    const to = rid("user", "bob") as JanusId;
    await r.adapter.sendMessage({ to, markdown: "hi" });
    expect(r.jsonCalls().map((c) => c.url)).toEqual([
      "https://www.reddit.com/api/compose",
      "https://oauth.reddit.com/api/compose",
    ]);
  });

  it("a PM Reddit wants a captcha for says so to the user", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => ({
        json: { errors: [["BAD_CAPTCHA", "care to try these again?", ""]] },
      }),
    });
    const e = await r.adapter
      .sendMessage({ to: rid("user", "bob") as JanusId, markdown: "hi" })
      .catch((x) => x);
    expect(writeErrorMessage(e, { source: "reddit", action: "message" })).toBe(
      "Reddit wants a captcha for it. Use reddit.com instead.",
    );
    expect(r.jsonCalls()).toHaveLength(2);
  });

  it.each([
    ["is replaced before the first write", true, "MH"],
    ["still serves while JSON is closed", false, "OLD"],
  ])("a modhash kept since sign-in %s", async (_, up, sent) => {
    let composed: RequestOptions | undefined;
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: (url, o) => {
        if (url.includes("/user/me/about"))
          return up ? ME_JSON : new ForbiddenError();
        composed = o;
        return { json: { errors: [] } };
      },
      gql: { GetAccount: GET_ACCOUNT },
    });
    // As a launch does it: the stored identity, then the question.
    const old = { ...NO_MODHASH, modhash: "OLD" };
    r.adapter.restoreOffline(old, redditAccount("me"));
    await r.adapter.confirmSession();
    const to = rid("user", "bob") as JanusId;
    await r.adapter.sendMessage({ to, markdown: "hi" });
    expect(composed?.auth).toEqual({ modhash: sent });

    // And as an account switch does.
    composed = undefined;
    await r.adapter.restore(old);
    await r.adapter.sendMessage({ to, markdown: "hi again" });
    expect(composed!.auth).toEqual({ modhash: sent });
  });

  it("while JSON still refuses, a write doesn't ask it again each time", async () => {
    const r = session(() => false);
    await r.adapter.restore(NO_MODHASH);
    const before = meCalls(r).length;
    for (let i = 0; i < 2; i++)
      await expect(
        r.adapter.sendMessage({
          to: rid("user", "bob") as JanusId,
          markdown: "hi",
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    // One lookup (its three JSON hosts), for both PMs. www wants a modhash,
    // so only oauth is asked, with the session's token.
    expect(meCalls(r).length - before).toBe(3);
    expect(
      r.calls.filter((c) => c.url.includes("/api/compose")).map((c) => c.url),
    ).toEqual(Array(2).fill("https://oauth.reddit.com/api/compose"));

    // Five minutes on, the next one that needs it asks again.
    const later = Date.now() + 5 * 60_000 + 1;
    const clock = jest.spyOn(Date, "now").mockReturnValue(later);
    try {
      await expect(r.adapter.getInbox("messages", {})).rejects.toBeInstanceOf(
        NotAuthenticatedError,
      );
      expect(meCalls(r).length - before).toBe(6);
    } finally {
      clock.mockRestore();
    }
  });

  it("asks a host that refused before: signing in never waits out a cooldown", async () => {
    let up = false;
    const r = gqlAdapter({
      token: "user",
      cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
      json: () => (up ? ME_JSON : new ForbiddenError()),
      gql: { GetAccount: { status: 403, body: "<html>blocked</html>" } },
    });
    for (let i = 0; i < 4; i++)
      await expect(r.adapter.restore(NO_MODHASH)).rejects.toBeTruthy();
    up = true;
    const me = await r.adapter.restore(NO_MODHASH);
    expect(me.username).toBe("me");
    // The guest's own profile reads never refused anything.
    expect(isRouteCooling(rid("user", "__guest__"), "user", "www")).toBe(false);
  });
});

describe("7c. who the session is, inside an account switch's hold", () => {
  // AccountManager runs restore and completeLogin inside the request
  // budget's exclusive hold, which lets through only what the switch
  // itself asks. Its JSON fallbacks and the app API's token and request
  // go out after an await: they must still count as the switch's.
  const ME_ABOUT = {
    kind: "t2",
    data: { name: "me", modhash: "MH", inbox_count: 0 },
  };
  const NO_MODHASH = {
    source: "reddit",
    sessionCookie: "",
    modhash: "",
  } as const;

  const respond = (url: string, status: number, body: unknown) =>
    ({
      ok: status < 400,
      status,
      statusText: "",
      url,
      headers: { get: () => null },
      text: async () =>
        typeof body === "string" ? body : JSON.stringify(body),
      json: async () => body,
    }) as unknown as HttpResponse;

  /** A real transport and budget; JSON's /user/me answers on `meHosts`. */
  function switching(meHosts: string[], appApi = true) {
    const jar = new Map<string, string>([
      ["reddit_session", testJwt({ sub: HARNESS_T2 })],
      ["loid", "000000000guestloid.2.1793207000000.sig"],
      ["csrf_token", "csrf"],
    ]);
    const urls: string[] = [];
    const transport = new RedditTransport(
      {
        delay: async () => {},
        fetchImpl: async (url) => {
          urls.push(url);
          if (url.endsWith("/svc/shreddit/token"))
            return respond(url, 200, { token: harnessToken("user") });
          if (url.includes("gql-fed") && !appApi)
            return respond(url, 403, "<html>blocked</html>");
          if (url.includes("gql-fed"))
            return respond(url, 200, {
              data: {
                identity: { redditor: { id: HARNESS_T2, name: "me" } },
              },
            });
          if (
            url.includes("/user/me/about") &&
            meHosts.includes(new URL(url).host.split(".")[0])
          )
            return respond(url, 200, ME_ABOUT);
          return respond(url, 403, "");
        },
      },
      { maxRetries: 0 },
    );
    const adapter = new RedditAdapter({
      transport,
      webCookie: async (n) => jar.get(n),
      gql: { clearWebCookie: async (n) => void jar.delete(n) },
    });
    return { adapter, transport, urls };
  }

  it("a refused host hands over to the next one", async () => {
    const s = switching(["oauth"], false);
    const lease = await s.transport.budget.acquireExclusive();
    try {
      const me = await lease.run(() => s.adapter.restore(NO_MODHASH));
      expect(me.username).toBe("me");
    } finally {
      lease.release();
    }
    expect(
      s.urls
        .filter((u) => u.includes("/user/me/about"))
        .map((u) => new URL(u).host),
    ).toEqual(["www.reddit.com", "oauth.reddit.com"]);
  });

  it("the app API answers, its token and request included", async () => {
    setReadPreference("gql");
    const s = switching([]);
    const lease = await s.transport.budget.acquireExclusive();
    try {
      const restoring = lease.run(() => s.adapter.restore(NO_MODHASH));
      // Everyone else is still held off while the switch asks.
      await expect(
        s.transport.request("https://www.reddit.com/r/pics/hot.json"),
      ).rejects.toBeInstanceOf(SessionSwitchError);
      const me = await restoring;
      expect(me.username).toBe("me");
    } finally {
      lease.release();
    }
    expect(s.urls.filter((u) => u.includes("gql-fed"))).toHaveLength(1);
    expect(s.urls.some((u) => u.endsWith("/svc/shreddit/token"))).toBe(true);
  });

  it("completeLogin too", async () => {
    const s = switching([]);
    const lease = await s.transport.budget.acquireExclusive();
    try {
      const { account } = await lease.run(() =>
        s.adapter.completeLogin({ mode: "webview", capturedCookie: "ck" }),
      );
      expect(account).toEqual(redditAccount("me"));
    } finally {
      lease.release();
    }
  });
});

describe("8. a retired document", () => {
  it("hands over to the next route, then costs no request at all", async () => {
    const r = gqlAdapter({
      gql: { SubredditFeedSdui: "GetSubredditRules-err-unknown-hash" },
      page: () => listingHtml,
    });
    const page = await r.adapter.getFeed({ communityId: pics }, {});
    expect(page.nextCursor).toMatch(/^p:/);
    expect(r.gqlCalls()).toHaveLength(1);
    const hash8 = gqlOperation("SubredditFeedSdui").hash.slice(0, 8);
    expect(r.events).toContainEqual({
      op: "listing",
      route: "gql",
      outcome: "hash_dead",
      code: `SubredditFeedSdui:${hash8}`,
    });
    // A retired hash isn't held against the route: it isn't a block.
    expect(r.events.some((e) => e.outcome === "blocked")).toBe(false);

    await r.adapter.getFeed({ communityId: pics }, {});
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("an op switched off runs neither itself nor its backup", async () => {
    setGqlOverrides({ off: ["PostComments"] });
    const r = gqlAdapter({
      gql: { PostCommentsAmqx: "PostComments-small-contest-crafted" },
      page: () => "<html></html>",
    });
    await r.adapter.getComments(rid("post", "t3_contest"), {});
    expect(r.gqlCalls()).toEqual([]);
  });
});

describe("9. a background view", () => {
  it("sends the app API's requests at its own priority", async () => {
    const r = gqlAdapter({
      gql: { SubredditFeedSdui: picsFeed, PostsByIds: postsByIdsFor },
    });
    await r.adapter
      .withPriority("background")
      .getFeed({ communityId: pics }, {});
    expect(r.gqlCalls().length).toBeGreaterThan(0);
    // The token's mint is shared by every caller, so it goes out at
    // interactive priority (gql/token.ts); the reads keep the view's.
    const mints = r.calls.filter((c) => c.url.includes("/svc/shreddit/"));
    expect(mints.map((c) => c.priority)).toEqual(["interactive"]);
    const reads = r.calls.filter((c) => !mints.includes(c));
    expect(reads.map((c) => c.priority)).toEqual(reads.map(() => "background"));
  });
});

describe("threads", () => {
  it("a guest's thread is one crafted request, and no JSON", async () => {
    const r = gqlAdapter({
      gql: { PostComments: "PostComments-small-contest-crafted" },
    });
    const page = await r.adapter.getComments(rid("post", "t3_contest"), {});
    expect(page.items.length).toBeGreaterThan(0);
    expect(r.gqlCalls()).toHaveLength(1);
    expect(r.gqlCalls()[0].vars).toMatchObject({
      id: "t3_contest",
      after: CRAFTED_FIRST_PAGE,
    });
    expect(r.jsonCalls()).toEqual([]);
  });

  it("an app API stub loads on the app API even while it cools down", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostComments: "PostComments-big-more-nested" },
    });
    for (let i = 0; i < 3; i++)
      noteRouteBlocked(r.adapter.account.id, "comments", "gql");
    const replies = await r.adapter.loadMoreComments(rid("post", "t3_big"), {
      kind: "reddit-gql",
      cursor: "commenttree:stored",
      missingCount: 4,
      depth: 1,
      parentId: "t1_parent",
    });
    expect(replies.length).toBeGreaterThan(0);
    expect(r.gqlCalls()[0].vars.after).toBe("commenttree:stored");
    expect(r.jsonCalls()).toEqual([]);
  });

  it("a JSON stub for one reply asks the app API about its parent when JSON refuses", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostComments: "PostComments-big-crafted-children" },
    });
    await r.adapter.loadMoreComments(rid("post", "t3_big"), {
      kind: "reddit",
      childIds: ["19rr9v55lzuxx"],
      depth: 2,
      parentId: "t1_parent",
    });
    // www, then oauth; old comes after the app API.
    expect(r.jsonCalls().map((c) => new URL(c.url).host)).toEqual([
      "www.reddit.com",
      "oauth.reddit.com",
    ]);
    expect(r.gqlCalls()[0].vars.after).toBe(craftedChildrenCursor("t1_parent"));
  });

  it("a JSON stub without a parent has no app API route", async () => {
    const r = gqlAdapter({ account: "me" });
    await expect(
      r.adapter.loadMoreComments(rid("post", "t3_big"), {
        kind: "reddit",
        childIds: ["c1"],
        depth: 2,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(r.gqlCalls()).toEqual([]);
  });
});

describe("'App API' first", () => {
  it("a signed-in feed asks the app API before any JSON host", async () => {
    setReadPreference("gql");
    const r = gqlAdapter({
      account: "me",
      json: () => new Error("JSON must not be asked"),
      gql: { SubredditFeedSdui: picsFeed, PostsByIds: postsByIdsFor },
    });
    const page = await r.adapter.getFeed({ communityId: pics }, {});
    expect(page.items.length).toBeGreaterThan(0);
    expect(r.jsonCalls()).toEqual([]);
  });
});

describe("the inbox off reddit.com's notifications page", () => {
  const signedIn = (page: (url: string) => string | Error) =>
    gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => new ForbiddenError(),
      // The app API is asked first, and its backend is down.
      gql: { GetInboxNotificationFeedV2: { status: 503, body: "" } },
      page,
    });

  it("answers when JSON refuses and the app API fails", async () => {
    const r = signedIn(() => notificationsHtml);
    const all = await r.adapter.getInbox("all", {});
    expect(all.items.map((n) => n.kind)).toEqual([
      "commentReply",
      "mention",
      "postReply",
    ]);
    expect(r.gqlCalls()).toHaveLength(1);
    const page = r.calls.find((c) => c.url.includes("notifications-inbox"));
    expect(page?.url).toBe(
      "https://www.reddit.com/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial",
    );
    const replies = await r.adapter.getInbox("replies", {});
    expect(replies.items.map((n) => n.kind)).toEqual([
      "commentReply",
      "postReply",
    ]);
    const mentions = await r.adapter.getInbox("mentions", {});
    expect(mentions.items.map((n) => n.kind)).toEqual(["mention"]);
  });

  it("keeps a reply that also mentions you on the Mentions tab", async () => {
    // The mention row names the reply's own comment: one row on the page.
    const both = notificationsHtml.replace(/t1_men002/g, "t1_rep001");
    const r = signedIn(() => both);
    const mentions = await r.adapter.getInbox("mentions", {});
    expect(mentions.items.map((n) => [n.kind, n.dedupKey])).toEqual([
      ["mention", "t1_rep001"],
    ]);
    const replies = await r.adapter.getInbox("replies", {});
    expect(replies.items.map((n) => n.kind)).toEqual([
      "commentReply",
      "postReply",
    ]);
  });

  it("reads past pages of Reddit's own suggestions, up to 3 more", async () => {
    const next = (n: number) =>
      `<faceplate-partial src="/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial&amp;after=p${n}"></faceplate-partial>`;
    const empty = (n: number) => `<div>suggestions only</div>${next(n)}`;
    const r = signedIn((url) => {
      const at = /after=p(\d)/.exec(url)?.[1];
      if (!at) return empty(1);
      if (at === "1" || at === "2") return empty(Number(at) + 1);
      return notificationsHtml + next(9);
    });
    const page = await r.adapter.getInbox("all", {});
    expect(page.items).toHaveLength(3);
    expect(page.nextCursor).toBe(
      "w:/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial&after=p9",
    );
    const asked = r.calls.filter((c) => c.url.includes("notifications-inbox"));
    expect(asked).toHaveLength(4);

    // Its cursor continues on the page only.
    await r.adapter.getInbox("all", { cursor: page.nextCursor });
    expect(r.calls[r.calls.length - 1].url).toContain("after=p9");
  });

  it("gives up after 3 pages of nothing: the end of the list", async () => {
    const r = signedIn(
      (url) =>
        `<div></div><faceplate-partial src="/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial&amp;after=${url.length}"></faceplate-partial>`,
    );
    const page = await r.adapter.getInbox("all", {});
    expect(page).toEqual({ items: [] });
    expect(r.calls.filter((c) => c.url.includes("notifications"))).toHaveLength(
      4,
    );
  });

  it("lists unread rows, and stops at a page you've read", async () => {
    const next = `<faceplate-partial src="/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial&amp;after=p2"></faceplate-partial>`;
    const read = notificationsHtml.replace(/hoverable selected/g, "hoverable");
    const r = signedIn((url) =>
      url.includes("after=p2") ? read + next : notificationsHtml + next,
    );
    const page = await r.adapter.getInbox("unread", {});
    expect(page.items.map((n) => n.read)).toEqual([false, false]);
    expect(page.nextCursor).toContain("after=p2");
    const older = await r.adapter.getInbox("unread", {
      cursor: page.nextCursor,
    });
    expect(older).toEqual({ items: [] });
  });

  it("counts the page's unread replies and mentions", async () => {
    const r = signedIn(() => notificationsHtml);
    expect(await r.adapter.getUnreadCounts()).toEqual({
      inbox: 2,
      messages: 0,
    });
    expect(await r.adapter.getUnreadCount()).toBe(2);
  });

  it("isn't asked signed out (it's the login page)", async () => {
    const r = gqlAdapter({ page: () => notificationsHtml });
    await expect(r.adapter.getInbox("all", {})).rejects.toBeInstanceOf(
      NotAuthenticatedError,
    );
    expect(r.calls).toEqual([]);
    expect(await r.adapter.getUnreadCount()).toBe(0);
  });

  it("private messages stay JSON's", async () => {
    const r = signedIn(() => notificationsHtml);
    await expect(r.adapter.getInbox("messages", {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(r.calls.some((c) => c.url.includes("notifications"))).toBe(false);
    expect(r.gqlCalls()).toEqual([]);
  });
});

describe("signed in, every JSON host and web page closed", () => {
  const me = rid("user", "me") as JanusId;
  const post = rid("post", "t3_1x65iks") as JanusId;
  /** The post lists' first ids, as SDUI cell groups or comment previews. */
  const saved = {
    savedV3: {
      elements: {
        edges: [{ node: { __typename: "CellGroup", groupId: "t3_1x65iks" } }],
        pageInfo: { endCursor: "opaque", hasNextPage: true },
      },
    },
  };
  const upvoted = (vars: any) => ({
    body: {
      data: {
        identity: {
          upvotedPosts: {
            edges: (
              postsByIdsFor({ ids: [vars.after ? "t3_two" : "t3_one"] })
                .body as any
            ).data.postsInfoByIds.map((node: unknown) => ({ node })),
            pageInfo: { endCursor: "opaque", hasNextPage: !vars.after },
          },
        },
      },
    },
  });

  /** A launch from a jar with nothing but the session in it. */
  const closed = () =>
    gqlAdapter({
      token: "user",
      cookies: {
        reddit_session: testJwt({ sub: HARNESS_T2 }),
        csrf_token: undefined,
        loid: undefined,
      },
      json: () => new ForbiddenError(),
      page: () => new ForbiddenError(),
      gql: {
        GetAccount: {
          body: {
            data: { identity: { redditor: { id: HARNESS_T2, name: "me" } } },
          },
        },
        HomeFeedSdui: "HomeFeedSdui-best-guest",
        PostsByIds: postsByIdsFor,
        PostComments: (vars) =>
          vars.after === CRAFTED_FIRST_PAGE
            ? "PostComments-politics-top-crafted"
            : "PostComments-big-more-nested",
        GetInboxNotificationFeedV2: "GetInboxNotificationFeedV2-synthetic",
        LiveCommentsByIds: "LiveCommentsByIds-spez",
        UserProfile: "UserProfile-spez",
        SubmittedPostsFeedSdui: "SubmittedPostsFeedSdui-spez-new",
        SubmittedComments: "SubmittedComments-spez-new",
        SavedPostsFeedSdui: { body: { data: saved } },
        UpvotedPosts: upvoted,
        UserSubreddits: "UserSubreddits-synthetic",
        MyAuthoredMultireddits: "MyAuthoredMultireddits-synthetic",
        SearchPosts: "SearchPosts-killshot2-relevance",
        SearchPeople: "SearchPeople-spez",
        SearchCommunities: "SearchCommunities-amqx-nsfw",
        SubredditInfoByName: "SubredditInfoByName-pics",
      },
    });

  /** What a person does in a sitting, every read of it. */
  async function sitting(a: RedditAdapter): Promise<void> {
    const home = await a.getFeed({ listingType: "home" }, {});
    expect(home.items.length).toBeGreaterThan(0);
    const more = await a.getFeed(
      { listingType: "home" },
      { cursor: home.nextCursor },
    );
    expect(more.items.length).toBeGreaterThan(0);
    expect((await a.getPost(post)).id).toBe(post);
    const thread = await a.getComments(post, {});
    const stub = thread.items.find((c) => c.loadMore)?.loadMore;
    expect(stub).toMatchObject({ kind: "reddit-gql" });
    expect((await a.loadMoreComments(post, stub!)).length).toBeGreaterThan(0);
    expect((await a.getInbox("all", {})).items.length).toBeGreaterThan(0);
    expect((await a.getUnreadCounts()).inbox).toBeGreaterThan(0);
    expect((await a.getUser(me)).id).toBeTruthy();
    for (const kind of ["overview", "posts", "comments", "saved"] as const)
      expect(
        (await a.getUserContent(me, kind, {})).items.length,
      ).toBeGreaterThan(0);
    const up = await a.getUpvotedPosts({});
    expect((await a.getUpvotedPosts({ cursor: up.nextCursor })).items).toEqual([
      expect.objectContaining({ id: rid("post", "t3_two") }),
    ]);
    expect((await a.getSubscriptions()).length).toBeGreaterThan(0);
    expect((await a.getMultireddits()).length).toBeGreaterThan(0);
    for (const kind of ["posts", "users", "communities"] as const)
      expect((await a.search("cats", kind, {})).items.length).toBeGreaterThan(
        0,
      );
    expect((await a.getCommunity(pics)).name).toBe("pics");
    expect(Object.keys(await a.getCommunityIcons([pics]))).toEqual([pics]);
  }

  it("launch to search, every read has an app API answer", async () => {
    const r = closed();
    const account = await r.adapter.restore({
      source: "reddit",
      sessionCookie: "",
      modhash: "",
    });
    expect(account.username).toBe("me");
    await sitting(r.adapter);
    // Its home feed is the communities joined, never For You.
    const home = r.gqlCalls().find((c) => c.op === "HomeFeedSdui")!;
    expect(home.vars.feedContextInput).toEqual({ homeVariant: "FOLLOWING" });
    // The only web page asked for anything was the front page's cookies.
    expect(
      r.calls
        .filter((c) => !c.op && !/\.json|\/svc\/shreddit\/token/.test(c.url))
        .map((c) => [c.method, c.url]),
    ).toEqual([["HEAD", "https://www.reddit.com/"]]);
  });

  it("closed JSON hosts are soon asked nothing more", async () => {
    const r = closed();
    await r.adapter.restore({
      source: "reddit",
      sessionCookie: "",
      modhash: "",
    });
    // Ten minutes apart, so the modhash lookup's own pause is over each time.
    const start = Date.now();
    const clock = jest.spyOn(Date, "now");
    const asked: number[] = [];
    try {
      for (let i = 0; i < 5; i++) {
        clock.mockReturnValue(start + i * 10 * 60_000);
        const before = r.jsonCalls().length;
        await sitting(r.adapter);
        asked.push(r.jsonCalls().length - before);
      }
    } finally {
      clock.mockRestore();
    }
    // Three refusals a host and kind of read, then none.
    expect(asked[0]).toBeGreaterThan(0);
    expect(asked[4]).toBe(0);
  });
});

describe("markRead dispatches by id", () => {
  it("a notification row: the app API, each of its ids", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => new Error("the classic API must not be asked"),
      gql: { ReadNotificationLoggedIn: ok("readNotificationLoggedIn") },
    });
    await r.adapter.markRead(rid("message", `${UUID_A},${UUID_B}`), true);
    expect(r.gqlCalls().map((c) => c.vars)).toEqual([
      { input: { notificationId: UUID_A } },
      { input: { notificationId: UUID_B } },
    ]);
  });

  it("then reddit.com's own mark when the app API can't", async () => {
    const web: unknown[] = [];
    const r = gqlAdapter({
      account: "me",
      gql: { ReadNotificationLoggedIn: "GetSubredditRules-err-unknown-hash" },
      web: (op, vars) => {
        web.push([op, vars]);
        return JSON.stringify({
          data: { readNotificationLoggedIn: { ok: true } },
        });
      },
    });
    await r.adapter.markRead(rid("message", UUID_A), true);
    expect(web).toEqual([
      [
        "MarkNotificationRead",
        {
          input: { notificationId: UUID_A, groupType: "", groupContentId: "" },
        },
      ],
    ]);
  });

  it("a JSON row's fullname: the classic API only", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => ({ json: {} }),
      gql: { ReadNotificationLoggedIn: ok("readNotificationLoggedIn") },
    });
    await r.adapter.markRead(rid("message", "t1_abc"), true);
    expect(r.gqlCalls()).toEqual([]);
    expect(r.jsonCalls()[0].url).toBe(
      "https://www.reddit.com/api/read_message",
    );
  });

  it("a notification can't be marked unread: nothing is sent", async () => {
    const r = gqlAdapter({ account: "me", modhash: "mh" });
    await expect(
      r.adapter.markRead(rid("message", UUID_A), false),
    ).rejects.toBeInstanceOf(CapabilityError);
    expect(r.calls).toEqual([]);
  });
});

describe("every write has its routes", () => {
  /** Signed in, with Reddit's classic API refusing every write and read. */
  const blocked = (
    gql: Record<string, any>,
    more: Partial<Parameters<typeof gqlAdapter>[0]> = {},
  ) =>
    gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => new ForbiddenError(),
      gql,
      web: () => new Error("the web app must not be asked"),
      ...more,
    });
  const webOk = (root: string) =>
    JSON.stringify({ data: { [root]: { ok: true } } });
  const opsOf = (r: ReturnType<typeof gqlAdapter>) =>
    r.gqlCalls().map((c) => c.op);

  it("a report goes to the app API after the classic API, once", async () => {
    const r = blocked({
      ReportPost: () => {
        throw new NetworkError("Request timed out.");
      },
    });
    const e = await r.adapter
      .reportContent(rid("post", "t3_abc"), "spam")
      .catch((x) => x);
    // A report that may have landed isn't sent again anywhere.
    expect(e).toBeInstanceOf(NetworkError);
    expect(r.gqlCalls()).toEqual([
      expect.objectContaining({
        op: "ReportPost",
        vars: { input: { postId: "t3_abc", siteRule: "OTHER" } },
      }),
    ]);
  });

  it("a subscribe says what the app API did, though Reddit's lists lag", async () => {
    const r = blocked({
      SubredditInfoByName: "SubredditInfoByName-pics",
      UpdateSubredditSubscriptions: "UpdateSubredditSubscriptions-synthetic-ok",
    });
    const community = await r.adapter.setSubscription(pics, true);
    // The read-back says not subscribed; the write's own answer wins.
    expect(community.subscription).toBe("subscribed");
    expect(opsOf(r)).toEqual([
      "SubredditInfoByName",
      "UpdateSubredditSubscriptions",
      // Its cached copy was dropped, so the read-back asked again.
      "SubredditInfoByName",
    ]);
  });

  it("a subscribe that landed isn't failed by its read-back", async () => {
    const r = blocked({
      UserProfile: "UserProfile-spez",
      UpdateProfileFollowState: ok("updateProfileFollowState"),
      // The lookup by name doesn't know profiles.
      SubredditInfoByName: "SubredditInfoByName-nonexistent",
    });
    const id = rid("community", "u_spez");
    const community = await r.adapter.setSubscription(id, true);
    expect(community).toMatchObject({
      id,
      name: "u_spez",
      subscription: "subscribed",
    });
  });

  it("a community the app API can't name goes to www, which goes by name", async () => {
    const asked: string[] = [];
    const r = blocked(
      { SubredditInfoByName: "SubredditInfoByName-nonexistent" },
      {
        json: (url) => {
          asked.push(url);
          return url.includes("/api/subscribe") ? {} : new ForbiddenError();
        },
      },
    );
    const gone = rid("community", "gone");
    expect(await r.adapter.setSubscription(gone, false)).toMatchObject({
      subscription: "none",
    });
    expect(asked[0]).toBe("https://www.reddit.com/api/subscribe");
  });

  it("a report Reddit turns down says so, though the answer is a 200", async () => {
    const r = blocked(
      {},
      {
        json: () => ({
          json: { errors: [["ALREADY_REPORTED", "you already did", "id"]] },
        }),
      },
    );
    await expect(
      r.adapter.reportContent(rid("post", "t3_abc"), "spam"),
    ).rejects.toThrow("Reddit rejected the report: you already did");
    expect(r.gqlCalls()).toEqual([]);
  });

  it("a delete whose form failed on www goes to the app API", async () => {
    const r = blocked(
      { DeletePost: ok("deletePost") },
      { json: () => ({ jquery: [], success: false }) },
    );
    await r.adapter.deleteContent(rid("post", "t3_abc"));
    expect(opsOf(r)).toEqual(["DeletePost"]);
  });

  it("a comment edit is read back through the app API", async () => {
    const r = blocked({
      UpdateComment: ok("updateComment"),
      LiveCommentsByIds: "LiveCommentsByIds-spez",
    });
    const out = await r.adapter.editContent(
      rid("comment", "t1_p1wosm9"),
      "edited",
    );
    expect(out.id).toBe(rid("comment", "t1_p1wosm9"));
    expect(opsOf(r)).toEqual(["UpdateComment", "LiveCommentsByIds"]);
  });

  it("an edit that landed but can't be read back is pending, not failed", async () => {
    const r = blocked({
      UpdatePost: ok("updatePost"),
      PostsByIds: () => {
        throw new NetworkError("Request timed out.");
      },
    });
    const e = await r.adapter
      .editContent(rid("post", "t3_abc"), "edited")
      .catch((x) => x);
    expect(e).toBeInstanceOf(SubmissionPendingError);
    expect(e.message).toBe("Saved. Reddit is slow to show the edit.");
    expect(opsOf(r).filter((op) => op === "UpdatePost")).toHaveLength(1);
  });

  it("a post's NSFW mark goes through the app API, its spoiler through reddit.com", async () => {
    const web: unknown[] = [];
    const r = blocked(
      {
        UpdatePostNsfwState: ok("updatePostNsfwState"),
        PostsByIds: postsByIdsFor,
      },
      {
        web: (op, vars) => {
          web.push([op, vars]);
          return webOk("updatePostSpoilerState");
        },
      },
    );
    await r.adapter.editPost({
      id: rid("post", "t3_1x65iks"),
      nsfw: true,
      spoiler: true,
    });
    expect(r.gqlCalls()[0]).toMatchObject({
      op: "UpdatePostNsfwState",
      vars: { input: { postId: "t3_1x65iks", nsfwState: "NSFW" } },
    });
    expect(web).toEqual([
      [
        "UpdatePostSpoilerState",
        { input: { postId: "t3_1x65iks", spoilerState: "SPOILER" } },
      ],
    ]);
  });

  it("the spoiler's web route is the last one: the classic API goes first", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      // The classic writes answer; the reads are refused.
      json: (url) =>
        url.includes("/api/") ? { json: {} } : new ForbiddenError(),
      gql: { PostsByIds: postsByIdsFor },
      web: () => new Error("the web app must not be asked"),
    });
    await r.adapter.editPost({ id: rid("post", "t3_1x65iks"), spoiler: false });
    expect(r.jsonCalls()[0].url).toBe("https://www.reddit.com/api/unspoiler");
  });

  it("a moderator's NSFW mark has the app API too", async () => {
    const r = blocked({ UpdatePostNsfwState: ok("updatePostNsfwState") });
    await r.adapter.moderate(rid("post", "t3_abc"), {
      kind: "markNsfw",
      nsfw: false,
    });
    expect(r.gqlCalls()[0].vars).toEqual({
      input: { postId: "t3_abc", nsfwState: "NONE" },
    });
  });

  it("a delete goes to the app API before reddit.com", async () => {
    const r = blocked({ DeleteComment: ok("deleteComment") });
    await r.adapter.deleteContent(rid("comment", "t1_abc"));
    expect(r.gqlCalls()[0]).toMatchObject({
      op: "DeleteComment",
      vars: { input: { commentId: "t1_abc" } },
    });
  });

  it("a post through the app API is read back, and a lost flair is reported", async () => {
    const r = blocked({
      CreateSubredditPost: "CreateSubredditPost-synthetic-ok",
      PostsByIds: (vars: { ids: string[] }) => {
        const res = postsByIdsFor(vars) as any;
        res.body.data.postsInfoByIds[0].flair = null;
        return res;
      },
    });
    const post = await r.adapter.submitPost({
      communityId: pics,
      kind: "self",
      title: "t",
      markdown: "b",
      flairId: "tmpl",
    });
    expect(post.id).toBe(rid("post", "t3_1zzzzz"));
    expect(r.gqlCalls()[0].vars.input.flair).toEqual({ id: "tmpl" });
    expect(r.events).toContainEqual(
      expect.objectContaining({
        op: "write:submit",
        route: "gql",
        outcome: "partial_data",
        code: "CreateSubredditPost:flair",
      }),
    );
  });

  it("a post whose flair landed reports nothing", async () => {
    const r = blocked({
      CreateSubredditPost: "CreateSubredditPost-synthetic-ok",
      PostsByIds: postsByIdsFor,
    });
    await r.adapter.submitPost({
      communityId: pics,
      kind: "self",
      title: "t",
      flairId: "tmpl",
    });
    expect(r.events.some((e) => e.outcome === "partial_data")).toBe(false);
  });

  describe("a link or a picture with a body", () => {
    /** Classic /api/submit answers; so does everything else. */
    const open = (
      gql: Record<string, any>,
      submitted: unknown = { json: { errors: [], data: { name: "t3_c" } } },
    ) => {
      const classic: Record<string, any>[] = [];
      const r = gqlAdapter({
        account: "me",
        modhash: "mh",
        json: (url, o) => {
          if (!url.includes("/api/submit")) return new ForbiddenError();
          classic.push(o.body as Record<string, any>);
          return submitted;
        },
        gql,
      });
      return { ...r, classic };
    };
    const link = {
      communityId: pics,
      kind: "link" as const,
      title: "t",
      url: "https://example.com/a",
    };
    /** The new post as it reads back, with this body. */
    const readBack = (markdown: string) => (vars: { ids: string[] }) => {
      const res = postsByIdsFor(vars) as any;
      res.body.data.postsInfoByIds[0].content = { markdown };
      return res;
    };

    it("goes to the app API first, which keeps the body", async () => {
      const r = open({
        CreateSubredditPost: "CreateSubredditPost-synthetic-ok",
        PostsByIds: readBack("Why I'm posting this"),
      });
      const onOmitted = jest.fn();
      await r.adapter.submitPost({
        ...link,
        markdown: "Why I'm posting this",
        onOmitted,
      });
      expect(r.classic).toEqual([]);
      expect(r.gqlCalls()[0].vars.input).toMatchObject({
        link: { url: "https://example.com/a" },
        content: { markdown: "Why I'm posting this" },
      });
      expect(onOmitted).not.toHaveBeenCalled();
    });

    it("without a body, a link still goes to the classic API first", async () => {
      const r = open({ PostsByIds: postsByIdsFor });
      await r.adapter.submitPost(link);
      expect(r.classic).toHaveLength(1);
      expect(r.classic[0].text).toBeUndefined();
      expect(opsOf(r)).toEqual(["PostsByIds"]);
    });

    it("says when the text was lost on the way", async () => {
      // The app API refuses, the classic one posts, and the text is gone.
      const r = open({
        CreateSubredditPost: { status: 403, body: "<html>blocked</html>" },
        PostsByIds: readBack(""),
      });
      const onOmitted = jest.fn();
      const post = await r.adapter.submitPost({
        ...link,
        markdown: "Context",
        onOmitted,
      });
      expect(post.id).toBe(rid("post", "t3_c"));
      expect(r.classic[0].text).toBe("Context");
      expect(onOmitted.mock.calls).toEqual([["body"]]);
    });

    it("a post that can't be read back is posted, not failed", async () => {
      const r = open({ PostsByIds: { status: 403, body: "<html></html>" } });
      const e = await r.adapter.submitPost(link).catch((x) => x);
      expect(e).toBeInstanceOf(SubmissionPendingError);
      expect(r.classic).toHaveLength(1);
    });

    it("a picture is posted by the app API, which names the post at once", async () => {
      const r = open({
        CreateSubredditPost: "CreateSubredditPost-synthetic-ok",
        PostsByIds: postsByIdsFor,
      });
      const post = await r.adapter.submitPost({
        communityId: pics,
        kind: "image",
        title: "t",
        url: "https://s3/k",
      });
      expect(post.id).toBe(rid("post", "t3_1zzzzz"));
      // No look at my newest posts first, and no polling after.
      expect(r.jsonCalls().some((c) => c.url.includes("/submitted"))).toBe(
        false,
      );
    });
  });

  describe("a gallery", () => {
    const gallery = (n: number, mediaId: (i: number) => string | undefined) =>
      Array.from({ length: n }, (_, i) => ({
        url: `https://s3/${i}`,
        mediaId: mediaId(i),
      }));
    const post = (pictures: ReturnType<typeof gallery>) => ({
      communityId: pics,
      kind: "image" as const,
      title: "t",
      url: pictures[0].url,
      gallery: pictures,
    });

    it("is made by the app API and by nothing else", async () => {
      const r = blocked({
        CreateSubredditPost: "CreateSubredditPost-synthetic-ok",
        PostsByIds: postsByIdsFor,
      });
      await r.adapter.submitPost(post(gallery(3, (i) => `m${i}`)));
      expect(r.gqlCalls()[0].vars.input.gallery).toEqual({
        items: [{ mediaId: "m0" }, { mediaId: "m1" }, { mediaId: "m2" }],
      });
      expect(r.jsonCalls().some((c) => c.method === "POST")).toBe(false);
    });

    it("turned down without a reason, says what to do about it", async () => {
      const r = blocked({
        CreateSubredditPost: {
          status: 400,
          body: { errors: [{ message: "Invalid input" }] },
        },
      });
      const e = await r.adapter
        .submitPost(post(gallery(2, (i) => `m${i}`)))
        .catch((x) => x);
      expect(writeErrorMessage(e, { source: "reddit" })).toBe(
        "Reddit turned this gallery down without a reason. Try fewer images, or one.",
      );
      expect(r.jsonCalls().some((c) => c.method === "POST")).toBe(false);
    });

    it("needs every picture's id, and asks nobody without", async () => {
      const r = blocked({});
      await expect(
        r.adapter.submitPost(post(gallery(2, (i) => (i ? undefined : "m0")))),
      ).rejects.toThrow(/added again/);
      expect(r.calls).toEqual([]);
    });
  });

  describe("an image through the app API's lease", () => {
    const image = {
      uri: "file:///a.jpg",
      name: "a.jpg",
      mimeType: "image/jpeg",
    };
    const upload = (status: number, text: string) => {
      const sent: { url: string; fields: [string, unknown][] }[] = [];
      const uploadFetch = async (url: string, init: { body: FormData }) => {
        sent.push({ url, fields: [...(init.body as any).entries()] });
        return { ok: status < 300, status, text: async () => text };
      };
      return { sent, uploadFetch };
    };

    it("posts every field, then the file, and takes S3's Location", async () => {
      const s3 = upload(
        201,
        "<PostResponse><Location>https://reddit-uploaded-media.s3-accelerate.amazonaws.com/rte_images%2Fabc123def456</Location></PostResponse>",
      );
      const r = blocked(
        {
          BatchCreateMediaUploadLease:
            "BatchCreateMediaUploadLease-synthetic-ok",
        },
        { uploadFetch: s3.uploadFetch },
      );
      const out = await r.adapter.uploadImage(image);
      expect(out.url).toBe(
        "https://reddit-uploaded-media.s3-accelerate.amazonaws.com/rte_images%2Fabc123def456",
      );
      // What a gallery names the picture by.
      expect(out.mediaId).toBe("abc123def456");
      const names = s3.sent[0].fields.map(([n]) => n);
      expect(names[names.length - 1]).toBe("file");
      expect(names.slice(0, 2)).toEqual(["acl", "key"]);
      expect(s3.sent[0].url).toBe(
        "https://reddit-uploaded-media.s3-accelerate.amazonaws.com",
      );
    });

    it("without a readable Location, the lease's own URL", async () => {
      const s3 = upload(204, "");
      const r = blocked(
        {
          BatchCreateMediaUploadLease:
            "BatchCreateMediaUploadLease-synthetic-ok",
        },
        { uploadFetch: s3.uploadFetch },
      );
      const out = await r.adapter.uploadImage(image);
      expect(out.url).toBe(
        "https://reddit-uploaded-media.s3-accelerate.amazonaws.com/rte_images/abc123def456",
      );
    });

    it("says why S3 refused", async () => {
      const s3 = upload(
        400,
        "<Error><Code>EntityTooLarge</Code><Message>Your proposed upload exceeds the maximum allowed size</Message></Error>",
      );
      const r = blocked(
        {
          BatchCreateMediaUploadLease:
            "BatchCreateMediaUploadLease-synthetic-ok",
        },
        { uploadFetch: s3.uploadFetch },
      );
      const e = await r.adapter.uploadImage(image).catch((x) => x);
      expect(e).toBeInstanceOf(NetworkError);
      expect(e.message).toBe(
        "Image upload failed (HTTP 400): Your proposed upload exceeds the maximum allowed size",
      );
    });
  });

  it("a block looks the user up, then blocks, through the app API", async () => {
    const r = blocked({
      UserProfile: "UserProfile-spez",
      UpdateRedditorBlockState: ok("updateRedditorBlockState"),
    });
    await r.adapter.blockUser(rid("user", "spez"), true);
    expect(r.gqlCalls()[1]).toMatchObject({
      op: "UpdateRedditorBlockState",
      vars: { redditorId: "t2_1w72", blockState: "BLOCKED" },
    });
    // The profile kept from before the block isn't shown after it.
    await r.adapter.getUser(rid("user", "spez"));
    expect(opsOf(r)).toEqual([
      "UserProfile",
      "UpdateRedditorBlockState",
      "UserProfile",
    ]);
  });

  it("an unblock tells the classic API whose list it is, then tries the app API", async () => {
    let form: any;
    const r = blocked(
      {
        UserProfile: "UserProfile-spez",
        UpdateRedditorBlockState: ok("updateRedditorBlockState"),
      },
      {
        cookies: { reddit_session: testJwt({ sub: HARNESS_T2 }) },
        json: (url: string, o: any) => {
          if (url.includes("/api/unfriend")) form = o?.body;
          return new ForbiddenError();
        },
      },
    );
    await r.adapter.blockUser(rid("user", "spez"), false);
    expect(form).toMatchObject({
      name: "spez",
      type: "enemy",
      container: HARNESS_T2,
    });
    expect(r.gqlCalls().at(-1)).toMatchObject({
      op: "UpdateRedditorBlockState",
      vars: { redditorId: "t2_1w72", blockState: "NONE" },
    });
  });

  it("a lapsed session's block spends nothing on the app API", async () => {
    const r = blocked(
      { UserProfile: "UserProfile-spez" },
      { token: "guest", web: () => new ForbiddenError() },
    );
    await expect(
      r.adapter.blockUser(rid("user", "spez"), true),
    ).rejects.toThrow();
    expect(r.gqlCalls()).toEqual([]);
  });

  it("mark all read goes to the app API before reddit.com", async () => {
    const r = blocked({ MarkInboxAsRead: ok("markInboxAsRead") });
    await r.adapter.markAllRead();
    expect(r.gqlCalls()[0].vars).toEqual({
      input: { types: ["NOTIFICATIONS"] },
    });
  });

  it("a community joins a multireddit through the app API, by its path", async () => {
    const r = blocked({
      SubredditInfoByName: "SubredditInfoByName-pics",
      AddSubredditsToMultireddit: ok("addSubredditsToMultireddit"),
    });
    await r.adapter.addToMultireddit(
      rid("multireddit", "user/me/m/news"),
      pics,
    );
    expect(r.gqlCalls()[1].vars).toEqual({
      input: { multiLabel: "/user/me/m/news/", subredditIds: ["t5_2qh0u"] },
    });
  });

  it("a web page in answer to a removal doesn't pass for one", async () => {
    let web = 0;
    const r = blocked(
      { SubredditInfoByName: "SubredditInfoByName-pics" },
      {
        json: (url) =>
          url.includes("/api/multi/")
            ? "<!DOCTYPE html>"
            : new ForbiddenError(),
        web: () => {
          web++;
          return webOk("deleteSubredditsFromMultireddit");
        },
      },
    );
    const news = rid("multireddit", "user/me/m/news");
    await r.adapter.removeFromMultireddit(news, pics);
    expect(web).toBe(1);
    await expect(r.adapter.deleteMultireddit(news)).rejects.toBeInstanceOf(
      ParseError,
    );
  });

  it("and leaves it through reddit.com, after the classic API", async () => {
    const web: unknown[] = [];
    const r = blocked(
      { SubredditInfoByName: "SubredditInfoByName-pics" },
      {
        web: (op, vars) => {
          web.push([op, vars]);
          return webOk("deleteSubredditsFromMultireddit");
        },
      },
    );
    await r.adapter.removeFromMultireddit(
      rid("multireddit", "user/me/m/news"),
      pics,
    );
    expect(r.jsonCalls()[0]).toMatchObject({
      method: "DELETE",
      url: "https://www.reddit.com/api/multi/user/me/m/news/r/pics",
    });
    expect(web).toEqual([
      [
        "CustomFeedRemoveSubreddits",
        { label: "/user/me/m/news/", subredditIds: ["t5_2qh0u"] },
      ],
    ]);
  });

  it("an opt-in through the app API forgets the community's cached status", async () => {
    const r = blocked({
      SubredditInfoByName: "SubredditInfoByName-quarantined",
      UpdateOptInToQuarantinedSubreddit: ok(
        "updateSubredditQuarantineOptInState",
      ),
    });
    const sub = rid("community", "q") as JanusId;
    await r.adapter.optInToCommunity(sub, "quarantine");
    expect(opsOf(r)).toEqual([
      "SubredditInfoByName",
      "UpdateOptInToQuarantinedSubreddit",
    ]);
    await r.adapter.getCommunity(sub).catch(() => undefined);
    expect(opsOf(r)).toEqual([
      "SubredditInfoByName",
      "UpdateOptInToQuarantinedSubreddit",
      "SubredditInfoByName",
    ]);
  });
});

describe("every other read has an app API route", () => {
  it("communities, rules, icons and trending, signed out", async () => {
    const r = gqlAdapter({
      gql: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetRules: "GetRules-pics",
        ExploreFeedSdui: "ExploreFeedSdui-communities",
      },
    });
    const community = await r.adapter.getCommunity(pics);
    expect(community.name).toBe("pics");
    expect((await r.adapter.getCommunityRules(pics)).length).toBeGreaterThan(0);
    // The icons come back under the ids asked, whatever their case.
    const Pics = rid("community", "Pics") as JanusId;
    const icons = await r.adapter.getCommunityIcons([pics, Pics]);
    expect(Object.keys(icons).sort()).toEqual([Pics, pics].sort());
    expect(icons[pics]).toBe(community.icon ?? null);
    expect((await r.adapter.getTrendingCommunities()).length).toBeGreaterThan(
      0,
    );
    expect(r.jsonCalls()).toEqual([]);
  });

  it("icons past what one app API call asks go back to the caller", async () => {
    const r = gqlAdapter({
      gql: { SubredditInfoByName: "SubredditInfoByName-pics" },
    });
    const ids = Array.from(
      { length: 12 },
      (_, i) => rid("community", `sub${i}`) as JanusId,
    );
    const later: JanusId[] = [];
    const icons = await r.adapter.getCommunityIcons(ids, {
      notAsked: (x) => later.push(...x),
    });
    // One name a request, ten a call: the last two weren't asked at all,
    // so the resolver's next batch asks them rather than marking them.
    expect(Object.keys(icons)).toEqual(ids.slice(0, 10));
    expect(later).toEqual(ids.slice(10));
    expect(r.gqlCalls()).toHaveLength(10);
  });

  it("community search continues its own g: cursor", async () => {
    const r = gqlAdapter({
      gql: {
        SearchCommunities: (vars) =>
          vars.afterCursor
            ? "SearchCommunities-amqx-cats-page2"
            : "SearchCommunities-amqx-nsfw",
      },
    });
    const page = await r.adapter.searchCommunities("cats", {});
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.nextCursor).toBe("g:MjQ=");
    const next = await r.adapter.searchCommunities("cats", {
      cursor: page.nextCursor,
    });
    expect(r.gqlCalls()[1].vars.afterCursor).toBe("MjQ=");
    expect(next.nextCursor).toBe("g:Mjk=");
    expect(r.jsonCalls()).toEqual([]);
  });

  it("a profile and its posts, signed out", async () => {
    const r = gqlAdapter({
      gql: {
        UserProfile: "UserProfile-spez",
        SubmittedPostsFeedSdui: "SubmittedPostsFeedSdui-spez-new",
        PostsByIds: postsByIdsFor,
      },
    });
    const spez = rid("user", "spez") as JanusId;
    expect((await r.adapter.getUser(spez)).username).toBe("spez");
    const posts = await r.adapter.getUserContent(spez, "posts", {});
    expect(posts.items.length).toBeGreaterThan(0);
    expect(r.jsonCalls()).toEqual([]);
  });

  it("an overview cursor (gqo:) is the app API's alone", async () => {
    const r = gqlAdapter({ account: "me", json: () => new ForbiddenError() });
    const e = await r.adapter
      .getUserContent(rid("user", "spez"), "overview", {
        cursor: 'gqo:{"p":"t3_a","c":""}',
      })
      .catch((x) => x);
    // Only the app API can continue it; it has no answer here.
    expect(e).toBeInstanceOf(Error);
    expect(r.jsonCalls()).toEqual([]);
    expect(r.calls.some((c) => c.url.includes("/user/spez/"))).toBe(false);
  });

  it("the account's own lists, signed in", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () => new ForbiddenError(),
      gql: {
        UserSubreddits: "UserSubreddits-synthetic",
        MyAuthoredMultireddits: "MyAuthoredMultireddits-synthetic",
        GetInboxNotificationFeedV2: "GetInboxNotificationFeedV2-synthetic",
        LiveCommentsByIds: "LiveCommentsByIds-mixed",
        PostsByIds: postsByIdsFor,
      },
      page: () => new ForbiddenError(),
    });
    expect((await r.adapter.getSubscriptions()).length).toBeGreaterThan(0);
    expect((await r.adapter.getMultireddits()).length).toBeGreaterThan(0);
    const inbox = await r.adapter.getInbox("all", {});
    expect(inbox.items.length).toBeGreaterThan(0);
    expect((await r.adapter.getUnreadCounts()).messages).toBe(0);
  });

  it("signed out, the subscriptions say to sign in, as they always have", async () => {
    const r = gqlAdapter({
      gql: { UserSubreddits: "UserSubreddits-synthetic" },
    });
    const e = await r.adapter.getSubscriptions().catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(e.message).toBe("This action requires being logged in.");
    expect(r.calls).toEqual([]);
  });

  it("flairs come off the app API, and nobody answering isn't 'none'", async () => {
    const r = gqlAdapter({
      gql: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetPostFlairSettings: "GetPostFlairSettings-pcmasterrace",
        GetPostFlairs: "GetPostFlairs-pics",
      },
    });
    expect((await r.adapter.getPostFlairs(pics)).length).toBeGreaterThan(0);
    // Every host refused: that says nothing about the community's flair.
    const refused = { status: 403, body: "<html>blocked</html>" };
    const none = gqlAdapter({
      account: "me",
      modhash: "mh",
      json: () => new ForbiddenError(),
      gql: { SubredditInfoByName: refused, GetPostFlairSettings: refused },
    });
    await expect(none.adapter.getPostFlairs(pics)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("a community with flair off is 'none' in Reddit's own words", async () => {
    const r = gqlAdapter({
      account: "me",
      modhash: "mh",
      // What the JSON hosts say about it: the same 403 as a block.
      json: () => new ForbiddenError(),
      gql: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetPostFlairSettings: {
          body: {
            data: {
              subredditInfoByName: {
                __typename: "Subreddit",
                postFlairSettings: { isEnabled: false },
              },
            },
          },
        },
      },
    });
    await expect(r.adapter.getPostFlairs(pics)).resolves.toEqual([]);
  });

  it("what a post needs comes from the app API alone", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostComposerCommunity: "PostComposerCommunity-synthetic" },
    });
    await expect(r.adapter.getPostRequirements(pics)).resolves.toMatchObject({
      flairRequired: true,
      maxImages: 10,
    });
    expect(r.jsonCalls()).toEqual([]);
  });
});

describe("the app API's status and capture", () => {
  it("status never carries the token; Retry all hosts forgets it", async () => {
    const r = gqlAdapter({
      gql: { SubredditFeedSdui: picsFeed, PostsByIds: postsByIdsFor },
    });
    await r.adapter.getFeed({ communityId: pics }, {});
    const status = r.adapter.gqlStatus()!;
    expect(status.tokenKind).toBe("guest");
    expect(JSON.stringify(status)).not.toContain(r.jar.get("token_v2")!);
    r.adapter.resetGqlState();
    expect(r.adapter.gqlStatus()!.tokenKind).toBeUndefined();
  });

  it("captures only the signed-in ops, signed in, without the token", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { GetAccount: "GetAccount-guest" },
    });
    const text = await r.adapter.fetchGqlForDiagnostics("GetAccount");
    expect(JSON.parse(text)).toHaveProperty("data");
    expect(text).not.toContain(r.jar.get("token_v2")!);
    await expect(
      r.adapter.fetchGqlForDiagnostics("SubredditFeedSdui"),
    ).rejects.toBeInstanceOf(CapabilityError);
    const guest = gqlAdapter({ gql: { GetAccount: "GetAccount-guest" } });
    await expect(
      guest.adapter.fetchGqlForDiagnostics("GetAccount"),
    ).rejects.toBeInstanceOf(NotAuthenticatedError);
    expect(guest.calls).toEqual([]);
  });

  it("an adapter without the app API has no status and no capture", async () => {
    const adapter = new RedditAdapter({
      transport: { request: async () => ({}) } as never,
    });
    expect(adapter.gqlStatus()).toBeUndefined();
    await expect(
      adapter.fetchGqlForDiagnostics("GetAccount"),
    ).rejects.toBeInstanceOf(CapabilityError);
  });
});

describe("gqlRouteEvent: the app API's telemetry", () => {
  it("names the document, within analytics' 40 characters", () => {
    expect(
      gqlRouteEvent(
        {
          kind: "op",
          op: "SearchPosts",
          outcome: "hash_dead",
          code: "c3d31b88",
        },
        "search",
      ),
    ).toEqual({
      op: "search",
      route: "gql",
      outcome: "hash_dead",
      code: "SearchPosts:c3d31b88",
    });
    // The op's name gives way, never the hash.
    const long = gqlRouteEvent(
      {
        kind: "op",
        op: "UpdateOptInToQuarantinedSubreddit",
        outcome: "hash_dead",
        code: "48f2a98b",
      },
      "write:quarantine",
    );
    expect(long.code).toBe("UpdateOptInToQuarantinedSubredd:48f2a98b");
    expect(long.code!.length).toBeLessThanOrEqual(40);
    // A backup names the document that answered.
    expect(
      gqlRouteEvent(
        {
          kind: "op",
          op: "PostComments",
          outcome: "backup_used",
          code: "PostCommentsAmqx",
        },
        "comments",
      ).code,
    ).toBe("PostCommentsAmqx");
    // An area's own code already names its op.
    expect(
      gqlRouteEvent(
        {
          kind: "op",
          op: "PostComments",
          outcome: "schema_error",
          code: "PostComments:crafted",
        },
        "comments",
      ).code,
    ).toBe("PostComments:crafted");
    expect(
      gqlRouteEvent(
        { kind: "op", op: "SearchPosts", outcome: "upstream_error" },
        "search",
      ).code,
    ).toBe("SearchPosts");
  });

  it("reports token events under the op 'token'", () => {
    expect(
      gqlRouteEvent(
        { kind: "token", outcome: "token_minted", code: "user" },
        "token",
      ),
    ).toEqual({
      op: "token",
      route: "gql",
      outcome: "token_minted",
      code: "user",
    });
  });
});

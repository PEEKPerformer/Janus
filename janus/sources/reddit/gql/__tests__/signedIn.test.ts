import { NotAuthenticatedError } from "../../../../core/errors";
import { communityRoute, rid } from "../../mappers/shared";
import { isPreflight, isRefused, isUpstream } from "../../routeMarks";
import { GqlAuthError, GqlSchemaError } from "../errors";
import { mapGqlMultireddit, multiredditPath } from "../mappers/multireddit";
import { mapGqlSubscriptions } from "../mappers/subscription";
import { __resetGqlRegistryForTests, type GqlOpName } from "../operations";
import {
  gqlAccount,
  gqlAccountPreferences,
  gqlInbox,
  gqlMultireddits,
  gqlSubscriptions,
  gqlUnreadCounts,
  userSubredditsVariables,
} from "../reads/signedIn";
import { fakeGqlCtx, type FakeRoute } from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import {
  ACCOUNT_PREFS_VARIABLES,
  GET_ACCOUNT_VARIABLES,
  USER_SUBREDDITS_VARIABLES,
} from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

/*
 * A guest can't read any of these, so every success body here is synthetic:
 * the `*-synthetic` fixtures (field names from Hydra's and Amqx's code,
 * values invented) and the inline GetAccount answer. Tests that rely on one
 * say "(synthetic)", so a device capture can replace it. The guest answers
 * are live.
 */
const fixture = (name: string) => JSON.parse(loadGqlFixture(name));
const signedIn = (responses: Partial<Record<GqlOpName, FakeRoute>>) =>
  fakeGqlCtx({ account: "me", responses });

/** A lapsed session gets "not signed in", and it went out (not a preflight). */
async function expectSignedOut(p: Promise<unknown>, message?: string) {
  const e: any = await p.catch((x) => x);
  expect(e).toBeInstanceOf(NotAuthenticatedError);
  expect(e).toBeInstanceOf(GqlAuthError);
  expect(isRefused(e)).toBe(true);
  expect(isPreflight(e)).toBe(false);
  if (message) expect(e.message).toBe(message);
}

describe("guests", () => {
  it("are refused every identity op before anything is sent", async () => {
    const ctx = fakeGqlCtx({
      account: "guest",
      responses: {
        UserSubreddits: "UserSubreddits-synthetic",
        MyAuthoredMultireddits: "MyAuthoredMultireddits-synthetic",
        GetInboxNotificationFeedV2: "GetInboxNotificationFeedV2-synthetic",
        GetAccountPreferences: "GetAccountPreferences-synthetic",
      },
    });
    const reads: (() => Promise<unknown>)[] = [
      () => gqlSubscriptions(ctx),
      () => gqlMultireddits(ctx),
      () => gqlInbox(ctx, "all", {}),
      () => gqlUnreadCounts(ctx),
      () => gqlAccountPreferences(ctx),
    ];
    for (const read of reads) {
      const e = await read().catch((x) => x);
      expect(e).toBeInstanceOf(GqlAuthError);
      expect(isPreflight(e)).toBe(true);
    }
    expect(ctx.calls).toEqual([]);
  });

  it("may still ask who the session is, which restore does as the guest", async () => {
    const ctx = fakeGqlCtx({
      account: "guest",
      responses: { GetAccount: "GetAccount-guest" },
    });
    await expectSignedOut(gqlAccount(ctx));
    expect(ctx.calls).toHaveLength(1);
  });
});

describe("gqlAccount", () => {
  const me = (redditor: unknown): FakeRoute => ({
    body: { data: { identity: { redditor } } },
  });

  it("reads the session's account (synthetic)", async () => {
    const ctx = fakeGqlCtx({
      account: "guest",
      responses: { GetAccount: me({ id: "t2_abc123", name: "someone" }) },
    });
    expect(await gqlAccount(ctx)).toEqual({
      username: "someone",
      isLoggedIn: true,
      accountId: "t2_abc123",
    });
    expect(ctx.calls).toEqual([
      { op: "GetAccount", vars: GET_ACCOUNT_VARIABLES },
    ]);
  });

  it("says the session expired when Reddit has no identity for it", async () => {
    const ctx = signedIn({ GetAccount: "GetAccount-guest" });
    await expectSignedOut(gqlAccount(ctx), "Your Reddit session expired.");
    const lapsed = signedIn({ GetAccount: { status: 401, body: "" } });
    await expectSignedOut(gqlAccount(lapsed), "Your Reddit session expired.");
  });

  it("says when the account is locked or suspended (synthetic)", async () => {
    const answer = async (flags: object) => {
      const ctx = signedIn({
        GetAccount: {
          body: {
            data: {
              identity: {
                redditor: { id: "t2_abc123", name: "someone" },
                ...flags,
              },
            },
          },
        },
      });
      const { username, restriction } = await gqlAccount(ctx);
      // Whatever it says, this is still who is signed in.
      expect(username).toBe("someone");
      return restriction;
    };
    expect(await answer({ isSuspended: false })).toBeUndefined();
    // A lock comes with isSuspended too; the lock is what can be fixed.
    expect(
      await answer({ isForcePasswordReset: true, isSuspended: true }),
    ).toEqual({ kind: "locked" });
    expect(
      await answer({
        isSuspended: true,
        suspensionExpiresAt: "2027-01-03T00:00:00.000000+0000",
      }),
    ).toEqual({ kind: "suspended", until: Date.UTC(2027, 0, 3) });
    expect(
      await answer({ isSuspended: true, suspensionExpiresAt: null }),
    ).toEqual({ kind: "suspended" });
  });

  it("a field beside the account asking for more doesn't end the session (synthetic)", async () => {
    const ctx = signedIn({
      GetAccount: {
        body: {
          data: {
            identity: {
              redditor: { id: "t2_abc123", name: "someone" },
              premium: null,
            },
          },
          errors: [
            {
              message: "Authentication required",
              path: ["identity", "premium"],
              extensions: { code: "NOT_AUTHENTICATED" },
            },
          ],
        },
      },
    });
    expect((await gqlAccount(ctx)).username).toBe("someone");
  });

  it("won't take an identity without an account name (synthetic)", async () => {
    for (const redditor of [null, { id: "t2_abc123" }]) {
      const ctx = signedIn({ GetAccount: me(redditor) });
      await expect(gqlAccount(ctx)).rejects.toBeInstanceOf(GqlSchemaError);
    }
  });
});

describe("gqlAccountPreferences", () => {
  it("reads the NSFW preferences (synthetic)", async () => {
    const ctx = signedIn({
      GetAccountPreferences: "GetAccountPreferences-synthetic",
    });
    expect(await gqlAccountPreferences(ctx)).toEqual({
      nsfwContentShown: false,
      nsfwSearchEnabled: false,
      nsfwMediaBlocked: true,
    });
    expect(ctx.calls).toEqual([
      { op: "GetAccountPreferences", vars: ACCOUNT_PREFS_VARIABLES },
    ]);
  });

  it("reads a null identity as signed out, not as no preferences", async () => {
    // The registry leaves this op's null root to the read.
    const ctx = signedIn({
      GetAccountPreferences: "GetAccountPreferences-guest",
    });
    await expectSignedOut(gqlAccountPreferences(ctx));
  });
});

describe("mapGqlSubscriptions (synthetic)", () => {
  const identity = fixture("UserSubreddits-synthetic").data.identity;

  it("lists subscriptions and followed users by name, without unavailable ones", () => {
    const rows = mapGqlSubscriptions(identity);
    // bannedsub is an UnavailableSubreddit; MyTinySub is only moderated.
    expect(rows.map((c) => c.name)).toEqual(["AskReddit", "pics", "u_spez"]);
    expect(rows.map((c) => c.icon)).toEqual([
      "https://b.thumbs.redditmedia.com/askreddit_icon.png",
      "https://styles.redditmedia.com/t5_2qh0u/styles/communityIcon_tijjpyw1qe201.png",
      "https://styles.redditmedia.com/t5_6l4z3/styles/profileIcon_x.png",
    ]);
  });

  it("makes thin rows, with defaults where Reddit sends nothing", () => {
    const pics = mapGqlSubscriptions(identity).find((c) => c.name === "pics");
    expect(pics).toEqual({
      id: rid("community", "pics"),
      dedupKey: "t5_2qh0u",
      source: "reddit",
      instance: "www.reddit.com",
      name: "pics",
      handle: "r/pics",
      title: undefined,
      icon: "https://styles.redditmedia.com/t5_2qh0u/styles/communityIcon_tijjpyw1qe201.png",
      subscriberCount: 0,
      subscription: "subscribed",
      isNSFW: false,
      isModerator: false,
      postingRestrictedToMods: false,
      permalinkRoute: communityRoute("pics"),
      ext: { source: "reddit" },
    });
    const spez = mapGqlSubscriptions(identity).find((c) => c.name === "u_spez");
    // A profile is a u_<name> community, as the JSON route lists it.
    expect(spez).toMatchObject({
      id: rid("community", "u_spez"),
      dedupKey: "t5_6l4z3",
      handle: "r/u_spez",
    });
  });

  it("takes the count, NSFW flag and title when Reddit sends them", () => {
    const [row] = mapGqlSubscriptions({
      subscribedSubredditInfos: {
        edges: [
          {
            node: {
              __typename: "Subreddit",
              id: "t5_x",
              name: "x",
              title: "Ex",
              subscribersCount: 1234.0,
              isNsfw: true,
            },
          },
        ],
      },
    });
    expect(row).toMatchObject({
      title: "Ex",
      subscriberCount: 1234,
      isNSFW: true,
    });
  });

  it("marks the ones the account moderates", () => {
    const rows = mapGqlSubscriptions({
      ...identity,
      redditor: {
        moderatedSubreddits: {
          edges: [
            { node: { __typename: "Subreddit", id: "t5_2qh0u", name: "PICS" } },
          ],
        },
      },
    });
    expect(rows.filter((c) => c.isModerator).map((c) => c.name)).toEqual([
      "pics",
    ]);
  });
});

describe("gqlSubscriptions (synthetic)", () => {
  it("asks for every list the way the app does", async () => {
    const ctx = signedIn({ UserSubreddits: "UserSubreddits-synthetic" });
    const rows = await gqlSubscriptions(ctx);
    expect(ctx.calls).toEqual([
      { op: "UserSubreddits", vars: USER_SUBREDDITS_VARIABLES },
    ]);
    expect(rows.map((c) => c.name)).toEqual(["AskReddit", "pics", "u_spez"]);
  });

  it("pages each list on its own until it ends", async () => {
    const sub = (name: string) => ({
      node: { __typename: "Subreddit", id: `t5_${name}`, name },
    });
    const ctx = signedIn({
      UserSubreddits: (_vars, n) => ({
        body: {
          data: {
            identity:
              n === 0
                ? {
                    subscribedSubredditInfos: {
                      edges: [sub("b")],
                      pageInfo: { hasNextPage: true, endCursor: "s1" },
                    },
                    redditor: {
                      moderatedSubreddits: {
                        edges: [sub("a")],
                        pageInfo: { hasNextPage: false, endCursor: null },
                      },
                    },
                    followedRedditorsInfo: {
                      edges: [],
                      pageInfo: { hasNextPage: false },
                    },
                  }
                : {
                    subscribedSubredditInfos: {
                      edges: [sub("a")],
                      pageInfo: { hasNextPage: false, endCursor: "s2" },
                    },
                  },
          },
        },
      }),
    });
    const rows = await gqlSubscriptions(ctx);
    expect(ctx.calls.map((c) => c.vars)).toEqual([
      USER_SUBREDDITS_VARIABLES,
      {
        ...USER_SUBREDDITS_VARIABLES,
        fetchSubscribed: true,
        subscribedAfter: "s1",
        fetchFollowed: false,
        followedAfter: null,
        fetchModerated: false,
        moderatedAfter: null,
      },
    ]);
    expect(rows.map((c) => [c.name, c.isModerator])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });

  it("sends the app's variables on the first page, exactly", () => {
    expect(
      userSubredditsVariables({
        subscribed: null,
        moderated: null,
        followed: null,
      }),
    ).toEqual({
      fetchSubscribed: true,
      subscribedAfter: null,
      fetchFollowed: true,
      followedAfter: null,
      fetchModerated: true,
      moderatedAfter: null,
      limit: 5000,
      includeRedditHandleInfo: false,
      includeVerificationStatus: false,
    });
  });

  it("reads a null identity as signed out, not as no subscriptions", async () => {
    const ctx = signedIn({ UserSubreddits: "UserSubreddits-guest" });
    await expectSignedOut(gqlSubscriptions(ctx));
  });

  it("a list Reddit failed to load is never an empty one (synthetic)", async () => {
    const failed = (list: string, rest: object = {}) => ({
      body: {
        data: { identity: { [list]: null, ...rest } },
        errors: [
          {
            message: "internal error",
            path: ["identity", list],
            extensions: { code: 0 },
          },
        ],
      },
    });
    const { subscribedSubredditInfos } = fixture("UserSubreddits-synthetic")
      .data.identity;
    const e = await gqlSubscriptions(
      signedIn({ UserSubreddits: failed("subscribedSubredditInfos") }),
    ).catch((x) => x);
    expect(isUpstream(e)).toBe(true);
    const m = await gqlMultireddits(
      signedIn({ MyAuthoredMultireddits: failed("authoredMultireddits") }),
    ).catch((x) => x);
    expect(isUpstream(m)).toBe(true);
    // The followed users are an extra: without them, the subscriptions.
    const rows = await gqlSubscriptions(
      signedIn({
        UserSubreddits: failed("followedRedditorsInfo", {
          subscribedSubredditInfos,
        }),
      }),
    );
    expect(rows.map((c) => c.name)).toEqual(["AskReddit", "pics"]);
  });
});

describe("multireddits", () => {
  it("normalises a multireddit's path the way the JSON route does", () => {
    for (const raw of [
      "/user/me/m/news/",
      "user/me/m/news",
      "//user/me/m/news//",
      "https://www.reddit.com/user/me/m/news/?sort=new",
    ])
      expect(multiredditPath(raw)).toBe("user/me/m/news");
    expect(multiredditPath(undefined)).toBe("");
  });

  it("maps a multireddit like /api/multi/mine (synthetic)", () => {
    const node = fixture("MyAuthoredMultireddits-synthetic").data.identity
      .authoredMultireddits.edges[0].node;
    expect(mapGqlMultireddit(node)).toEqual({
      id: rid("multireddit", "user/me/m/news"),
      dedupKey: "user/me/m/news",
      source: "reddit",
      instance: "www.reddit.com",
      name: "News",
      // By name, a profile as u_<name>, with the icons gql sends.
      communities: [
        {
          id: rid("community", "news"),
          name: "news",
          handle: "r/news",
          icon: undefined,
        },
        {
          id: rid("community", "u_spez"),
          name: "u_spez",
          handle: "r/u_spez",
          icon: undefined,
        },
        {
          id: rid("community", "worldnews"),
          name: "worldnews",
          handle: "r/worldnews",
          icon: "https://styles.redditmedia.com/t5_2qh13/styles/communityIcon_x.png",
        },
      ],
      permalinkRoute: {
        source: "reddit",
        instance: "www.reddit.com",
        kind: "multireddit",
        params: { path: "user/me/m/news" },
      },
    });
    expect(mapGqlMultireddit({ path: "/user/me/m/x/" }).name).toBe(
      "multireddit",
    );
  });

  it("lists the account's own multireddits (synthetic)", async () => {
    const ctx = signedIn({
      MyAuthoredMultireddits: "MyAuthoredMultireddits-synthetic",
    });
    const multis = await gqlMultireddits(ctx);
    expect(ctx.calls).toEqual([
      {
        op: "MyAuthoredMultireddits",
        vars: { withSubreddits: true, after: null },
      },
    ]);
    expect(multis.map((m) => [m.name, m.communities.length])).toEqual([
      ["News", 3],
      ["Empty feed", 0],
    ]);
  });

  it("pages on, and skips a multireddit with no path", async () => {
    const multi = (path?: string) => ({ node: { name: "m", path } });
    const ctx = signedIn({
      MyAuthoredMultireddits: (_vars, n) => ({
        body: {
          data: {
            identity: {
              authoredMultireddits:
                n === 0
                  ? {
                      edges: [multi("/user/me/m/a/"), multi()],
                      pageInfo: { hasNextPage: true, endCursor: "m1" },
                    }
                  : {
                      edges: [multi("/user/me/m/b/")],
                      pageInfo: { hasNextPage: false, endCursor: "m2" },
                    },
            },
          },
        },
      }),
    });
    const multis = await gqlMultireddits(ctx);
    expect(ctx.calls.map((c) => c.vars.after)).toEqual([null, "m1"]);
    expect(multis.map((m) => m.dedupKey)).toEqual([
      "user/me/m/a",
      "user/me/m/b",
    ]);
  });

  it("reads a null identity as signed out, not as no multireddits", async () => {
    const ctx = signedIn({
      MyAuthoredMultireddits: "MyAuthoredMultireddits-guest",
    });
    await expectSignedOut(gqlMultireddits(ctx));
  });
});

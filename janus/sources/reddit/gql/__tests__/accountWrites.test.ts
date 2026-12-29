import {
  ForbiddenError,
  NotAuthenticatedError,
  NotFoundError,
} from "../../../../core/errors";
import { rid } from "../../mappers/shared";
import { isFinal, isPreflight, isRefused } from "../../routeMarks";
import { GqlAuthError, GqlSchemaError } from "../errors";
import { __resetGqlRegistryForTests } from "../operations";
import { WRITE_OPS } from "../ops/writes";
import { gqlSubredditInfo } from "../reads/lookup";
import {
  fakeGqlCtx,
  type FakeResponse,
  type FakeRoute,
} from "../testing/fakeCtx";
import * as account from "../writes/account";
import {
  gqlAddToMulti,
  gqlBlock,
  gqlMarkAllRead,
  gqlMarkRead,
  gqlOptIn,
  gqlSubscribe,
} from "../writes/account";
import { SUBREDDIT_INFO_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

type Ctx = ReturnType<typeof fakeGqlCtx>;

const ok = (root: string, extra: object = {}): FakeResponse => ({
  body: { data: { [root]: { ok: true, errors: null, ...extra } } },
});

const UUID_A = "6c0f8a4e-1d2b-4c3a-9e5f-0a1b2c3d4e5f";
const UUID_B = "0f9e8d7c-6b5a-4c3d-8e2f-1a2b3c4d5e6f";

/**
 * What Reddit would answer each write and lookup. Subscribe and block
 * answer a guest token exactly this, `ok` while doing nothing.
 */
const wouldBe = {
  SubredditInfoByName: "SubredditInfoByName-pics",
  UserProfile: "UserProfile-spez",
  UpdateSubredditSubscriptions: "UpdateSubredditSubscriptions-guest-silent-ok",
  UpdateRedditorBlockState: "UpdateRedditorBlockState-guest-silent-ok",
  ReadNotificationLoggedIn: ok("readNotificationLoggedIn"),
  MarkInboxAsRead: ok("markInboxAsRead"),
  AddSubredditsToMultireddit: ok("addSubredditsToMultireddit"),
  UpdateOptInToQuarantinedSubreddit: ok("updateSubredditQuarantineOptInState"),
  UpdateOptInToGatedSubreddit: ok("optInToGatedSubreddit"),
} as const;

const isWrite = (op: string) => op in WRITE_OPS;

describe("a guest", () => {
  const writes: Record<keyof typeof account, (ctx: Ctx) => Promise<unknown>> = {
    gqlSubscribe: (ctx) => gqlSubscribe(ctx, "pics", true),
    gqlBlock: (ctx) => gqlBlock(ctx, "spez", true),
    gqlMarkRead: (ctx) => gqlMarkRead(ctx, [UUID_A]),
    gqlMarkAllRead: (ctx) => gqlMarkAllRead(ctx),
    gqlAddToMulti: (ctx) => gqlAddToMulti(ctx, "user/me/m/news", "pics"),
    gqlOptIn: (ctx) => gqlOptIn(ctx, "pics", "quarantine"),
  };
  const gated = (ctx: Ctx) => gqlOptIn(ctx, "pics", "gated");
  const all = [...Object.entries(writes), ["gqlOptIn(gated)", gated] as const];

  it("sends nothing at all, and is told to sign in", async () => {
    for (const [name, write] of all) {
      const ctx = fakeGqlCtx({ responses: wouldBe, account: "guest" });
      const e = await write(ctx).catch((x) => x);
      expect([name, e]).toEqual([name, expect.any(NotAuthenticatedError)]);
      expect([name, isPreflight(e)]).toEqual([name, true]);
      // Not even the id lookup a write starts with.
      expect([name, ctx.calls]).toEqual([name, []]);
    }
  });

  it("sends nothing on a signed-in account whose web session lapsed", async () => {
    for (const [name, write] of all) {
      const ctx = fakeGqlCtx({
        responses: wouldBe,
        account: "me",
        tokenKind: "guest",
      });
      const e = await write(ctx).catch((x) => x);
      expect([name, e]).toEqual([name, expect.any(NotAuthenticatedError)]);
      expect([name, isPreflight(e)]).toEqual([name, true]);
      // ctx.assertSignedIn comes before the id lookup a write starts with.
      expect([name, ctx.calls]).toEqual([name, []]);
    }
  });

  it("is the only thing stopping them, but for subscribe's missing community", async () => {
    for (const [name, write] of all) {
      const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
      const result = await write(ctx).then(
        () => "ok",
        (e) => e,
      );
      // The guest answer names no community: Reddit changed nothing.
      const expected =
        name === "gqlSubscribe" ? expect.any(NotFoundError) : "ok";
      expect([name, result]).toEqual([name, expected]);
      expect([name, ctx.calls.filter((c) => isWrite(c.op)).length]).toEqual([
        name,
        1,
      ]);
    }
  });

  it("covers every write in the module", () => {
    const exported = Object.entries(account)
      .filter(([, v]) => typeof v === "function")
      .map(([k]) => k);
    expect(exported.sort()).toEqual(Object.keys(writes).sort());
  });
});

describe("gqlSubscribe", () => {
  const signedIn = (answer: FakeRoute, info = "SubredditInfoByName-pics") =>
    fakeGqlCtx({
      responses: {
        SubredditInfoByName: info,
        UpdateSubredditSubscriptions: answer,
      },
      account: "me",
    });

  it("subscribes by the community's t5 id and takes the new state", async () => {
    const ctx = signedIn("UpdateSubredditSubscriptions-synthetic-ok");
    // The answer's `isSubscribed` is from before the change.
    expect(await gqlSubscribe(ctx, "pics", true)).toEqual({ subscribed: true });
    expect(ctx.calls).toEqual([
      {
        op: "SubredditInfoByName",
        vars: { ...SUBREDDIT_INFO_VARIABLES, subredditName: "pics" },
      },
      {
        op: "UpdateSubredditSubscriptions",
        vars: {
          input: {
            inputs: [{ subredditId: "t5_2qh0u", subscribeState: "SUBSCRIBED" }],
          },
        },
      },
    ]);
  });

  /** An answer for one community, with `state` as given. */
  const answer = (state?: string) =>
    ok("updateSubredditSubscriptions", {
      payloads: [
        { ok: true, subreddit: { id: "t5_2qh0u", name: "pics" }, state },
      ],
    });

  it("unsubscribes, and goes by Reddit's state over the one asked for", async () => {
    const ctx = signedIn(answer("NONE"));
    expect(await gqlSubscribe(ctx, "pics", false)).toEqual({
      subscribed: false,
    });
    expect(ctx.calls[1].vars.input.inputs[0].subscribeState).toBe("NONE");
    expect(await gqlSubscribe(signedIn(answer("NONE")), "pics", true)).toEqual({
      subscribed: false,
    });
    expect(await gqlSubscribe(signedIn(answer()), "pics", true)).toEqual({
      subscribed: true,
    });
  });

  it("takes an ok with no community as nothing done, finally", async () => {
    const ctx = signedIn("UpdateSubredditSubscriptions-guest-silent-ok");
    const e = await gqlSubscribe(ctx, "pics", true).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(isFinal(e)).toBe(true);
    const notOk = signedIn(
      ok("updateSubredditSubscriptions", {
        payloads: [{ ok: false, subreddit: { id: "t5_2qh0u" } }],
      }),
    );
    expect(
      isFinal(await gqlSubscribe(notOk, "pics", true).catch((x) => x)),
    ).toBe(true);
  });

  it("goes by the ok alone when no payload comes with it, as Hydra does", async () => {
    for (const extra of [{}, { payloads: null }, { payloads: [] }])
      expect(
        await gqlSubscribe(
          signedIn(ok("updateSubredditSubscriptions", extra)),
          "pics",
          true,
        ),
      ).toEqual({ subscribed: true });
  });

  it("leaves a community that has been banned or made private since", async () => {
    const ctx = signedIn(answer("NONE"), "SubredditInfoByName-banned");
    expect(await gqlSubscribe(ctx, "fatpeoplehate", false)).toEqual({
      subscribed: false,
    });
    expect(ctx.calls[1].vars.input.inputs).toEqual([
      { subredditId: "t5_2x9xz", subscribeState: "NONE" },
    ]);
  });

  it("follows and unfollows a profile by its account's t2 id", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        UserProfile: "UserProfile-spez",
        UpdateProfileFollowState: ok("updateProfileFollowState"),
      },
      account: "me",
    });
    expect(await gqlSubscribe(ctx, "u_spez", true)).toEqual({
      subscribed: true,
    });
    expect(await gqlSubscribe(ctx, "u_spez", false)).toEqual({
      subscribed: false,
    });
    expect(ctx.calls.slice(1)).toEqual([
      {
        op: "UpdateProfileFollowState",
        vars: { input: { accountId: "t2_1w72", state: "FOLLOWED" } },
      },
      {
        op: "UpdateProfileFollowState",
        vars: { input: { accountId: "t2_1w72", state: "NONE" } },
      },
    ]);
  });

  it("lets the classic API try a name it has no id for", async () => {
    const gone = signedIn(answer(), "SubredditInfoByName-nonexistent");
    expect(
      isRefused(await gqlSubscribe(gone, "x", false).catch((x) => x)),
    ).toBe(true);
    const suspended = fakeGqlCtx({
      responses: { UserProfile: "UserProfile-suspended" },
      account: "me",
    });
    expect(
      isRefused(await gqlSubscribe(suspended, "u_x", false).catch((x) => x)),
    ).toBe(true);
  });

  it("sends no write for a community that can't be joined", async () => {
    for (const [info, error] of [
      ["SubredditInfoByName-nonexistent", NotFoundError],
      ["SubredditInfoByName-banned", NotFoundError],
      ["SubredditInfoByName-lounge", ForbiddenError],
    ] as const) {
      const ctx = signedIn(answer("SUBSCRIBED"), info);
      const e = await gqlSubscribe(ctx, "x", true).catch((x) => x);
      expect([info, e]).toEqual([info, expect.any(error)]);
      expect(ctx.calls.map((c) => c.op)).toEqual(["SubredditInfoByName"]);
    }
  });
});

describe("gqlBlock", () => {
  it("blocks and unblocks by t2 id, with the fields at the top level", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlBlock(ctx, "spez", true);
    await gqlBlock(ctx, "spez", false);
    expect(ctx.calls).toEqual([
      {
        op: "UserProfile",
        vars: { name: "spez", includePremiumAvatarTreatment: false },
      },
      {
        op: "UpdateRedditorBlockState",
        vars: { redditorId: "t2_1w72", blockState: "BLOCKED" },
      },
      // The profile is kept a minute: no second lookup.
      {
        op: "UpdateRedditorBlockState",
        vars: { redditorId: "t2_1w72", blockState: "NONE" },
      },
    ]);
  });

  it("sends no write for an account that isn't active", async () => {
    for (const profile of [
      "UserProfile-suspended",
      "UserProfile-deleted",
      "UserProfile-nonexistent",
    ]) {
      const ctx = fakeGqlCtx({
        responses: { ...wouldBe, UserProfile: profile },
        account: "me",
      });
      const e = await gqlBlock(ctx, "someone", true).catch((x) => x);
      expect([profile, e]).toEqual([profile, expect.any(NotFoundError)]);
      expect(ctx.calls.map((c) => c.op)).toEqual(["UserProfile"]);
    }
  });

  it("passes on Reddit's no (as when re-blocking within a day of an unblock)", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        ...wouldBe,
        UpdateRedditorBlockState: {
          body: { data: { updateRedditorBlockState: { ok: false } } },
        },
      },
      account: "me",
    });
    const e = await gqlBlock(ctx, "spez", true).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(isFinal(e)).toBe(true);
  });
});

describe("gqlMarkRead", () => {
  it("marks each notification with a call of its own, and remembers it", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlMarkRead(ctx, [UUID_A, ` ${UUID_B} `, UUID_A, ""]);
    expect(ctx.calls).toEqual([
      {
        op: "ReadNotificationLoggedIn",
        vars: { input: { notificationId: UUID_A } },
      },
      {
        op: "ReadNotificationLoggedIn",
        vars: { input: { notificationId: UUID_B } },
      },
    ]);
    expect([...ctx.cache.inboxRead]).toEqual([UUID_A, UUID_B]);
  });

  it("remembers only what Reddit marked", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        ReadNotificationLoggedIn: (_vars, n) =>
          n === 0
            ? ok("readNotificationLoggedIn")
            : { body: { data: { readNotificationLoggedIn: { ok: false } } } },
      },
      account: "me",
    });
    const e = await gqlMarkRead(ctx, [UUID_A, UUID_B]).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect([...ctx.cache.inboxRead]).toEqual([UUID_A]);
  });

  it("reads 'user not logged in' as a lapsed session", async () => {
    const ctx = fakeGqlCtx({
      responses: { ReadNotificationLoggedIn: "ReadNotificationLoggedIn-guest" },
      account: "me",
    });
    const e = await gqlMarkRead(ctx, [UUID_A]).catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isRefused(e)).toBe(true);
    expect(ctx.cache.inboxRead.size).toBe(0);
  });

  it("sends nothing for no ids", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlMarkRead(ctx, []);
    expect(ctx.calls).toEqual([]);
  });
});

describe("gqlMarkAllRead", () => {
  it("marks the notifications read and remembers when", async () => {
    const ctx = { ...fakeGqlCtx({ responses: wouldBe, account: "me" }) };
    ctx.now = () => 1_700_000_000_000;
    await gqlMarkAllRead(ctx);
    expect(ctx.calls).toEqual([
      {
        op: "MarkInboxAsRead",
        vars: { input: { types: ["NOTIFICATIONS"] } },
      },
    ]);
    expect(ctx.cache.inboxAllReadAt).toBe(1_700_000_000_000);
  });

  it("keeps no mark when the router refused it", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        MarkInboxAsRead: { file: "MarkInboxAsRead-invalid-type", status: 400 },
      },
      account: "me",
    });
    const e = await gqlMarkAllRead(ctx).catch((x) => x);
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(isRefused(e)).toBe(true);
    expect(ctx.cache.inboxAllReadAt).toBeUndefined();
  });

  it("keeps no mark for an account switched away from during the call", async () => {
    const base = fakeGqlCtx({ responses: wouldBe, account: "me" });
    const me = base.account();
    let asked = 0;
    const ctx = {
      ...base,
      account: () => (asked++ === 0 ? me : { ...me, id: rid("user", "other") }),
    };
    await gqlMarkAllRead(ctx);
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.cache.inboxAllReadAt).toBeUndefined();
  });
});

describe("gqlAddToMulti", () => {
  it("names the multireddit by its path with both slashes", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlAddToMulti(ctx, "user/me/m/news", "pics");
    await gqlAddToMulti(ctx, "/user/me/m/news/", "pics");
    const adds = ctx.calls.filter((c) => isWrite(c.op));
    expect(adds).toEqual(
      [1, 2].map(() => ({
        op: "AddSubredditsToMultireddit",
        vars: {
          input: {
            multiLabel: "/user/me/m/news/",
            subredditIds: ["t5_2qh0u"],
          },
        },
      })),
    );
  });

  it("adds a user's profile by the profile's own t5 id", async () => {
    const profile = (info: object | null): FakeResponse => ({
      body: { data: { redditorInfoByName: { profileInfo: info } } },
    });
    const add = async (info: object | null) => {
      const ctx = fakeGqlCtx({
        responses: {
          ...wouldBe,
          GetProfilePostFlairTemplates: profile(info),
        },
        account: "me",
      });
      const e = await gqlAddToMulti(ctx, "user/me/m/news", "u_spez").catch(
        (x) => x,
      );
      return { e, calls: ctx.calls };
    };
    expect((await add({ id: "t5_6l4z3" })).calls).toEqual([
      {
        op: "GetProfilePostFlairTemplates",
        vars: { username: "spez", range: "ALL" },
      },
      {
        op: "AddSubredditsToMultireddit",
        vars: {
          input: {
            multiLabel: "/user/me/m/news/",
            subredditIds: ["t5_6l4z3"],
          },
        },
      },
    ]);
    const none = await add(null);
    expect(none.e).toBeInstanceOf(NotFoundError);
    expect(none.calls).toHaveLength(1);
  });

  it("passes on Reddit's 'Invalid ID(s)' as its final answer", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        ...wouldBe,
        AddSubredditsToMultireddit: "AddSubredditsToMultireddit-invalid-id",
      },
      account: "me",
    });
    const e = await gqlAddToMulti(ctx, "user/me/m/news", "pics").catch(
      (x) => x,
    );
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe(
      "Reddit rejected AddSubredditsToMultireddit: Invalid ID(s): ['t5_0']",
    );
    expect(isFinal(e)).toBe(true);
  });
});

describe("gqlOptIn", () => {
  it("opts into a quarantined community by the id its status still carries", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        ...wouldBe,
        SubredditInfoByName: "SubredditInfoByName-quarantined",
      },
      account: "me",
    });
    await gqlOptIn(ctx, "TheRedPill", "quarantine");
    expect(ctx.calls).toEqual([
      {
        op: "SubredditInfoByName",
        vars: { ...SUBREDDIT_INFO_VARIABLES, subredditName: "TheRedPill" },
      },
      {
        op: "UpdateOptInToQuarantinedSubreddit",
        vars: { input: { subredditId: "t5_2ve1u", optInState: "OPTED_IN" } },
      },
    ]);
  });

  it("opts into a gated community by name", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlOptIn(ctx, "Gated", "gated");
    expect(ctx.calls).toEqual([
      {
        op: "UpdateOptInToGatedSubreddit",
        vars: { input: { subredditName: "Gated" } },
      },
    ]);
  });

  it("forgets the community's status, so the next read asks again", async () => {
    for (const kind of ["quarantine", "gated"] as const) {
      const ctx = fakeGqlCtx({
        responses: {
          ...wouldBe,
          SubredditInfoByName: "SubredditInfoByName-quarantined",
        },
        account: "me",
      });
      await gqlSubredditInfo(ctx, "TheRedPill");
      await gqlOptIn(ctx, "TheRedPill", kind);
      expect([kind, ctx.cache.subredditInfo.size]).toEqual([kind, 0]);
      await gqlSubredditInfo(ctx, "theredpill");
      expect([
        kind,
        ctx.calls.filter((c) => c.op === "SubredditInfoByName").length,
      ]).toEqual([kind, 2]);
    }
  });

  it("keeps the status when Reddit says the session lapsed", async () => {
    for (const [kind, responses] of [
      [
        "quarantine",
        {
          SubredditInfoByName: "SubredditInfoByName-quarantined",
          UpdateOptInToQuarantinedSubreddit:
            "UpdateOptInToQuarantinedSubreddit-guest",
        },
      ],
      [
        "gated",
        {
          SubredditInfoByName: "SubredditInfoByName-quarantined",
          UpdateOptInToGatedSubreddit: "UpdateOptInToGatedSubreddit-guest",
        },
      ],
    ] as const) {
      const ctx = fakeGqlCtx({ responses, account: "me" });
      await gqlSubredditInfo(ctx, "TheRedPill");
      const e = await gqlOptIn(ctx, "TheRedPill", kind).catch((x) => x);
      // "User ID not found" and NOT_AUTHENTICATED: nothing ran.
      expect([kind, e]).toEqual([kind, expect.any(GqlAuthError)]);
      expect([kind, isRefused(e)]).toEqual([kind, true]);
      expect([kind, ctx.cache.subredditInfo.size]).toEqual([kind, 1]);
    }
  });

  it("sends no opt-in for a community that doesn't exist", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        ...wouldBe,
        SubredditInfoByName: "SubredditInfoByName-nonexistent",
      },
      account: "me",
    });
    const e = await gqlOptIn(ctx, "nope", "quarantine").catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(ctx.calls.map((c) => c.op)).toEqual(["SubredditInfoByName"]);
  });
});

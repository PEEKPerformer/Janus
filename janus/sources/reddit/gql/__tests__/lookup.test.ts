import {
  ForbiddenError,
  GatedContentError,
  NotFoundError,
} from "../../../../core/errors";
import { isFinal } from "../../routeMarks";
import type { GqlSubredditInfo } from "../context";
import { __resetGqlRegistryForTests } from "../operations";
import {
  dropSubredditInfo,
  gqlAccessError,
  gqlRedditorId,
  gqlSubredditId,
  gqlSubredditInfo,
  gqlUserProfile,
} from "../reads/lookup";
import { fakeGqlCtx } from "../testing/fakeCtx";
import { SUBREDDIT_INFO_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const infoCtx = (file: string) =>
  fakeGqlCtx({ responses: { SubredditInfoByName: file } });

describe("gqlAccessError", () => {
  const access = async (fixture: string, name: string) => {
    const ctx = infoCtx(`SubredditInfoByName-${fixture}`);
    return gqlAccessError(await gqlSubredditInfo(ctx, name), name);
  };

  it("lets a normal community through", async () => {
    expect(await access("pics", "pics")).toBeUndefined();
  });

  it("says a missing or banned community isn't there", async () => {
    const missing = await access("nonexistent", "zzqqxxnotasub987");
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing?.message).toBe("Community not found.");
    const banned = await access("banned", "fatpeoplehate");
    expect(banned).toBeInstanceOf(NotFoundError);
    expect(banned?.message).toBe("This community is banned.");
  });

  it("offers the opt-in for a quarantined community, by the asked name", async () => {
    const e = await access("quarantined", "TheRedPill");
    expect(e).toBeInstanceOf(GatedContentError);
    expect(e).toMatchObject({
      communityName: "TheRedPill",
      warning: "It is dedicated to shocking or highly offensive content.",
      optInKind: "quarantine",
    });
  });

  it("calls a members-only community private, a final answer", async () => {
    const e = await access("lounge", "lounge");
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e?.message).toBe("This community is private.");
    expect(isFinal(e)).toBe(true);
  });

  it("covers the reasons no fixture shows", () => {
    const unavailable = (forbiddenReason: string, extra: object = {}) =>
      ({
        __typename: "UnavailableSubreddit",
        id: "t5_x",
        forbiddenReason,
        ...extra,
      }) as GqlSubredditInfo;
    expect(
      gqlAccessError(
        unavailable("GATED", {
          interstitialWarningMessage: { markdown: "Sensitive." },
        }),
        "x",
      ),
    ).toMatchObject({ warning: "Sensitive.", optInKind: "gated" });
    for (const reason of ["PRIVATE", "SOMETHING_NEW"])
      expect(isFinal(gqlAccessError(unavailable(reason), "x"))).toBe(true);
  });
});

describe("gqlSubredditInfo", () => {
  it("sends Hydra's variables with the name", async () => {
    const ctx = infoCtx("SubredditInfoByName-pics");
    await gqlSubredditInfo(ctx, "pics");
    expect(ctx.calls).toEqual([
      {
        op: "SubredditInfoByName",
        vars: { ...SUBREDDIT_INFO_VARIABLES, subredditName: "pics" },
      },
    ]);
  });

  it("shares one request between lookups, whatever the case", async () => {
    const ctx = infoCtx("SubredditInfoByName-pics");
    const [a, b] = await Promise.all([
      gqlSubredditInfo(ctx, "pics"),
      gqlSubredditInfo(ctx, "PICS"),
    ]);
    expect(a).toBe(b);
    expect(await gqlSubredditInfo(ctx, "Pics")).toBe(a);
    expect(ctx.calls).toHaveLength(1);
  });

  it("asks again after a failure, and after dropSubredditInfo", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: (_vars, n) =>
          n === 0
            ? { status: 502, body: "Bad gateway" }
            : "SubredditInfoByName-quarantined",
      },
    });
    await expect(gqlSubredditInfo(ctx, "TheRedPill")).rejects.toThrow();
    expect(await gqlSubredditInfo(ctx, "TheRedPill")).toMatchObject({
      forbiddenReason: "QUARANTINED",
    });
    dropSubredditInfo(ctx, "theredpill");
    await gqlSubredditInfo(ctx, "TheRedPill");
    expect(ctx.calls).toHaveLength(3);
  });
});

describe("gqlSubredditId", () => {
  it("is the t5 of a readable community", async () => {
    expect(
      await gqlSubredditId(infoCtx("SubredditInfoByName-pics"), "pics"),
    ).toBe("t5_2qh0u");
  });

  it("refuses an unavailable one unless the caller is opting in", async () => {
    const ctx = infoCtx("SubredditInfoByName-quarantined");
    await expect(gqlSubredditId(ctx, "TheRedPill")).rejects.toBeInstanceOf(
      GatedContentError,
    );
    expect(
      await gqlSubredditId(ctx, "TheRedPill", { allowUnavailable: true }),
    ).toBe("t5_2ve1u");
  });

  it("is not found for a community that doesn't exist", async () => {
    const ctx = infoCtx("SubredditInfoByName-nonexistent");
    for (const opts of [{}, { allowUnavailable: true }])
      await expect(
        gqlSubredditId(ctx, "zzqqxxnotasub987", opts),
      ).rejects.toThrow("Community not found.");
  });
});

describe("user lookups", () => {
  const userCtx = (file: string) =>
    fakeGqlCtx({ responses: { UserProfile: file } });

  it("reads a profile with the app's variables, kept for a minute", async () => {
    const ctx = userCtx("UserProfile-spez");
    let t = 1_000_000;
    ctx.now = () => t;
    const first = await gqlUserProfile(ctx, "spez");
    expect(first).toMatchObject({ __typename: "Redditor", name: "spez" });
    expect(await gqlUserProfile(ctx, "SPEZ")).toBe(first);
    t += 59_999;
    await gqlUserProfile(ctx, "spez");
    expect(ctx.calls).toEqual([
      {
        op: "UserProfile",
        vars: { name: "spez", includePremiumAvatarTreatment: false },
      },
    ]);
    t += 1;
    await gqlUserProfile(ctx, "spez");
    expect(ctx.calls).toHaveLength(2);
  });

  it("is a t2 only for an active account", async () => {
    expect(await gqlRedditorId(userCtx("UserProfile-spez"), "spez")).toBe(
      "t2_1w72",
    );
    for (const [file, name] of [
      ["UserProfile-suspended", "deepfakes"],
      ["UserProfile-deleted", "violentacrez"],
      ["UserProfile-nonexistent", "zq9x7k_no_such_user_janus"],
    ])
      await expect(gqlRedditorId(userCtx(file), name)).rejects.toThrow(
        NotFoundError,
      );
  });

  it("asks again after a failed lookup", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        UserProfile: (_vars, n) =>
          n === 0 ? { status: 500, body: "" } : "UserProfile-spez",
      },
    });
    await expect(gqlUserProfile(ctx, "spez")).rejects.toThrow();
    expect(await gqlRedditorId(ctx, "spez")).toBe("t2_1w72");
  });
});

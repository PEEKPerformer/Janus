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
  gqlDenied,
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

  it("says a Premium community is that, a final answer", async () => {
    const e = await access("lounge", "lounge");
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e).toMatchObject({ advice: { title: "Premium community" } });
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
    const title = (reason: string) => {
      const e = gqlAccessError(unavailable(reason), "x");
      expect(isFinal(e)).toBe(true);
      return (e as ForbiddenError).advice?.title;
    };
    expect(title("PRIVATE")).toBe("Private community");
    // Not "private": Janus doesn't know why.
    expect(title("SOMETHING_NEW")).toBe("Community unavailable");
    for (const reason of [
      "UNVERIFIED_AGE",
      "UNDERAGE",
      "UNAVAILABLE_AGE",
      "UNDER_VERIFIED_AGE",
      "UNAVAILABLE_UNVERIFIED_AGE",
    ])
      expect(title(reason)).toBe("Reddit wants to check your age");
  });

  it("asks again about an age check, which is done outside Janus", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: () => ({
          body: {
            data: {
              subredditInfoByName: {
                __typename: "UnavailableSubreddit",
                id: "t5_x",
                forbiddenReason: "UNVERIFIED_AGE",
              },
            },
          },
        }),
      },
    });
    for (let i = 0; i < 2; i++) {
      const info = await gqlSubredditInfo(ctx, "x");
      expect(gqlDenied(ctx, info, "x")).toMatchObject({
        advice: { link: { url: "https://www.reddit.com/r/x/" } },
      });
    }
    expect(ctx.calls).toHaveLength(2);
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

describe("how long a community's info is kept", () => {
  /** A ctx on a clock the test moves, answering `files` in turn. */
  function clocked(files: string[], budgetLow = false) {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: (_vars, n) => files[Math.min(n, files.length - 1)],
      },
      budgetLow,
    });
    let t = 1_000_000;
    ctx.now = () => t;
    return {
      ctx,
      advance: (ms: number) => {
        t += ms;
      },
    };
  }

  it("asks again after 5 minutes, so a refresh shows new counts", async () => {
    const { ctx, advance } = clocked(["SubredditInfoByName-pics"]);
    const first = await gqlSubredditInfo(ctx, "pics");
    advance(299_999);
    expect(await gqlSubredditInfo(ctx, "pics")).toBe(first);
    expect(ctx.calls).toHaveLength(1);
    advance(1);
    await gqlSubredditInfo(ctx, "pics");
    expect(ctx.calls).toHaveLength(2);
  });

  it("an id lookup takes an older answer that had the id", async () => {
    const { ctx, advance } = clocked(["SubredditInfoByName-pics"]);
    await gqlSubredditInfo(ctx, "pics");
    advance(60 * 60_000);
    expect(await gqlSubredditId(ctx, "pics")).toBe("t5_2qh0u");
    expect(ctx.calls).toHaveLength(1);
  });

  it("an id lookup asks again when the older answer couldn't be acted on", async () => {
    // Quarantined then, opted in since: the write gets the fresh answer.
    const { ctx, advance } = clocked([
      "SubredditInfoByName-quarantined",
      "SubredditInfoByName-pics",
    ]);
    await gqlSubredditInfo(ctx, "TheRedPill");
    advance(10 * 60_000);
    expect(await gqlSubredditId(ctx, "TheRedPill")).toBe("t5_2qh0u");
    expect(ctx.calls).toHaveLength(2);
  });

  it("an older answer will do while the app API's window is low", async () => {
    const { ctx, advance } = clocked(["SubredditInfoByName-pics"], true);
    const first = await gqlSubredditInfo(ctx, "pics");
    advance(60 * 60_000);
    expect(await gqlSubredditInfo(ctx, "pics")).toBe(first);
    expect(ctx.calls).toHaveLength(1);
  });
});

describe("lookups other calls share", () => {
  /** Two ctxs over one session cache, each with its own signal. */
  function sharing() {
    const base = infoCtx("SubredditInfoByName-pics");
    const runs: { op: string; opts: unknown }[] = [];
    let answer!: () => void;
    const run = base.run;
    base.run = (op, vars, opts) => {
      runs.push({ op, opts });
      return new Promise<void>((r) => (answer = r)).then(() =>
        run(op, vars, opts),
      );
    };
    const a = new AbortController();
    const b = new AbortController();
    return {
      runs,
      answer: () => answer(),
      a,
      first: { ...base, signal: a.signal },
      second: { ...base, signal: b.signal },
    };
  }

  it("goes out as shared: no one caller's signal or priority", async () => {
    const s = sharing();
    const info = gqlSubredditInfo(s.first, "pics");
    s.answer();
    await info;
    expect(s.runs).toEqual([
      { op: "SubredditInfoByName", opts: { shared: true } },
    ]);
  });

  it("one caller's cancel doesn't fail the others waiting on it", async () => {
    const s = sharing();
    const first = gqlSubredditInfo(s.first, "pics");
    const second = gqlSubredditInfo(s.second, "pics");
    s.a.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    s.answer();
    expect(await second).toMatchObject({ __typename: "Subreddit" });
    // Still kept for the next caller.
    expect(await gqlSubredditInfo(s.second, "pics")).toBe(await second);
    expect(s.runs).toHaveLength(1);
  });

  it("does the same for a user's profile", async () => {
    const base = fakeGqlCtx({ responses: { UserProfile: "UserProfile-spez" } });
    const opts: unknown[] = [];
    const run = base.run;
    base.run = (op, vars, o) => {
      opts.push(o);
      return run(op, vars, o);
    };
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      gqlUserProfile({ ...base, signal: ctl.signal }, "spez"),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(opts).toEqual([{ shared: true }]);
    expect(await gqlUserProfile(base, "spez")).toMatchObject({ name: "spez" });
    expect(opts).toHaveLength(1);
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

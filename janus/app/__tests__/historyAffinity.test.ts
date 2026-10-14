import {
  HISTORY_HALF_LIFE_MS,
  HISTORY_REFRESH_MS,
  HISTORY_RETRY_MS,
  __resetHistoryAffinity,
  activityOf,
  clearLearnedHistory,
  collectAccountActivity,
  ensureAccountHistory,
  historyIdentity,
  historyRefreshDue,
  loadHistoryRanking,
  mergeHistories,
  readAccountHistory,
  refreshAccountHistory,
  refreshDueHistories,
  scoreHistory,
  subscribeHistory,
  backfillHistoryNsfw,
  type HistoryActivity,
  type RefreshConditions,
} from "../historyAffinity";
import { invalidateAccountCaches } from "../contentCaches";
import { budgetFor } from "../../core/requestBudget";
import type { AccountRef, SourceAdapter } from "../../core/adapter";
import type { Comment, CommunityRef, Post } from "../../core/model";
import type { Page, PageRequest } from "../../core/pagination";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

afterEach(() => __resetHistoryAffinity());

function ref(
  name: string,
  opts: {
    instance?: string;
    source?: "reddit" | "lemmy";
    handle?: string;
    nsfw?: boolean;
  } = {},
): CommunityRef {
  const source = opts.source ?? "reddit";
  const instance =
    opts.instance ?? (source === "reddit" ? "www.reddit.com" : "lemmy.world");
  return {
    id: `${source}:${instance}:community:${name}` as CommunityRef["id"],
    name,
    handle: opts.handle ?? (source === "reddit" ? `r/${name}` : name),
    ...(opts.nsfw !== undefined && { nsfw: opts.nsfw }),
  };
}

function post(
  community: CommunityRef,
  createdAt: number,
  isNSFW = false,
): Post {
  return { title: "t", community, createdAt, isNSFW } as unknown as Post;
}

function comment(community: CommunityRef, createdAt: number): Comment {
  return { context: { community }, createdAt } as unknown as Comment;
}

const act = (
  kind: HistoryActivity["kind"],
  community: CommunityRef,
  ts = NOW,
  postNsfw?: boolean,
): HistoryActivity => ({ kind, community, ts, postNsfw });

function account(source: "reddit" | "lemmy", name = "me"): AccountRef {
  const instance = source === "reddit" ? "www.reddit.com" : "lemmy.world";
  return {
    id: `${source}:${instance}:user:${name}` as AccountRef["id"],
    source,
    instance,
    username: name,
    isGuest: false,
  };
}

/** A fake adapter serving `own` and `voted` in pages of the requested limit. */
function fakeAdapter(
  source: "reddit" | "lemmy",
  own: (Post | Comment)[],
  voted: Post[] = [],
  opts: { ownFails?: boolean; votesFail?: boolean; noVotes?: boolean } = {},
) {
  const calls: { kind: "own" | "votes"; page: PageRequest }[] = [];
  const pageOf = <T>(list: T[], page: PageRequest): Page<T> => {
    const start = typeof page.cursor === "number" ? page.cursor : 0;
    const end = start + (page.limit ?? 25);
    return {
      items: list.slice(start, end),
      nextCursor: end < list.length ? end : undefined,
    };
  };
  const adapter = {
    source,
    instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
    account: account(source),
    getUserContent: jest.fn(
      async (_id: string, _kind: string, page: PageRequest) => {
        calls.push({ kind: "own", page });
        if (opts.ownFails) throw new Error("own failed");
        return pageOf(own, page);
      },
    ),
    ...(!opts.noVotes && {
      getUpvotedPosts: jest.fn(async (page: PageRequest) => {
        calls.push({ kind: "votes", page });
        if (opts.votesFail) throw new Error("403");
        return pageOf(voted, page);
      }),
    }),
  };
  return { adapter: adapter as unknown as SourceAdapter, calls, raw: adapter };
}

const idle: RefreshConditions = {
  active: true,
  lowPower: false,
  hot: false,
  packing: false,
};

describe("scoreHistory", () => {
  it("weights a post 3, a comment 1 and a vote 0.5", () => {
    const rust = ref("rust");
    const [e] = scoreHistory(
      [act("post", rust), act("comment", rust), act("vote", rust)],
      NOW,
    );
    expect(e.score).toBeCloseTo(4.5);
    expect([e.posts, e.comments, e.votes]).toEqual([1, 1, 1]);
    expect(e.id).toBe(rust.id);
    expect(e.source).toBe("reddit");
  });

  it("halves an item's weight every 45 days", () => {
    const [e] = scoreHistory(
      [act("post", ref("rust"), NOW - HISTORY_HALF_LIFE_MS)],
      NOW,
    );
    expect(e.score).toBeCloseTo(1.5);
    const [old] = scoreHistory(
      [act("post", ref("rust"), NOW - 2 * HISTORY_HALF_LIFE_MS)],
      NOW,
    );
    expect(old.score).toBeCloseTo(0.75);
  });

  it("ranks best first, and recency can beat volume", () => {
    const ranked = scoreHistory(
      [
        // Three old comments (≈0.375 total) vs one fresh comment (1).
        ...[1, 2, 3].map(() =>
          act("comment", ref("old"), NOW - 3 * HISTORY_HALF_LIFE_MS),
        ),
        act("comment", ref("fresh"), NOW),
        act("post", ref("top"), NOW),
      ],
      NOW,
    );
    expect(ranked.map((e) => e.name)).toEqual(["top", "fresh", "old"]);
  });

  it("de-duplicates one Lemmy community seen through two instances", () => {
    const viaWorld = ref("technology", {
      source: "lemmy",
      instance: "lemmy.world",
      handle: "technology@lemmy.ml",
    });
    const viaHome = ref("technology", {
      source: "lemmy",
      instance: "lemmy.ml",
    });
    const out = scoreHistory(
      [act("post", viaWorld), act("comment", viaHome)],
      NOW,
    );
    expect(out).toHaveLength(1);
    expect(out[0].key).toBe("lemmy:community:technology@lemmy.ml");
    expect(out[0].score).toBeCloseTo(4);
    expect(historyIdentity(viaWorld)).toBe(historyIdentity(viaHome));
  });

  it("records NSFW: the community flag wins, an NSFW post only fills in unknown", () => {
    const [inferred] = scoreHistory(
      [act("vote", ref("spicy"), NOW, true)],
      NOW,
    );
    expect(inferred.nsfw).toBe(true);
    const [corrected] = scoreHistory(
      [
        act("vote", ref("art"), NOW, true),
        act("post", ref("art", { nsfw: false }), NOW),
      ],
      NOW,
    );
    expect(corrected.nsfw).toBe(false);
    const [flagged] = scoreHistory(
      [
        act("post", ref("lewd", { nsfw: true }), NOW),
        act("comment", ref("lewd"), NOW),
      ],
      NOW,
    );
    expect(flagged.nsfw).toBe(true);
    const [unknown] = scoreHistory([act("comment", ref("plain"), NOW)], NOW);
    expect(unknown.nsfw).toBeUndefined();
    // Stored records never carry the transient inference marker.
    expect(Object.keys(inferred)).not.toContain("nsfwInferred");
  });

  it("keeps the top N communities", () => {
    const acts = Array.from({ length: 12 }, (_, i) =>
      act("comment", ref(`c${i}`), NOW - i * DAY),
    );
    expect(scoreHistory(acts, NOW, 5).map((e) => e.name)).toEqual([
      "c0",
      "c1",
      "c2",
      "c3",
      "c4",
    ]);
  });

  it("activityOf reads a post's community and a comment's context", () => {
    const rust = ref("rust");
    expect(activityOf(post(rust, 5, true), "post")).toEqual({
      kind: "post",
      community: rust,
      ts: 5,
      postNsfw: true,
    });
    expect(activityOf(comment(rust, 6), "comment")).toEqual({
      kind: "comment",
      community: rust,
      ts: 6,
    });
    expect(
      activityOf({ createdAt: 1 } as unknown as Comment, "comment"),
    ).toBeNull();
  });
});

describe("mergeHistories", () => {
  it("sums one community across accounts and decays each record from its computedAt", () => {
    const tech = (instance: string, handle: string) => ({
      key: "lemmy:community:technology@lemmy.ml",
      id: `lemmy:${instance}:community:1`,
      source: "lemmy" as const,
      instance,
      name: "technology",
      handle,
      score: 4,
      posts: 1,
      comments: 1,
      votes: 0,
      lastTs: NOW,
    });
    const merged = mergeHistories(
      [
        {
          accountId: "a",
          computedAt: NOW,
          communities: [tech("lemmy.ml", "technology")],
        },
        {
          accountId: "b",
          computedAt: NOW - HISTORY_HALF_LIFE_MS,
          communities: [tech("lemmy.world", "technology@lemmy.ml")],
        },
      ],
      NOW,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].score).toBeCloseTo(6);
    expect(merged[0].posts).toBe(2);
    // The snapshot comes from the account with the most evidence.
    expect(merged[0].instance).toBe("lemmy.ml");
  });
});

describe("collectAccountActivity", () => {
  const many = (n: number, mk: (i: number) => Post | Comment) =>
    Array.from({ length: n }, (_, i) => mk(i));

  it("Reddit: overview + upvoted at 100/page, capped at 400 own and 200 votes", async () => {
    const { adapter, calls, raw } = fakeAdapter(
      "reddit",
      many(1000, (i) =>
        i % 2 ? post(ref("rust"), NOW) : comment(ref("ts"), NOW),
      ),
      many(1000, () => post(ref("aww"), NOW)) as Post[],
    );
    const acts = await collectAccountActivity(adapter);
    expect(calls.filter((c) => c.kind === "own")).toHaveLength(4);
    expect(calls.filter((c) => c.kind === "votes")).toHaveLength(2);
    expect(calls.every((c) => c.page.limit === 100)).toBe(true);
    expect(raw.getUserContent).toHaveBeenCalledWith(
      "reddit:www.reddit.com:user:me",
      "overview",
      expect.anything(),
    );
    expect(acts.filter((a) => a.kind !== "vote")).toHaveLength(400);
    expect(acts.filter((a) => a.kind === "vote")).toHaveLength(200);
    expect(acts.filter((a) => a.kind === "post")).toHaveLength(200);
  });

  it("Lemmy pages at 50 and stops at the end of a short history", async () => {
    const { adapter, calls } = fakeAdapter(
      "lemmy",
      many(70, () => comment(ref("memes", { source: "lemmy" }), NOW)),
      many(10, () => post(ref("pics", { source: "lemmy" }), NOW)) as Post[],
    );
    const acts = await collectAccountActivity(adapter);
    expect(calls.map((c) => [c.kind, c.page.limit])).toEqual([
      ["own", 50],
      ["own", 50],
      ["votes", 50],
    ]);
    expect(acts).toHaveLength(80);
  });

  it("a refused vote listing still returns own history; both failing throws", async () => {
    const ok = fakeAdapter("reddit", [post(ref("rust"), NOW)], [], {
      votesFail: true,
    });
    expect(await collectAccountActivity(ok.adapter)).toHaveLength(1);
    const votesOnly = fakeAdapter("reddit", [], [post(ref("aww"), NOW)], {
      ownFails: true,
    });
    expect(await collectAccountActivity(votesOnly.adapter)).toHaveLength(1);
    const none = fakeAdapter("reddit", [], [], {
      ownFails: true,
      votesFail: true,
    });
    await expect(collectAccountActivity(none.adapter)).rejects.toThrow(
      "own failed",
    );
    const noVoteMethod = fakeAdapter("lemmy", [], [], {
      ownFails: true,
      noVotes: true,
    });
    await expect(
      collectAccountActivity(noVoteMethod.adapter),
    ).rejects.toThrow();
  });

  it("does nothing for a guest", async () => {
    const { adapter, raw } = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    (raw.account as AccountRef).isGuest = true;
    expect(await collectAccountActivity(adapter)).toEqual([]);
    expect(raw.getUserContent).not.toHaveBeenCalled();
  });
});

describe("historyRefreshDue", () => {
  const base = {
    enabled: true,
    isGuest: false,
    record: null,
    lastAttemptAt: 0,
    now: NOW,
    conditions: idle,
  };

  it("learns right after sign-in (no record), even in Low Power Mode", () => {
    expect(historyRefreshDue(base)).toEqual({ run: true, reason: "signIn" });
    expect(
      historyRefreshDue({ ...base, conditions: { ...idle, lowPower: true } })
        .run,
    ).toBe(true);
  });

  it("refreshes weekly, only when idle", () => {
    const record = { computedAt: NOW - HISTORY_REFRESH_MS - 1 };
    expect(historyRefreshDue({ ...base, record })).toEqual({
      run: true,
      reason: "weekly",
    });
    expect(
      historyRefreshDue({ ...base, record: { computedAt: NOW - 6 * DAY } }),
    ).toEqual({ run: false, reason: "fresh" });
    for (const c of [{ lowPower: true }, { hot: true }, { packing: true }])
      expect(
        historyRefreshDue({ ...base, record, conditions: { ...idle, ...c } }),
      ).toEqual({ run: false, reason: "busy" });
    expect(
      historyRefreshDue({
        ...base,
        record,
        conditions: { ...idle, active: false },
      }),
    ).toEqual({ run: false, reason: "background" });
  });

  it("never spends a strained request budget (sign-in or weekly)", () => {
    const record = { computedAt: NOW - HISTORY_REFRESH_MS - 1 };
    const low = { ...idle, budgetLow: true };
    expect(historyRefreshDue({ ...base, conditions: low })).toEqual({
      run: false,
      reason: "busy",
    });
    expect(historyRefreshDue({ ...base, record, conditions: low })).toEqual({
      run: false,
      reason: "busy",
    });
  });

  it("waits after a failed attempt, and never runs when off or as a guest", () => {
    expect(
      historyRefreshDue({ ...base, lastAttemptAt: NOW - HISTORY_RETRY_MS + 1 }),
    ).toEqual({ run: false, reason: "retryLater" });
    expect(
      historyRefreshDue({ ...base, lastAttemptAt: NOW - HISTORY_RETRY_MS - 1 })
        .run,
    ).toBe(true);
    expect(historyRefreshDue({ ...base, enabled: false }).reason).toBe(
      "disabled",
    );
    expect(historyRefreshDue({ ...base, isGuest: true }).reason).toBe("guest");
  });
});

describe("stored history", () => {
  it("refreshAccountHistory stores scores per account and notifies", async () => {
    const heard = jest.fn();
    subscribeHistory(heard);
    const { adapter } = fakeAdapter(
      "reddit",
      [post(ref("rust"), NOW), comment(ref("ts"), NOW)],
      [post(ref("aww", { nsfw: false }), NOW)],
    );
    const rec = await refreshAccountHistory(adapter, NOW);
    expect(rec?.communities.map((c) => c.name)).toEqual(["rust", "ts", "aww"]);
    expect(
      readAccountHistory("reddit:www.reddit.com:user:me")?.computedAt,
    ).toBe(NOW);
    expect(heard).toHaveBeenCalled();
    // One half-life later the whole record has decayed by one factor.
    const later = loadHistoryRanking(NOW + HISTORY_HALF_LIFE_MS);
    expect(later[0].score).toBeCloseTo(1.5);
  });

  it("shares one run between concurrent callers", async () => {
    const { adapter, raw } = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    const [a, b] = await Promise.all([
      refreshAccountHistory(adapter, NOW),
      refreshAccountHistory(adapter, NOW),
    ]);
    expect(a).toBe(b);
    expect(raw.getUserContent).toHaveBeenCalledTimes(1);
  });

  it("a failed run keeps the old record and holds retries", async () => {
    const good = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    await refreshAccountHistory(good.adapter, NOW);
    const bad = fakeAdapter("reddit", [], [], {
      ownFails: true,
      votesFail: true,
    });
    const later = NOW + HISTORY_REFRESH_MS + DAY;
    expect(await refreshAccountHistory(bad.adapter, later)).toBeNull();
    expect(readAccountHistory(bad.adapter.account.id)?.computedAt).toBe(NOW);
    expect(
      await refreshDueHistories([bad.adapter], {
        enabled: true,
        now: later + 1000,
        conditions: () => idle,
      }),
    ).toBe(0);
    expect(bad.raw.getUserContent).toHaveBeenCalledTimes(1);
  });

  it("refreshDueHistories holds an account whose origin's budget is paused", async () => {
    const reddit = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    const lemmy = fakeAdapter("lemmy", [
      post(ref("memes", { source: "lemmy" }), NOW),
    ]);
    budgetFor("reddit", { label: "Reddit" }).noteRateLimited(60_000);
    expect(
      await refreshDueHistories([reddit.adapter, lemmy.adapter], {
        enabled: true,
        now: NOW,
        conditions: () => idle,
      }),
    ).toBe(1); // Lemmy's budget is separate
    expect(reddit.raw.getUserContent).not.toHaveBeenCalled();
  });

  it("reads history through a background-priority view", async () => {
    const { adapter, raw } = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    const tiers: string[] = [];
    (raw as unknown as { withPriority: (p: string) => unknown }).withPriority =
      (p: string) => {
        tiers.push(p);
        return raw;
      };
    await refreshAccountHistory(adapter, NOW);
    expect(tiers).toEqual(["background"]);
    expect(raw.getUserContent).toHaveBeenCalled();
  });

  it("refreshDueHistories learns new accounts and skips fresh ones", async () => {
    const reddit = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    const lemmy = fakeAdapter("lemmy", [
      post(ref("memes", { source: "lemmy" }), NOW),
    ]);
    const opts = { enabled: true, now: NOW, conditions: () => idle };
    expect(
      await refreshDueHistories([reddit.adapter, lemmy.adapter], opts),
    ).toBe(2);
    expect(
      await refreshDueHistories([reddit.adapter, lemmy.adapter], opts),
    ).toBe(0);
    expect(
      await refreshDueHistories([reddit.adapter], {
        ...opts,
        enabled: false,
        now: NOW + 30 * DAY,
      }),
    ).toBe(0);
    expect(
      loadHistoryRanking(NOW)
        .map((c) => c.name)
        .sort(),
    ).toEqual(["memes", "rust"]);
    expect(
      loadHistoryRanking(NOW, [lemmy.adapter.account.id]).map((c) => c.name),
    ).toEqual(["memes"]);
  });

  it("logout (invalidateAccountCaches) forgets only that account's learned history", async () => {
    const reddit = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    const lemmy = fakeAdapter("lemmy", [
      post(ref("memes", { source: "lemmy" }), NOW),
    ]);
    await refreshAccountHistory(reddit.adapter, NOW);
    await refreshAccountHistory(lemmy.adapter, NOW);
    invalidateAccountCaches(reddit.adapter.account.id);
    expect(readAccountHistory(reddit.adapter.account.id)).toBeNull();
    expect(loadHistoryRanking(NOW).map((c) => c.name)).toEqual(["memes"]);
  });

  it("an account that signs out mid-read doesn't get its record back", async () => {
    const { adapter, raw } = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    raw.getUserContent.mockImplementationOnce(async () => {
      (raw.account as AccountRef).isGuest = true;
      return { items: [post(ref("rust"), NOW)] };
    });
    expect(await refreshAccountHistory(adapter, NOW)).toBeNull();
    expect(loadHistoryRanking(NOW)).toEqual([]);
  });

  it("clearLearnedHistory empties everything and waits for the weekly refresh", async () => {
    const { adapter } = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    await refreshAccountHistory(adapter, NOW);
    clearLearnedHistory([adapter.account.id], NOW + DAY);
    expect(loadHistoryRanking(NOW + DAY)).toEqual([]);
    expect(
      await refreshDueHistories([adapter], {
        enabled: true,
        now: NOW + 2 * DAY,
        conditions: () => idle,
      }),
    ).toBe(0);
    expect(
      await refreshDueHistories([adapter], {
        enabled: true,
        now: NOW + DAY + HISTORY_REFRESH_MS + 1,
        conditions: () => idle,
      }),
    ).toBe(1);
  });

  it("backfills unknown NSFW flags from communities in hand", async () => {
    const { adapter } = fakeAdapter("reddit", [comment(ref("art"), NOW)]);
    await refreshAccountHistory(adapter, NOW);
    expect(backfillHistoryNsfw(new Map([[ref("art").id, true]]))).toBe(1);
    expect(loadHistoryRanking(NOW)[0].nsfw).toBe(true);
    expect(backfillHistoryNsfw(new Map([[ref("art").id, false]]))).toBe(0);
  });

  it("ensureAccountHistory returns the stored record, else learns it (bounded wait)", async () => {
    jest.useFakeTimers();
    try {
      const slow = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
      slow.raw.getUserContent.mockImplementation(() => new Promise(() => {}));
      const pending = ensureAccountHistory(slow.adapter, 1000, NOW);
      jest.advanceTimersByTime(1001);
      expect(await pending).toBeNull();
    } finally {
      jest.useRealTimers();
    }
    __resetHistoryAffinity();
    const fast = fakeAdapter("reddit", [post(ref("rust"), NOW)]);
    const rec = await ensureAccountHistory(fast.adapter, 5000, NOW);
    expect(rec?.communities[0].name).toBe("rust");
    expect(await ensureAccountHistory(fast.adapter, 5000, NOW)).toEqual(rec);
    expect(fast.raw.getUserContent).toHaveBeenCalledTimes(1);
  });
});

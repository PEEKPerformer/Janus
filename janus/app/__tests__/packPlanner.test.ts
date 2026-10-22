import {
  bytesPerThread,
  estimatePack,
  planSmartPack,
  packEtaMs,
  etaLabel,
  formatBytes,
  packFreshness,
  manifestFreshness,
  shouldExpirePack,
  DEFAULT_IMAGE_BYTES_PER_THREAD,
  DEFAULT_TEXT_BYTES_PER_THREAD,
  MB,
} from "../packPlanner";
import type { PackedItem, PackManifest } from "../offlinePack";
import { getPackPrefs, setPackPrefs, DEFAULT_PACK_PREFS } from "../packPrefs";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const row = (over: Partial<PackedItem>): PackedItem => ({
  id: Math.random().toString(36),
  title: "t",
  community: "c",
  source: "reddit",
  commentCount: 1,
  origin: "feed",
  status: "packed",
  ...over,
});

const defaults = {
  text: DEFAULT_TEXT_BYTES_PER_THREAD,
  images: DEFAULT_IMAGE_BYTES_PER_THREAD,
  learned: false,
};

describe("bytesPerThread", () => {
  it("uses defaults until there are enough measured rows", () => {
    expect(bytesPerThread([row({ textBytes: 1, imageBytes: 1 })])).toEqual(
      defaults,
    );
  });

  it("learns text from every measured row and images only from image rows", () => {
    const rows = [
      ...Array.from({ length: 10 }, () =>
        row({ textBytes: 20_000, imageBytes: 500_000 }),
      ),
      ...Array.from({ length: 10 }, () =>
        row({ textBytes: 40_000, imageBytes: 0, imagesSkipped: true }),
      ),
      row({ status: "failed", textBytes: 9e9 }),
    ];
    expect(bytesPerThread(rows)).toEqual({
      text: 30_000,
      images: 500_000,
      learned: true,
    });
  });
});

describe("estimatePack", () => {
  const perThread = { text: 50_000, images: 200_000, learned: true };
  it("sizes threads with or without images", () => {
    expect(
      estimatePack({ threads: 100, includeImages: true, perThread }),
    ).toEqual({ threads: 100, bytes: 25_000_000, minutes: 7, capped: false });
    expect(
      estimatePack({ threads: 100, includeImages: false, perThread }).bytes,
    ).toBe(5_000_000);
  });

  it("caps the thread count at the budget", () => {
    const e = estimatePack({
      threads: 1000,
      includeImages: true,
      perThread,
      budgetBytes: 10 * 250_000,
    });
    expect(e).toMatchObject({ threads: 10, capped: true });
  });

  it("nothing to pack = zero minutes", () => {
    expect(
      estimatePack({ threads: 0, includeImages: true, perThread }).minutes,
    ).toBe(0);
  });
});

describe("planSmartPack", () => {
  const fav = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `reddit:r:community:f${i}`,
      handle: `r/f${i}`,
      source: "reddit",
    }));
  const base = {
    current: [],
    readLaterCount: 5,
    seriesCount: 2,
    savedSources: 1,
    perThread: defaults,
  };

  it("250 MB: everything deliberate, a full feed, and favorites with images", () => {
    const plan = planSmartPack({ ...base, budgetMB: 250, favorites: fav(6) });
    expect(plan).toMatchObject({
      readLater: true,
      series: true,
      feedSnapshot: true,
      includeImages: true,
      budgetMB: 250,
      feedLimit: 100,
      communityLimit: 50,
    });
    expect(plan.communities).toHaveLength(6);
  });

  it("500 MB: the top size raises the caps so the room gets used", () => {
    const plan = planSmartPack({ ...base, budgetMB: 500, favorites: fav(6) });
    expect(plan).toMatchObject({ feedLimit: 200, communityLimit: 100 });
  });

  it("100 MB: smaller limits that still fit", () => {
    const plan = planSmartPack({ ...base, budgetMB: 100, favorites: fav(6) });
    expect(plan.includeImages).toBe(true);
    expect(plan.feedLimit).toBe(50);
    expect(plan.communityLimit).toBe(10);
  });

  it("a budget too small for images goes text-only", () => {
    const plan = planSmartPack({
      ...base,
      savedSources: 0,
      budgetMB: 10,
      favorites: [],
    });
    expect(plan.includeImages).toBe(false);
    expect(plan.communities).toEqual([]);
  });

  it("leaves the Saved toggle alone (Saved is opt-in, not flight reading)", () => {
    const off = planSmartPack({
      ...base,
      savedSources: 0,
      budgetMB: 300,
      favorites: [],
    });
    const on = planSmartPack({ ...base, budgetMB: 300, favorites: [] });
    expect("saved" in off).toBe(false);
    expect("saved" in on).toBe(false);
    // Switched on, its posts come out of the budget first.
    expect(on.feedLimit).toBeLessThanOrEqual(off.feedLimit!);
  });

  it("keeps hand-picked communities first, de-duplicated", () => {
    const mine = {
      id: "lemmy:l:community:mine",
      handle: "mine",
      source: "lemmy",
    };
    const plan = planSmartPack({
      ...base,
      budgetMB: 1000,
      current: [mine],
      favorites: [fav(1)[0], mine],
    });
    expect(plan.communities?.map((c) => c.id)).toEqual([mine.id, fav(1)[0].id]);
  });
});

describe("ETA, sizes, freshness", () => {
  it("projects time left from the measured per-thread rate", () => {
    // 10 fetched threads in 10 s → 1 s each; 30 still to fetch.
    expect(packEtaMs({ fetched: 10, workMs: 10_000, toFetch: 30 })).toBe(
      30_000,
    );
    // No thread fetched yet: no rate, no guess.
    expect(packEtaMs({ fetched: 0, workMs: 0, toFetch: 40 })).toBeNull();
    expect(packEtaMs({})).toBeNull();
    // Counts down between reports, by at most one thread's worth.
    expect(
      packEtaMs(
        { fetched: 10, workMs: 10_000, toFetch: 30, at: 50_000 },
        50_400,
      ),
    ).toBe(29_600);
    expect(
      packEtaMs(
        { fetched: 10, workMs: 10_000, toFetch: 30, at: 50_000 },
        90_000,
      ),
    ).toBe(29_000);
    expect(etaLabel(30_000)).toBe("less than a minute left");
    expect(etaLabel(4 * 60_000)).toBe("about 4 minutes left");
    expect(etaLabel(60_000)).toBe("about 1 minute left");
    expect(etaLabel(null)).toBeNull();
  });

  it("formats bytes for people", () => {
    expect(formatBytes(0)).toBe("0 KB");
    expect(formatBytes(820 * 1024)).toBe("820 KB");
    expect(formatBytes(148 * MB)).toBe("148 MB");
    expect(formatBytes(1.2 * 1024 * MB)).toBe("1.2 GB");
    expect(formatBytes(1024 * MB)).toBe("1 GB");
  });

  it("labels freshness, flagging the 7-day image-cache horizon", () => {
    expect(packFreshness(0, 2 * HOUR)).toBe("fresh");
    expect(packFreshness(0, 12 * HOUR)).toBe("aging");
    expect(packFreshness(0, 3 * DAY)).toBe("stale");
    expect(packFreshness(0, 6 * DAY + 1)).toBe("old");
  });

  it("an interrupted first pack is incomplete, never fresh", () => {
    const rows = [{ id: "a", packedAt: HOUR } as PackedItem];
    const session = { startedAt: HOUR, complete: false, reason: "stopped" };
    expect(
      manifestFreshness(
        { packedAt: 0, items: rows, session } as PackManifest,
        2 * HOUR,
      ),
    ).toBe("incomplete");
    // An interrupted REFRESH keeps the last completed pack's age.
    expect(
      manifestFreshness(
        { packedAt: HOUR, items: rows, session } as PackManifest,
        2 * HOUR,
      ),
    ).toBe("fresh");
  });
});

describe("auto-delete", () => {
  const manifest = {
    packedAt: 1,
    items: [{ id: "a" } as PackedItem],
  };
  const now = 8 * DAY;
  it("deletes only past the chosen age, online, idle", () => {
    expect(
      shouldExpirePack({
        manifest,
        expireDays: 7,
        now,
        online: true,
        packing: false,
      }),
    ).toBe(true);
    expect(
      shouldExpirePack({
        manifest,
        expireDays: 14,
        now,
        online: true,
        packing: false,
      }),
    ).toBe(false);
    expect(
      shouldExpirePack({
        manifest,
        expireDays: 0,
        now,
        online: true,
        packing: false,
      }),
    ).toBe(false);
  });

  it("never while offline (a long trip keeps its pack) or mid-pack", () => {
    expect(
      shouldExpirePack({
        manifest,
        expireDays: 7,
        now,
        online: false,
        packing: false,
      }),
    ).toBe(false);
    expect(
      shouldExpirePack({
        manifest,
        expireDays: 7,
        now,
        online: true,
        packing: true,
      }),
    ).toBe(false);
  });
});

describe("packPrefs migration", () => {
  it("older stored prefs gain the new fields with safe defaults", () => {
    const store = (
      globalThis as unknown as { __mmkvById: Map<string, Map<string, string>> }
    ).__mmkvById.get("janus.packPrefs.v1")!;
    store.set(
      "prefs",
      JSON.stringify({
        readLater: false,
        feedLimit: 100,
        autoRefresh: "background",
      }),
    );
    expect(getPackPrefs()).toEqual({
      ...DEFAULT_PACK_PREFS,
      readLater: false,
      feedLimit: 100,
      autoRefresh: "background",
      saved: false,
      budgetMB: 0,
      expireDays: 0,
    });
    store.set("prefs", JSON.stringify({ budgetMB: -5, expireDays: "x" }));
    expect(getPackPrefs()).toMatchObject({ budgetMB: 0, expireDays: 0 });
    expect(setPackPrefs({ budgetMB: 300 }).budgetMB).toBe(300);
  });
});

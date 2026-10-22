import {
  PACK_RATE_LIMIT_COOLDOWN_MS,
  PACK_STALE_MS,
  isPackStale,
  packAgeMs,
  shouldAutoRefresh,
} from "../packAutoRefresh";
import type { PackManifest, PackStopReason } from "../offlinePack";

const NOW = 1_000_000_000_000;
const manifest = (ageMs: number, items = 1): PackManifest => ({
  packedAt: NOW - ageMs,
  items: Array.from({ length: items }, (_v, i) => ({ id: `p${i}` })) as any,
});

describe("pack age + staleness", () => {
  it("treats a missing manifest as infinitely old", () => {
    expect(packAgeMs(null, NOW)).toBe(Infinity);
    expect(isPackStale(null, NOW)).toBe(true);
  });

  it("is stale only past the threshold", () => {
    expect(isPackStale(manifest(PACK_STALE_MS - 1000), NOW)).toBe(false);
    expect(isPackStale(manifest(PACK_STALE_MS + 1000), NOW)).toBe(true);
  });
});

describe("shouldAutoRefresh", () => {
  const base = {
    mode: "onOpen" as const,
    manifest: manifest(PACK_STALE_MS + 1000),
    now: NOW,
    online: true,
    packing: false,
  };

  it("refreshes a stale pack when opted in, online, idle", () => {
    expect(shouldAutoRefresh(base)).toBe(true);
  });

  it("never refreshes when the mode is off", () => {
    expect(shouldAutoRefresh({ ...base, mode: "off" })).toBe(false);
  });

  it("background mode also refreshes a stale pack (superset of onOpen)", () => {
    expect(shouldAutoRefresh({ ...base, mode: "background" })).toBe(true);
    // ...but still respects every other gate.
    expect(
      shouldAutoRefresh({ ...base, mode: "background", packing: true }),
    ).toBe(false);
  });

  it("holds off when offline or already packing", () => {
    expect(shouldAutoRefresh({ ...base, online: false })).toBe(false);
    expect(shouldAutoRefresh({ ...base, packing: true })).toBe(false);
  });

  it("won't conjure a pack from nothing (no/empty manifest)", () => {
    expect(shouldAutoRefresh({ ...base, manifest: null })).toBe(false);
    expect(shouldAutoRefresh({ ...base, manifest: manifest(99e9, 0) })).toBe(
      false,
    );
  });

  it("leaves a fresh pack alone", () => {
    expect(
      shouldAutoRefresh({ ...base, manifest: manifest(PACK_STALE_MS - 1000) }),
    ).toBe(false);
  });
});

describe("shouldAutoRefresh: a cut-off pack finishes itself", () => {
  const open = (
    reason: PackStopReason | undefined,
    ageMs = 60_000,
  ): PackManifest => ({
    ...manifest(1000), // the last finished pack is fresh
    session: {
      startedAt: NOW - ageMs - 1,
      complete: false,
      endedAt: NOW - ageMs,
      reason,
    },
  });
  const ask = (m: PackManifest, over: object = {}) =>
    shouldAutoRefresh({
      mode: "background",
      manifest: m,
      now: NOW,
      online: true,
      packing: false,
      ...over,
    });

  it("continues one that lost signal, was backgrounded or killed, however fresh", () => {
    expect(ask(open("offline"))).toBe(true);
    expect(ask(open("background"))).toBe(true);
    expect(ask(open(undefined))).toBe(true);
  });

  it("finishes it on cellular too, but routine refreshes wait for Wi-Fi", () => {
    expect(ask(open("offline"), { cellular: true })).toBe(true);
    const stale = manifest(PACK_STALE_MS + 1000);
    expect(ask(stale, { cellular: true })).toBe(false);
    expect(ask(stale, { cellular: true, allowCellular: true })).toBe(true);
    expect(ask(stale)).toBe(true);
  });

  it("still respects Stop, the rate-limit cooldown, offline and off", () => {
    expect(ask(open("stopped"))).toBe(false);
    expect(ask(open("rateLimited"))).toBe(false);
    expect(ask(open("rateLimited", PACK_RATE_LIMIT_COOLDOWN_MS + 1))).toBe(
      true,
    );
    expect(ask(open("offline"), { online: false })).toBe(false);
    expect(ask(open("offline"), { mode: "off" })).toBe(false);
  });
});

describe("shouldAutoRefresh: Keep a pack builds the first one", () => {
  const ask = (manifest: PackManifest | null, over: object = {}) =>
    shouldAutoRefresh({
      mode: "background",
      manifest,
      now: NOW,
      online: true,
      packing: false,
      keepPack: true,
      ...over,
    });

  it("builds one from nothing, on Wi-Fi, only when asked", () => {
    expect(ask(null)).toBe(true);
    expect(ask(null, { keepPack: false })).toBe(false);
    expect(ask(null, { cellular: true })).toBe(false);
    expect(ask(null, { cellular: true, allowCellular: true })).toBe(true);
    expect(ask(null, { mode: "off" })).toBe(false);
  });

  it("an empty run or a Stop on the first build holds for a staleness window", () => {
    expect(ask(manifest(60_000, 0))).toBe(false);
    expect(ask(manifest(PACK_STALE_MS + 1, 0))).toBe(true);
    const stopped: PackManifest = {
      packedAt: 0,
      items: [],
      session: {
        startedAt: NOW - 2000,
        complete: false,
        endedAt: NOW - 1000,
        reason: "stopped",
      },
    };
    expect(ask(stopped)).toBe(false);
    // Cut off before anything landed (left the app): picked up again.
    expect(
      ask({
        ...stopped,
        session: { ...stopped.session!, reason: "background" },
      }),
    ).toBe(true);
  });
});

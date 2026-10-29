import {
  BATCH_DELAY_MS,
  MIN_BATCH_INTERVAL_MS,
  FAILURE_TTL_MS,
  ICON_TTL_MS,
  NO_ICON_TTL_MS,
  peekCommunityIcon,
  rememberCommunityIcons,
  requestCommunityIcon,
  resolveCommunityIcons,
  seedCommunityIcons,
} from "../communityIcons";
import { buildId, type JanusId } from "../../core/ids";

const rid = (name: string) =>
  buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "community",
    nativeId: name,
  });
const ICON = (name: string) => `https://styles.redditmedia.com/${name}.png`;

type IconsFn = (
  ids: JanusId[],
  opts?: { signal?: AbortSignal; notAsked?: (ids: JanusId[]) => void },
) => Promise<Record<string, string | null>>;

function fakeAdapter(impl: IconsFn, instance = "www.reddit.com") {
  const getCommunityIcons = jest.fn(impl);
  return { source: "reddit" as const, instance, getCommunityIcons };
}

/** Let the coalescing timer fire and the batch's promise chain settle. */
async function flushBatch() {
  jest.advanceTimersByTime(BATCH_DELAY_MS + 1);
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-10-01T00:00:00Z"));
});
afterEach(() => {
  jest.useRealTimers();
});

describe("community icon cache", () => {
  it("remembers http icons only and peeks them synchronously", () => {
    rememberCommunityIcons([
      { id: rid("aww"), icon: ICON("aww") },
      { id: rid("pics"), icon: undefined },
      { id: rid("bad"), icon: "data:image/png;base64,xx" },
    ]);
    expect(peekCommunityIcon(rid("aww"))).toEqual({ icon: ICON("aww") });
    // Reddit names are case-insensitive.
    expect(peekCommunityIcon(rid("AWW"))).toEqual({ icon: ICON("aww") });
    expect(peekCommunityIcon(rid("pics"))).toBeUndefined();
    expect(peekCommunityIcon(rid("bad"))).toBeUndefined();
  });

  it("seeds from posts, profile comments and communities", () => {
    seedCommunityIcons([
      { title: "p", community: { id: rid("a"), icon: ICON("a") } },
      { body: {}, context: { community: { id: rid("b"), icon: ICON("b") } } },
      { id: rid("c"), icon: ICON("c"), name: "c" },
      null,
      42,
    ]);
    expect(peekCommunityIcon(rid("a"))?.icon).toBe(ICON("a"));
    expect(peekCommunityIcon(rid("b"))?.icon).toBe(ICON("b"));
    expect(peekCommunityIcon(rid("c"))?.icon).toBe(ICON("c"));
  });

  it("expires a known icon after its TTL", () => {
    rememberCommunityIcons([{ id: rid("aww"), icon: ICON("aww") }]);
    jest.setSystemTime(Date.now() + ICON_TTL_MS - 1000);
    expect(peekCommunityIcon(rid("aww"))?.icon).toBe(ICON("aww"));
    jest.setSystemTime(Date.now() + 2000);
    expect(peekCommunityIcon(rid("aww"))).toBeUndefined();
  });
});

describe("community icon resolver", () => {
  it("a cache hit never touches the network", async () => {
    rememberCommunityIcons([{ id: rid("aww"), icon: ICON("aww") }]);
    const adapter = fakeAdapter(async () => ({}));
    const out = await resolveCommunityIcons(adapter, [rid("aww")]);
    expect(out[rid("aww")]).toBe(ICON("aww"));
    expect(adapter.getCommunityIcons).not.toHaveBeenCalled();
  });

  it("batches misses from one tick into a single de-duplicated call", async () => {
    const adapter = fakeAdapter(async (ids) =>
      Object.fromEntries(ids.map((id) => [id, ICON(id.split(":")[3])])),
    );
    const a = jest.fn();
    const b = jest.fn();
    const a2 = jest.fn();
    requestCommunityIcon(adapter, rid("a"), a);
    requestCommunityIcon(adapter, rid("b"), b);
    requestCommunityIcon(adapter, rid("a"), a2); // same id → same request
    await flushBatch();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
    expect(adapter.getCommunityIcons.mock.calls[0][0]).toEqual([
      rid("a"),
      rid("b"),
    ]);
    expect(a).toHaveBeenCalledWith(ICON("a"));
    expect(a2).toHaveBeenCalledWith(ICON("a"));
    expect(b).toHaveBeenCalledWith(ICON("b"));
    // Written through to the cache.
    expect(peekCommunityIcon(rid("b"))?.icon).toBe(ICON("b"));
  });

  it("a request made while one is in flight joins it", async () => {
    let release!: (v: Record<string, string | null>) => void;
    const adapter = fakeAdapter(
      () => new Promise((resolve) => (release = resolve)),
    );
    const first = jest.fn();
    const second = jest.fn();
    requestCommunityIcon(adapter, rid("a"), first);
    await flushBatch();
    requestCommunityIcon(adapter, rid("a"), second);
    await flushBatch();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
    release({ [rid("a")]: ICON("a") });
    await flushBatch();
    expect(first).toHaveBeenCalledWith(ICON("a"));
    expect(second).toHaveBeenCalledWith(ICON("a"));
  });

  it("'no icon' is cached for a day; a failed lookup only briefly", async () => {
    const adapter = fakeAdapter(async () => ({ [rid("plain")]: null }));
    const out = await (async () => {
      const p = resolveCommunityIcons(adapter, [rid("plain"), rid("gone")]);
      await flushBatch();
      return p;
    })();
    expect(out).toEqual({
      [rid("plain")]: undefined,
      [rid("gone")]: undefined,
    });
    expect(peekCommunityIcon(rid("plain"))).toEqual({ icon: undefined });
    expect(peekCommunityIcon(rid("gone"))).toEqual({ icon: undefined });

    jest.setSystemTime(Date.now() + FAILURE_TTL_MS + 1000);
    expect(peekCommunityIcon(rid("gone"))).toBeUndefined(); // retry allowed
    expect(peekCommunityIcon(rid("plain"))).toEqual({ icon: undefined });
    jest.setSystemTime(Date.now() + NO_ICON_TTL_MS);
    expect(peekCommunityIcon(rid("plain"))).toBeUndefined();
  });

  it("a thrown lookup resolves to no icon instead of rejecting", async () => {
    const adapter = fakeAdapter(async () => {
      throw new Error("HTTP 500");
    });
    const p = resolveCommunityIcons(adapter, [rid("a")]);
    await flushBatch();
    await expect(p).resolves.toEqual({ [rid("a")]: undefined });
    expect(peekCommunityIcon(rid("a"))).toEqual({ icon: undefined });
  });

  it("cancelling the last waiter aborts the in-flight request", async () => {
    let signal: AbortSignal | undefined;
    const adapter = fakeAdapter(
      (_ids, opts) =>
        new Promise((_resolve, reject) => {
          signal = opts?.signal;
          opts?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    const one = jest.fn();
    const two = jest.fn();
    const cancelOne = requestCommunityIcon(adapter, rid("a"), one);
    const cancelTwo = requestCommunityIcon(adapter, rid("b"), two);
    await flushBatch();
    cancelOne();
    expect(signal?.aborted).toBe(false); // b is still wanted
    cancelTwo();
    expect(signal?.aborted).toBe(true);
    await flushBatch();
    expect(one).not.toHaveBeenCalled();
    expect(two).not.toHaveBeenCalled();
    // An aborted lookup isn't cached as "no icon" — a later visit retries.
    expect(peekCommunityIcon(rid("a"))).toBeUndefined();
  });

  it("cancelling before the batch fires drops the id", async () => {
    const adapter = fakeAdapter(async () => ({}));
    const cancel = requestCommunityIcon(adapter, rid("a"), jest.fn());
    cancel();
    await flushBatch();
    expect(adapter.getCommunityIcons).not.toHaveBeenCalled();
  });

  it("caps concurrent batches", async () => {
    let active = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    const impl: IconsFn = () => {
      active++;
      peak = Math.max(peak, active);
      return new Promise((resolve) =>
        releases.push(() => {
          active--;
          resolve({});
        }),
      );
    };
    const adapters = ["a.example", "b.example", "c.example"].map((inst) =>
      fakeAdapter(impl, inst),
    );
    adapters.forEach((ad, i) =>
      requestCommunityIcon(ad, rid(`s${i}`), jest.fn()),
    );
    await flushBatch();
    expect(peak).toBe(2);
    expect(releases).toHaveLength(2);
    releases.shift()!();
    await flushBatch();
    expect(releases).toHaveLength(2); // the third started once a slot freed
    releases.forEach((r) => r());
    await flushBatch();
    expect(peak).toBe(2);
  });

  it("one origin flushes at most every MIN_BATCH_INTERVAL_MS", async () => {
    const adapter = fakeAdapter(async (ids) =>
      Object.fromEntries(ids.map((id) => [id, ICON(id.split(":")[3])])),
    );
    requestCommunityIcon(adapter, rid("a"), jest.fn());
    await flushBatch();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
    // Rows mounting right after: held, then sent together in ONE batch.
    requestCommunityIcon(adapter, rid("b"), jest.fn());
    await flushBatch();
    requestCommunityIcon(adapter, rid("c"), jest.fn());
    await flushBatch();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(MIN_BATCH_INTERVAL_MS);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(2);
    expect(adapter.getCommunityIcons.mock.calls[1][0]).toEqual([
      rid("b"),
      rid("c"),
    ]);
  });

  it("asks a background-priority view of the adapter", async () => {
    const tiers: string[] = [];
    const base = fakeAdapter(async () => ({}));
    const adapter = {
      ...base,
      withPriority(p: string) {
        tiers.push(p);
        return base;
      },
    };
    requestCommunityIcon(adapter, rid("a"), jest.fn());
    await flushBatch();
    expect(tiers).toEqual(["background"]);
    expect(base.getCommunityIcons).toHaveBeenCalledTimes(1);
  });

  it("ids the adapter didn't get to wait for its next batch, uncached", async () => {
    // Like Reddit's app API: a few names a call, the rest handed back.
    const adapter = fakeAdapter(async (ids, opts) => {
      opts?.notAsked?.(ids.slice(2));
      return Object.fromEntries(
        ids.slice(0, 2).map((id) => [id, ICON(id.split(":")[3])]),
      );
    });
    const names = ["a", "b", "c", "d", "e"];
    const heard = names.map(() => jest.fn());
    names.forEach((n, i) => requestCommunityIcon(adapter, rid(n), heard[i]));
    await flushBatch();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
    expect(heard[0]).toHaveBeenCalledWith(ICON("a"));
    expect(heard[1]).toHaveBeenCalledWith(ICON("b"));
    expect(heard[2]).not.toHaveBeenCalled();
    // Not asked isn't "couldn't tell": nothing is cached for it.
    expect(peekCommunityIcon(rid("c"))).toBeUndefined();

    // The next batch asks them, once the origin may flush again.
    jest.advanceTimersByTime(MIN_BATCH_INTERVAL_MS);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(adapter.getCommunityIcons.mock.calls[1][0]).toEqual([
      rid("c"),
      rid("d"),
      rid("e"),
    ]);
    jest.advanceTimersByTime(MIN_BATCH_INTERVAL_MS);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(3);
    names.forEach((n, i) => expect(heard[i]).toHaveBeenCalledWith(ICON(n)));
  });

  it("a call that asked nothing at all can't send them round again", async () => {
    const adapter = fakeAdapter(async (ids, opts) => {
      opts?.notAsked?.(ids);
      return {};
    });
    const heard = jest.fn();
    requestCommunityIcon(adapter, rid("a"), heard);
    await flushBatch();
    jest.advanceTimersByTime(MIN_BATCH_INTERVAL_MS);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(undefined);
    expect(peekCommunityIcon(rid("a"))).toEqual({ icon: undefined });
  });

  it("an id handed back is dropped when its last waiter leaves", async () => {
    const adapter = fakeAdapter(async (ids, opts) => {
      opts?.notAsked?.(ids.slice(1));
      return { [ids[0]]: ICON("a") };
    });
    requestCommunityIcon(adapter, rid("a"), jest.fn());
    const cancel = requestCommunityIcon(adapter, rid("b"), jest.fn());
    await flushBatch();
    cancel();
    jest.advanceTimersByTime(MIN_BATCH_INTERVAL_MS);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(adapter.getCommunityIcons).toHaveBeenCalledTimes(1);
  });

  it("an adapter without getCommunityIcons resolves to nothing", async () => {
    const out = await resolveCommunityIcons(
      { source: "lemmy", instance: "x" },
      [rid("a")],
    );
    expect(out).toEqual({ [rid("a")]: undefined });
  });
});

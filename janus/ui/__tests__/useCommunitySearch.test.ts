import React from "react";
import { act, renderHook } from "@testing-library/react-native";
import {
  mergeSearchResults,
  SOURCE_TIMEOUT_MS,
  useCommunitySearch,
} from "../useCommunitySearch";
import { AdapterProvider } from "../AdapterContext";
import { makeAdapters } from "./testUtils";
import type { Community } from "../../core/model";
import type { Page, PageRequest } from "../../core/pagination";

function com(
  id: string,
  dedupKey: string,
  source: "reddit" | "lemmy",
  instance: string,
  handle: string,
): Community {
  return {
    id,
    dedupKey,
    source,
    instance,
    name: handle.split("@")[0],
    handle,
  } as unknown as Community;
}

describe("mergeSearchResults", () => {
  it("round-robins sources and collapses federated copies by dedupKey", () => {
    const reddit = [com("r1", "t5_a", "reddit", "www.reddit.com", "r/linux")];
    // lemmy.ml's own copy, and lemmy.world's mirror of the same community.
    const ml = [
      com("m1", "https://lemmy.ml/c/linux", "lemmy", "lemmy.ml", "linux"),
    ];
    const world = [
      com(
        "w1",
        "https://lemmy.ml/c/linux",
        "lemmy",
        "lemmy.world",
        "linux@lemmy.ml",
      ),
      com("w2", "https://lemmy.world/c/tech", "lemmy", "lemmy.world", "tech"),
    ];
    const out = mergeSearchResults([reddit, world, ml]);
    expect(out.map((c) => c.id)).toEqual(["r1", "m1", "w2"]);
  });

  it("prefers the copy fetched through a signed-in instance", () => {
    const ml = [com("m1", "k", "lemmy", "lemmy.ml", "linux")];
    const world = [com("w1", "k", "lemmy", "lemmy.world", "linux@lemmy.ml")];
    const out = mergeSearchResults([ml, world], new Set(["lemmy.world"]));
    expect(out.map((c) => c.id)).toEqual(["w1"]);
  });
});

describe("useCommunitySearch (progressive, time-boxed)", () => {
  const redditHit = com("r1", "t5_a", "reddit", "www.reddit.com", "r/linux");
  const lemmyHit = com(
    "l1",
    "https://lemmy.world/c/linux",
    "lemmy",
    "lemmy.world",
    "linux",
  );

  function setup(
    reddit: (q: string, p: PageRequest) => Promise<Page<Community>>,
    lemmy: (q: string, p: PageRequest) => Promise<Page<Community>>,
  ) {
    const adapters = makeAdapters({
      reddit: { searchCommunities: jest.fn(reddit) },
      lemmy: { searchCommunities: jest.fn(lemmy) },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(
        AdapterProvider,
        {
          adapters,
          initialSource: "lemmy",
          initialScope: "all",
        } as React.ComponentProps<typeof AdapterProvider>,
        children,
      );
    const hook = renderHook(
      ({ q }: { q: string }) => useCommunitySearch(q, { debounceMs: 10 }),
      { wrapper, initialProps: { q: "linux" } },
    );
    return { hook, adapters };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("shows Reddit's results without waiting for a hung Lemmy instance", async () => {
    let lemmySignal: AbortSignal | undefined;
    const { hook } = setup(
      async () => ({ items: [redditHit] }),
      // Ignores its signal and never answers (an unreachable instance).
      (_q, p) => {
        lemmySignal = p.signal;
        return new Promise(() => {});
      },
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(hook.result.current.results.map((c) => c.id)).toEqual(["r1"]);
    expect(hook.result.current.loading).toBe(true); // Lemmy still pending
    await act(async () => {
      jest.advanceTimersByTime(SOURCE_TIMEOUT_MS);
    });
    expect(lemmySignal?.aborted).toBe(true);
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.error).toBeUndefined();
    expect(hook.result.current.results.map((c) => c.id)).toEqual(["r1"]);
  });

  it("merges later sources in as they answer", async () => {
    let answerLemmy: (p: Page<Community>) => void = () => {};
    const { hook } = setup(
      async () => ({ items: [redditHit] }),
      () => new Promise((r) => (answerLemmy = r)),
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(hook.result.current.results).toHaveLength(1);
    await act(async () => answerLemmy({ items: [lemmyHit] }));
    expect(hook.result.current.results.map((c) => c.id)).toEqual(["r1", "l1"]);
    expect(hook.result.current.loading).toBe(false);
  });

  it("errors only when every source failed or timed out", async () => {
    const { hook } = setup(
      async () => {
        throw new Error("offline");
      },
      () => new Promise(() => {}),
    );
    await act(async () => {
      jest.advanceTimersByTime(10 + SOURCE_TIMEOUT_MS);
    });
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.error).toMatch(/Couldn't search/);
  });

  it("aborts the previous query's requests when the query changes", async () => {
    const signals: AbortSignal[] = [];
    const { hook } = setup(
      (_q, p) => {
        signals.push(p.signal!);
        return new Promise(() => {});
      },
      async () => ({ items: [] }),
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    hook.rerender({ q: "linux mint" });
    expect(signals[0].aborted).toBe(true);
  });
});

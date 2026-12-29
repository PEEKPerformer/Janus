import React from "react";
import { act, renderHook } from "@testing-library/react-native";
import {
  keepPlaces,
  mergeSearchResults,
  isQuietlyUnavailable,
  nameMatchTier,
  SOURCE_TIMEOUT_MS,
  useCommunitySearch,
} from "../useCommunitySearch";
import { ForbiddenError, NetworkError } from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import { AdapterProvider } from "../AdapterContext";
import { makeAdapters, makeMockAdapter } from "./testUtils";
import type { Community } from "../../core/model";
import type { Page, PageRequest } from "../../core/pagination";

function com(
  id: string,
  dedupKey: string,
  source: "reddit" | "lemmy" | "hn",
  instance: string,
  handle: string,
  subscriberCount?: number,
): Community {
  return {
    id,
    dedupKey,
    source,
    instance,
    name: handle.split("@")[0],
    handle,
    subscriberCount,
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

describe("ranking", () => {
  const lem = (id: string, handle: string, subs?: number) =>
    com(id, `k-${id}`, "lemmy", "lemmy.world", handle, subs);

  it("tiers exact name, then prefix, then the rest", () => {
    expect(nameMatchTier(lem("a", "linux"), "Linux")).toBe(0);
    expect(nameMatchTier(lem("a", "linux@lemmy.ml"), "!linux")).toBe(0);
    expect(
      nameMatchTier(com("r", "t5", "reddit", "x", "r/linux"), "r/linux"),
    ).toBe(0);
    expect(nameMatchTier(lem("a", "linuxmemes"), "linux")).toBe(1);
    expect(nameMatchTier(lem("a", "gnulinux"), "linux")).toBe(2);
    // A host-qualified query is exact only for that home instance.
    expect(nameMatchTier(lem("a", "linux@lemmy.ml"), "linux@lemmy.ml")).toBe(0);
    expect(nameMatchTier(lem("a", "linux"), "linux@lemmy.ml")).toBe(1);
  });

  it("exact > prefix > by members desc, unknown and zero counts last", () => {
    const out = mergeSearchResults(
      [
        [lem("dead", "linux_empty", 0), lem("big", "gnulinux", 90_000)],
        [lem("pre", "linuxmemes", 5), lem("exact", "linux", 1)],
        [lem("mid", "asklinux", 400), lem("unk", "linuxhelp")],
      ],
      new Set(),
      "linux",
    );
    expect(out.map((c) => c.id)).toEqual([
      "exact",
      "pre", // prefix, 5 members
      "dead", // prefix, 0 members → after known counts
      "unk", // prefix, unknown (ties keep merge order)
      "big",
      "mid",
    ]);
  });

  it("keeps on-screen order stable as later sources arrive (insert by rank)", () => {
    const a = [lem("a1", "linuxa", 50), lem("a2", "linuxb", 50)];
    const b = [lem("b1", "linuxc", 50), lem("b2", "linuxd", 10_000)];
    const first = mergeSearchResults([a, []], new Set(), "linux");
    const later = mergeSearchResults([a, b], new Set(), "linux");
    expect(first.map((c) => c.id)).toEqual(["a1", "a2"]);
    // a1 stays before a2; b's results slot in at their rank.
    expect(later.map((c) => c.id)).toEqual(["b2", "a1", "b1", "a2"]);
  });
});

describe("keepPlaces", () => {
  it("adds new rows below, and swaps in a better copy where it is", () => {
    const row = (id: string, key: string) =>
      com(id, key, "lemmy", "lemmy.world", id);
    const out = keepPlaces(
      [row("mirror", "a"), row("b", "b")],
      [row("new", "c"), row("b", "b"), row("own", "a")],
    );
    expect(out.map((c) => c.id)).toEqual(["own", "b", "new"]);
  });
});

describe("isQuietlyUnavailable", () => {
  const adapter = (source: "reddit" | "lemmy", isGuest: boolean) =>
    ({ source, account: { isGuest } }) as unknown as SourceAdapter;
  it("only a guest Reddit refusing search is skipped quietly", () => {
    expect(
      isQuietlyUnavailable(adapter("reddit", true), new ForbiddenError()),
    ).toBe(true);
    // Signed in, a 403 is a real failure; so is any other error, or Lemmy.
    expect(
      isQuietlyUnavailable(adapter("reddit", false), new ForbiddenError()),
    ).toBe(false);
    expect(
      isQuietlyUnavailable(adapter("reddit", true), new NetworkError("x")),
    ).toBe(false);
    expect(
      isQuietlyUnavailable(adapter("lemmy", true), new ForbiddenError()),
    ).toBe(false);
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
    scope: "all" | "reddit" | "lemmy" = "all",
    hn: SourceAdapter | null = null,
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
      ({ q }: { q: string }) =>
        useCommunitySearch(q, { debounceMs: 10, scope, hn }),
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

  it("ranks a late exact match first, until the reader starts scrolling", async () => {
    const fan = com("l2", "k2", "lemmy", "lemmy.world", "linuxfans", 9);
    const answers: ((p: Page<Community>) => void)[] = [];
    const { hook } = setup(
      () => new Promise((r) => answers.push(r)),
      async () => ({ items: [fan] }),
    );
    const ids = () => hook.result.current.results.map((c) => c.id);
    const wait = () => act(async () => jest.advanceTimersByTime(10));
    // Dragged before anything is in: those were the last query's rows.
    hook.result.current.hold();
    await wait();
    await act(async () => answers[0]({ items: [redditHit] }));
    expect(ids()).toEqual(["r1", "l2"]);

    hook.rerender({ q: "linu" });
    await wait();
    expect(ids()).toEqual(["l2"]);
    hook.result.current.hold();
    await act(async () => answers[1]({ items: [redditHit] }));
    expect(ids()).toEqual(["l2", "r1"]);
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

  it("Hacker News having no such list doesn't hide that the rest failed", async () => {
    const down = async () => {
      throw new NetworkError("offline");
    };
    const list = com("hn1", "hn1", "hn", "news.ycombinator.com", "Ask HN");
    const run = async (items: Community[]) => {
      const hn = makeMockAdapter("hn", {
        searchCommunities: async () => ({ items }),
      });
      const { hook } = setup(down, down, "all", hn);
      await act(async () => {
        jest.advanceTimersByTime(10);
      });
      return hook.result.current;
    };
    const none = await run([]);
    expect(none.error).toMatch(/Couldn't search/);
    expect(none.allFailed).toBe(true);
    // One of its lists is still an answer.
    const some = await run([list]);
    expect(some.error).toBeUndefined();
    expect(some.allFailed).toBe(false);
    expect(some.results).toEqual([list]);
  });

  it("skips guest Reddit quietly when it refuses search (403)", async () => {
    const { hook } = setup(
      async () => {
        throw new ForbiddenError();
      },
      async () => ({ items: [lemmyHit] }),
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.error).toBeUndefined();
    expect(hook.result.current.results.map((c) => c.id)).toEqual(["l1"]);
  });

  it("guest Reddit 403 alone isn't an error; a real failure alongside it is", async () => {
    const quiet = setup(
      async () => {
        throw new ForbiddenError();
      },
      async () => ({ items: [] }),
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(quiet.hook.result.current.error).toBeUndefined();
    expect(quiet.hook.result.current.results).toEqual([]);

    const broken = setup(
      async () => {
        throw new ForbiddenError();
      },
      async () => {
        throw new Error("offline");
      },
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(broken.hook.result.current.error).toMatch(/Couldn't search/);
  });

  it("a Reddit-only search (picker tab) for a guest settles empty, not errored", async () => {
    const { hook } = setup(
      async () => {
        throw new ForbiddenError();
      },
      async () => ({ items: [lemmyHit] }),
      "reddit",
    );
    await act(async () => {
      jest.advanceTimersByTime(10);
    });
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.error).toBeUndefined();
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.resultsQuery).toBe("linux");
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

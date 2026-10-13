import {
  originKeyOf,
  buildOriginChips,
  filterByOrigin,
  sortCommunities,
  dedupeCommunities,
  groupByLetter,
  letterOf,
  capOriginChips,
  matchesQuery,
  mergeSubscriptionResults,
  pickActiveCommunities,
  communityKey,
} from "../drawerData";
import type { Community } from "../../core/model";

function community(
  id: string,
  source: "reddit" | "lemmy",
  instance: string,
  name: string,
): Community {
  return { id, source, instance, name, handle: name } as unknown as Community;
}

const subs = [
  community("r1", "reddit", "www.reddit.com", "privacy"),
  community("r2", "reddit", "www.reddit.com", "linux"),
  community("h1", "lemmy", "hexbear.net", "technology"),
  community("m1", "lemmy", "lemmy.ml", "asklemmy"),
  community("m2", "lemmy", "lemmy.ml", "privacy"),
];

/** A federated community: fetched via one account's instance, but living on
 *  another — its home is in the "name@home" handle (Voyager's rule). */
function federated(
  id: string,
  fetchedFrom: string,
  name: string,
  home: string,
): Community {
  return {
    id,
    source: "lemmy",
    instance: fetchedFrom,
    name,
    handle: `${name}@${home}`,
  } as unknown as Community;
}

describe("originKeyOf", () => {
  it("keys reddit by source, local lemmy by instance", () => {
    expect(originKeyOf(subs[0])).toBe("reddit");
    expect(originKeyOf(subs[2])).toBe("hexbear.net");
  });

  it("keys a FEDERATED lemmy community by its home, not the fetching account", () => {
    // Subscribed via hexbear.net, but the community lives on lemmy.world —
    // the exact bug: it must badge as lemmy.world, never hexbear.net.
    const c = federated("x1", "hexbear.net", "technology", "lemmy.world");
    expect(originKeyOf(c)).toBe("lemmy.world");
  });
});

describe("origin grouping with a federated mix (all fetched via one account)", () => {
  // Everything fetched through the signed-in hexbear account, but a mix of
  // hexbear-local and federated communities.
  const mixed = [
    community("h1", "lemmy", "hexbear.net", "chapotraphouse"), // local handle
    federated("f1", "hexbear.net", "technology", "lemmy.world"),
    federated("f2", "hexbear.net", "asklemmy", "lemmy.ml"),
  ];
  it("chips separate the homes instead of collapsing to one account", () => {
    expect(buildOriginChips(mixed).map((c) => c.key)).toEqual([
      "all",
      "hexbear.net",
      "lemmy.ml",
      "lemmy.world",
    ]);
  });
  it("filtering by a federated home returns only that community", () => {
    expect(filterByOrigin(mixed, "lemmy.world").map((c) => c.id)).toEqual([
      "f1",
    ]);
  });
});

describe("buildOriginChips", () => {
  it("leads with All, then Reddit, then instances alphabetically", () => {
    const chips = buildOriginChips(subs);
    expect(chips.map((c) => c.key)).toEqual([
      "all",
      "reddit",
      "hexbear.net",
      "lemmy.ml",
    ]);
    expect(chips[0]).toEqual({ key: "all", label: "All", count: 5 });
    expect(chips.find((c) => c.key === "lemmy.ml")!.count).toBe(2);
  });

  it("only surfaces origins actually followed (no noise for single-instance users)", () => {
    const chips = buildOriginChips([subs[3], subs[4]]);
    expect(chips.map((c) => c.key)).toEqual(["all", "lemmy.ml"]);
  });
});

describe("filterByOrigin", () => {
  it("returns everything for 'all' and one origin otherwise", () => {
    expect(filterByOrigin(subs, "all")).toHaveLength(5);
    expect(filterByOrigin(subs, "reddit").map((c) => c.id)).toEqual([
      "r1",
      "r2",
    ]);
    expect(filterByOrigin(subs, "lemmy.ml").map((c) => c.id)).toEqual([
      "m1",
      "m2",
    ]);
  });
});

describe("sortCommunities", () => {
  it("merges sources into one alphabetised list", () => {
    expect(sortCommunities(subs).map((c) => c.name)).toEqual([
      "asklemmy",
      "linux",
      "privacy",
      "privacy",
      "technology",
    ]);
  });
});

describe("dedupeCommunities", () => {
  it("drops repeated ids", () => {
    expect(
      dedupeCommunities([subs[0], subs[0], subs[1]]).map((c) => c.id),
    ).toEqual(["r1", "r2"]);
  });
});

describe("groupByLetter", () => {
  it("buckets by first letter, keeps order, and puts non-letters under a trailing #", () => {
    const list = sortCommunities([
      community("a", "reddit", "www.reddit.com", "apple"),
      community("b", "reddit", "www.reddit.com", "Banana"),
      community("c", "reddit", "www.reddit.com", "3dprinting"),
      community("d", "reddit", "www.reddit.com", "avocado"),
      community("e", "lemmy", "lemmy.ml", "émigré"),
    ]);
    const secs = groupByLetter(list);
    expect(secs.map((s) => s.letter)).toEqual(["A", "B", "E", "#"]);
    expect(secs[0].items.map((c) => c.name)).toEqual(["apple", "avocado"]);
    expect(secs[3].items.map((c) => c.name)).toEqual(["3dprinting"]);
  });

  it("letterOf folds accents and case", () => {
    expect(letterOf("zebra")).toBe("Z");
    expect(letterOf("Ålesund")).toBe("A");
    expect(letterOf("_meta")).toBe("#");
    expect(letterOf("")).toBe("#");
  });
});

describe("capOriginChips", () => {
  const chips = [
    { key: "all", label: "All", count: 20 },
    { key: "reddit", label: "Reddit", count: 5 },
    { key: "a.org", label: "a.org", count: 1 },
    { key: "b.org", label: "b.org", count: 4 },
    { key: "c.org", label: "c.org", count: 3 },
    { key: "d.org", label: "d.org", count: 2 },
    { key: "e.org", label: "e.org", count: 5 },
  ];

  it("keeps All, Reddit and the busiest N instances; the rest overflow", () => {
    const { visible, overflow } = capOriginChips(chips, "all", 4);
    expect(visible.map((c) => c.key)).toEqual([
      "all",
      "reddit",
      "e.org",
      "b.org",
      "c.org",
      "d.org",
    ]);
    expect(overflow.map((c) => c.key)).toEqual(["a.org"]);
  });

  it("always shows the selected origin even if it would overflow", () => {
    const { visible, overflow } = capOriginChips(chips, "a.org", 4);
    expect(visible.map((c) => c.key)).toContain("a.org");
    expect(overflow).toHaveLength(0);
  });
});

describe("matchesQuery", () => {
  it("matches name, handle or title case-insensitively", () => {
    const c = {
      name: "technology",
      handle: "technology@lemmy.world",
      title: "Tech News",
    };
    expect(matchesQuery(c, "TECH")).toBe(true);
    expect(matchesQuery(c, "lemmy.world")).toBe(true);
    expect(matchesQuery(c, "news")).toBe(true);
    expect(matchesQuery(c, "linux")).toBe(false);
    expect(matchesQuery(c, "  ")).toBe(true);
  });
});

describe("mergeSubscriptionResults (D1)", () => {
  const r1 = community("r1", "reddit", "www.reddit.com", "privacy");
  const l1 = community("l1", "lemmy", "lemmy.ml", "asklemmy");
  const l2 = community("l2", "lemmy", "lemmy.ml", "linux");
  const h1 = community("h1", "lemmy", "hexbear.net", "technology");

  it("keeps a failed account's cached rows instead of dropping them", () => {
    const out = mergeSubscriptionResults(
      [
        { source: "reddit", instance: "www.reddit.com", ok: true, value: [r1] },
        { source: "lemmy", instance: "lemmy.ml", ok: false },
        { source: "lemmy", instance: "hexbear.net", ok: true, value: [] },
      ],
      [r1, l1, l2, h1],
    );
    expect(out.communities.map((c) => c.id).sort()).toEqual(["l1", "l2", "r1"]);
    expect(out.failed).toEqual([{ source: "lemmy", instance: "lemmy.ml" }]);
  });

  it("throws when every account failed, so the cache isn't overwritten", () => {
    expect(() =>
      mergeSubscriptionResults(
        [{ source: "reddit", instance: "www.reddit.com", ok: false }],
        [r1],
      ),
    ).toThrow();
  });

  it("returns empty for no accounts and dedupes fresh + kept rows", () => {
    expect(mergeSubscriptionResults([], [r1]).communities).toEqual([]);
    const out = mergeSubscriptionResults(
      [
        {
          source: "reddit",
          instance: "www.reddit.com",
          ok: true,
          value: [r1, r1],
        },
      ],
      undefined,
    );
    expect(out.communities).toHaveLength(1);
  });
});

describe("pickActiveCommunities", () => {
  const sub = (name: string, over: Partial<Community> = {}) =>
    ({
      id: `lemmy:lemmy.world:community:${name}`,
      source: "lemmy",
      instance: "lemmy.world",
      name,
      handle: name,
      isNSFW: false,
      ...over,
    }) as unknown as Community;
  const h = (c: Community, score: number) => ({ key: communityKey(c), score });
  const none = { shownIds: new Set<string>(), shownKeys: new Set<string>() };

  it("orders subscriptions by history score and caps the list", () => {
    const subs = ["a", "b", "c", "d"].map((n) => sub(n));
    const history = [h(subs[2], 9), h(subs[0], 5), h(subs[3], 1)];
    expect(
      pickActiveCommunities(subs, history, { ...none, excludeNsfw: true }).map(
        (c) => c.name,
      ),
    ).toEqual(["c", "a", "d"]);
    expect(
      pickActiveCommunities(subs, history, {
        ...none,
        excludeNsfw: true,
        limit: 2,
      }).map((c) => c.name),
    ).toEqual(["c", "a"]);
  });

  it("matches by identity across instances and skips what's already shown or NSFW", () => {
    const viaWorld = sub("tech", {
      id: "lemmy:lemmy.world:community:7",
      handle: "tech@lemmy.ml",
    } as Partial<Community>);
    const lewd = sub("lewd", { isNSFW: true } as Partial<Community>);
    const pinned = sub("pinned");
    const history = [
      { key: "lemmy:community:tech@lemmy.ml", score: 3 },
      h(lewd, 9),
      h(pinned, 8),
    ];
    const opts = {
      shownIds: new Set([pinned.id]),
      shownKeys: new Set<string>(),
      excludeNsfw: true,
    };
    expect(
      pickActiveCommunities([viaWorld, lewd, pinned], history, opts).map(
        (c) => c.name,
      ),
    ).toEqual(["tech"]);
    expect(
      pickActiveCommunities([viaWorld, lewd, pinned], history, {
        ...opts,
        excludeNsfw: false,
        shownKeys: new Set(["lemmy:community:tech@lemmy.ml"]),
      }).map((c) => c.name),
    ).toEqual(["lewd"]);
    expect(
      pickActiveCommunities([viaWorld], [], { ...opts, excludeNsfw: false }),
    ).toEqual([]);
  });
});

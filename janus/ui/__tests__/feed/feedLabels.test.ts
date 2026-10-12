import {
  deriveFeedLabels,
  sortLabels,
  type FeedLabelsInput,
} from "../../screens/feed/feedLabels";
import { makeMockAdapter } from "../testUtils";
import type { Community, Multireddit } from "../../../core/model";
import type { FeedGroup } from "../../../app/feedGroups";
import type { SortOption } from "../../../core/capabilities";

const reddit = makeMockAdapter("reddit");
const lemmy = makeMockAdapter("lemmy");
const lemmyMl = { ...makeMockAdapter("lemmy"), instance: "lemmy.ml" } as any;

const base: FeedLabelsInput = {
  community: null,
  communityAdapter: null,
  multi: null,
  group: null,
  effectiveMode: "all",
  mixed: false,
  multiOrigin: false,
  activePool: [lemmy],
  feedScope: "lemmy",
};

const community = (over: Partial<Community>) =>
  ({
    id: "c1",
    source: "lemmy",
    instance: "lemmy.world",
    name: "technology",
    handle: "technology",
    ...over,
  }) as Community;

describe("deriveFeedLabels", () => {
  it("a Reddit community: handle title, Reddit + members subtitle", () => {
    expect(
      deriveFeedLabels({
        ...base,
        community: community({
          source: "reddit",
          instance: "www.reddit.com",
          handle: "r/pics",
          subscriberCount: 1_200_000,
        }),
        communityAdapter: reddit,
      }),
    ).toEqual({
      targetLabel: "r/pics",
      sourceLabel: "Reddit",
      headerSubtitle: "Reddit · 1.2m members",
      headerSubtitleSpoken: "Reddit, 1.2 million members",
    });
  });

  it("a remote Lemmy community: titled by name, home instance below", () => {
    expect(
      deriveFeedLabels({
        ...base,
        community: community({
          handle: "workreform@lemmy.zip",
          subscriberCount: 18000,
        }),
        communityAdapter: lemmy,
      }),
    ).toEqual({
      targetLabel: "workreform",
      sourceLabel: "lemmy.world",
      headerSubtitle: "lemmy.zip · 18k members",
      headerSubtitleSpoken: "lemmy.zip, 18 thousand members",
    });
  });

  it("a local Lemmy community without a count: its instance alone", () => {
    expect(
      deriveFeedLabels({
        ...base,
        community: community({}),
        communityAdapter: lemmy,
      }).headerSubtitle,
    ).toBe("lemmy.world");
  });

  it("a multireddit", () => {
    const multi = {
      id: "m1",
      name: "news",
      communities: [{}, {}, {}],
    } as unknown as Multireddit;
    expect(deriveFeedLabels({ ...base, multi, activePool: [reddit] })).toEqual({
      targetLabel: "news",
      sourceLabel: "Multireddit · 3 subs",
      headerSubtitle: "Multireddit · 3 subs",
      headerSubtitleSpoken: "Multireddit · 3 subs",
    });
  });

  it("a group", () => {
    const group = {
      id: "g1",
      name: "Tech",
      members: [{}, {}],
    } as unknown as FeedGroup;
    expect(deriveFeedLabels({ ...base, group })).toEqual({
      targetLabel: "Tech",
      sourceLabel: "2 communities",
      headerSubtitle: "2 communities",
      headerSubtitleSpoken: "2 communities",
    });
  });

  it("a mixed pool", () => {
    expect(
      deriveFeedLabels({
        ...base,
        effectiveMode: "subscribed",
        mixed: true,
        multiOrigin: true,
        activePool: [reddit, lemmy],
        feedScope: "all",
      }),
    ).toEqual({
      targetLabel: "Subscribed",
      sourceLabel: "Reddit + Lemmy",
      headerSubtitle: "Reddit + Lemmy",
      headerSubtitleSpoken: "Reddit + Lemmy",
    });
  });

  it("several Lemmy instances", () => {
    expect(
      deriveFeedLabels({
        ...base,
        effectiveMode: "local",
        multiOrigin: true,
        activePool: [lemmy, lemmyMl],
      }),
    ).toEqual({
      targetLabel: "Local",
      sourceLabel: "2 Lemmy instances",
      headerSubtitle: "Lemmy",
      headerSubtitleSpoken: "Lemmy",
    });
  });

  it("one source: its instance (Lemmy) or Reddit", () => {
    expect(deriveFeedLabels(base)).toEqual({
      targetLabel: "All",
      sourceLabel: "lemmy.world",
      headerSubtitle: "lemmy.world",
      headerSubtitleSpoken: "lemmy.world",
    });
    expect(
      deriveFeedLabels({ ...base, activePool: [reddit], feedScope: "reddit" }),
    ).toEqual({
      targetLabel: "All",
      sourceLabel: "www.reddit.com",
      headerSubtitle: "Reddit",
      headerSubtitleSpoken: "Reddit",
    });
  });

  it("the guest starter home keeps the mode title and names itself below", () => {
    const starterHome = {
      id: "starter",
      name: "Your communities",
      members: [{}, {}, {}],
    } as unknown as FeedGroup;
    expect(
      deriveFeedLabels({
        ...base,
        effectiveMode: "subscribed",
        activePool: [],
        starterHome,
      }),
    ).toEqual({
      targetLabel: "Subscribed",
      sourceLabel: "Your communities · 3 communities",
      headerSubtitle: "Your communities · 3 communities",
      headerSubtitleSpoken: "Your communities · 3 communities",
    });
  });

  it("an empty pool falls back by scope", () => {
    expect(deriveFeedLabels({ ...base, activePool: [] })).toEqual({
      targetLabel: "All",
      sourceLabel: "Feed",
      headerSubtitle: "Lemmy",
      headerSubtitleSpoken: "Lemmy",
    });
    expect(
      deriveFeedLabels({ ...base, activePool: [], feedScope: "reddit" })
        .headerSubtitle,
    ).toBe("Reddit");
  });
});

describe("sortLabels", () => {
  const top = { id: "top", label: "Top", needsTimeWindow: true } as SortOption;
  const hot = { id: "hot", label: "Hot" } as SortOption;
  it("plain sort", () => {
    expect(sortLabels(hot, "hot")).toEqual({
      label: "Hot",
      a11yLabel: "Sort: Hot",
    });
  });
  it("windowed sort", () => {
    expect(sortLabels(top, "top", "week")).toEqual({
      label: "Top · Week",
      a11yLabel: "Sort: Top, This Week",
    });
  });
  it("unknown sort falls back to its raw id", () => {
    expect(sortLabels(undefined, "weird")).toEqual({
      label: "weird",
      a11yLabel: "Sort: weird",
    });
  });
});

/**
 * Hacker News as the third source, below the UI: always registered, never an
 * account, and never mistaken for Reddit or Lemmy where code asks "which".
 */
import { AccountManager } from "../AccountManager";
import { addressLabel, loadGroups, saveGroup } from "../feedGroups";
import { runPack } from "../packer";
import { clearPack, listPackedItems, packedFeedPage } from "../offlinePack";
import { parseShareUrl } from "../deepLinks";
import { planShare } from "../shareInto";
import { coerceSettings, DEFAULT_SETTINGS } from "../settingsStore";
import { adaptersForWatch } from "../../ui/runWatch";
import { createDemoHnAdapter } from "../../sources/demo/hn";
import { HN_INSTANCE, hnId } from "../../sources/hn";
import { originName, sourceName } from "../../core/ids";
import type { SourceAdapter } from "../../core/adapter";

const fake = (source: "reddit" | "lemmy", instance: string) =>
  ({
    source,
    instance,
    account: { id: `${source}:x`, isGuest: true, source, instance },
    capabilities: { sorts: { feed: [{ id: "hot" }], comment: [] } },
    getFeed: jest.fn(async () => ({ items: [] })),
  }) as unknown as SourceAdapter;

const at = { source: "hn", instance: HN_INSTANCE } as const;

describe("AccountManager with Hacker News", () => {
  const build = async (createHn?: () => SourceAdapter) => {
    const mgr = new AccountManager({
      factories: {
        createReddit: () => fake("reddit", "www.reddit.com"),
        createLemmy: (instance) => fake("lemmy", instance),
        createHn,
      },
      defaultLemmyInstance: "lemmy.world",
      ephemeral: true,
    });
    await mgr.init();
    return mgr;
  };

  it("registers one more adapter, which is nobody's account", async () => {
    const mgr = await build(createDemoHnAdapter);
    expect(mgr.hn()?.source).toBe("hn");
    expect(mgr.adapterForEntity(at)).toBe(mgr.hn());
    expect(mgr.accounts()).toEqual([]);
    expect(mgr.lemmyAdapters().map((a) => a.instance)).toEqual(["lemmy.world"]);
  });

  it("never hands a Hacker News id to Reddit", async () => {
    const mgr = await build();
    expect(mgr.hn()).toBeUndefined();
    expect(() => mgr.adapterForEntity(at)).toThrow("Hacker News");
  });
});

it("names each source, and a Lemmy thing by its instance", () => {
  expect((["reddit", "lemmy", "hn"] as const).map(sourceName)).toEqual([
    "Reddit",
    "Lemmy",
    "Hacker News",
  ]);
  expect(originName(at)).toBe("Hacker News");
  expect(originName({ source: "lemmy", instance: "lemmy.ml" })).toBe(
    "lemmy.ml",
  );
});

it("is on by default; the merged feed and link lookups only when asked", () => {
  expect(DEFAULT_SETTINGS).toMatchObject({
    hackerNews: true,
    hackerNewsInAll: false,
    hackerNewsLookup: false,
  });
  // An older blob has neither.
  expect(coerceSettings({ feedMix: "lemmy" })).toMatchObject({
    hackerNews: true,
    hackerNewsInAll: false,
    hackerNewsLookup: false,
  });
  expect(
    coerceSettings({ hackerNews: false, hackerNewsInAll: true }),
  ).toMatchObject({ hackerNews: false, hackerNewsInAll: true });
});

it("its links are Janus's to open, however they arrive", () => {
  const url = "https://news.ycombinator.com/item?id=501#607";
  expect(parseShareUrl(url)).toEqual({
    kind: "hn",
    source: "hn",
    link: { kind: "item", id: 501, commentId: 607 },
  });
  expect(planShare([{ value: url, shareType: "url" }])).toEqual({
    kind: "open",
    url,
  });
  expect(parseShareUrl("https://news.ycombinator.com/login")).toBeNull();
});

it("a section can be in a custom feed, and keeps its name there", async () => {
  await saveGroup({
    id: "tech",
    name: "Tech",
    members: [
      { source: "reddit", name: "programming" },
      { source: "hn", name: "ask" },
    ],
  });
  const [group] = await loadGroups();
  expect(group.members.map(addressLabel)).toEqual(["r/programming", "Ask HN"]);
});

it("a watch made in a thread there runs there", () => {
  const hn = createDemoHnAdapter();
  const ctx = {
    reddit: fake("reddit", "www.reddit.com"),
    lemmy: fake("lemmy", "lemmy.world"),
    adapterForEntity: () => hn,
  };
  const watch = { source: "hn", query: "zip" } as never;
  expect(adaptersForWatch(watch, ctx)).toEqual([hn]);
});

describe("Plane Mode", () => {
  afterEach(() => clearPack());

  it("packs a section's threads whole, for its feed and to read", async () => {
    const hn = createDemoHnAdapter();
    const comments = jest.spyOn(hn, "getComments");
    const feed = jest.spyOn(hn, "getFeed");
    const reddit = fake("reddit", "www.reddit.com");
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [{ id: hnId("community", "top"), handle: "Hacker News" }],
        communityLimit: 4,
        // Mix would be the front page twice, and half as many threads.
        sort: "mix",
      },
      {
        reddit,
        lemmy: fake("lemmy", "lemmy.world"),
        adapterForEntity: (e: { source: string }) =>
          e.source === "hn" ? hn : reddit,
        resolveSort: async () => "top",
        prefetchImage: async () => true,
        sleep: async () => {},
      } as never,
    );
    expect(feed).toHaveBeenCalledTimes(1);
    expect(comments).toHaveBeenCalledTimes(4);
    const items = listPackedItems();
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.source === "hn")).toBe(true);
    // Every post says it's from the front page; offline, a section still
    // shows the ones that are its own.
    const offline = (section: string) =>
      packedFeedPage({}, hnId("community", section)).items.map((p) => p.title);
    expect(offline("top")).toHaveLength(4);
    expect(offline("best")).toHaveLength(4);
    expect(offline("ask")).toEqual([
      "Ask HN: What small tool do you miss when it's not there?",
    ]);
    expect(offline("jobs")).toEqual([]);
    expect(
      packedFeedPage({}, "reddit:www.reddit.com:community:x").items,
    ).toEqual([]);
  });
});

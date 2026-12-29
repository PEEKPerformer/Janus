import { act, renderHook, waitFor } from "@testing-library/react-native";

import {
  useFeedData,
  type FeedDataInput,
} from "../../screens/feed/useFeedData";
import { useFeedSource } from "../../screens/feed/useFeedSource";
import { AccountManager } from "../../../app/AccountManager";
import { buildId } from "../../../core/ids";
import type { FeedGroup } from "../../../app/feedGroups";
import type { Post } from "../../../core/model";
import type { SourceAdapter } from "../../../core/adapter";
import { castPostVote, viewerStateOf } from "../../../app/viewerPosts";
import { makeMockAdapter } from "../testUtils";

/**
 * Wave-2 review: the group feed re-resolved every Lemmy member on every page
 * (a fresh createGroupFeed per render), an edited starter group (same id)
 * never refetched, and a Lemmy guest's starter picks never reached the home
 * feed once Reddit was signed in.
 */

const post = (id: string) => ({ id, title: id }) as unknown as Post;

function lemmyAdapter(over: Partial<SourceAdapter> = {}) {
  const resolveRemoteUrl = jest.fn(async (url: string) => ({
    kind: "community" as const,
    id: buildId({
      source: "lemmy",
      instance: "lemmy.world",
      kind: "community",
      nativeId: url.split("/c/")[1],
    }),
  }));
  let n = 0;
  const getFeed = jest.fn(async () => ({
    items: [post(`l${++n}`)],
    nextCursor: "next",
  }));
  const a = makeMockAdapter("lemmy", {
    resolveRemoteUrl,
    getFeed,
    ...over,
  } as Partial<SourceAdapter>);
  return { a, resolveRemoteUrl, getFeed };
}

function setup(redditOver: Partial<SourceAdapter> = {}) {
  const lemmy = lemmyAdapter();
  const reddit = makeMockAdapter("reddit", redditOver);
  const manager = AccountManager.fromAdapters({ reddit, lemmy: lemmy.a });
  return { manager, reddit, lemmy };
}

const starter = (names: string[]): FeedGroup => ({
  id: "starter",
  name: "Your communities",
  members: names.map((name) => ({
    source: "lemmy" as const,
    instance: "lemmy.world",
    name,
  })),
});

function input(
  manager: AccountManager,
  reddit: SourceAdapter,
  over: Partial<FeedDataInput>,
): FeedDataInput {
  return {
    offline: false,
    community: null,
    communityAdapter: null,
    multi: null,
    group: null,
    activePool: [],
    effectiveMode: "subscribed",
    mixed: false,
    sort: "Hot",
    timeWindow: undefined,
    feedScope: "all",
    accountVersion: 0,
    poolKey: "",
    feedMix: "balanced",
    manager,
    reddit,
    ...over,
  };
}

describe("useFeedData — group feeds", () => {
  it("resolves members once across re-renders and load-more", async () => {
    const { manager, reddit, lemmy } = setup();
    const { result, rerender } = renderHook(
      (p: FeedDataInput) => useFeedData(p),
      {
        initialProps: input(manager, reddit, { group: starter(["memes"]) }),
      },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    // A re-render with an equal (new-object) group, as every FeedScreen render makes.
    rerender(input(manager, reddit, { group: starter(["memes"]) }));
    await act(async () => {
      result.current.loadMore();
    });
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(lemmy.resolveRemoteUrl).toHaveBeenCalledTimes(1);
  });

  it("an edited starter (same id, new members) refetches page 1", async () => {
    const { manager, reddit, lemmy } = setup();
    const { result, rerender } = renderHook(
      (p: FeedDataInput) => useFeedData(p),
      {
        initialProps: input(manager, reddit, { group: starter(["memes"]) }),
      },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    rerender(input(manager, reddit, { group: starter(["news"]) }));
    await waitFor(() =>
      expect(lemmy.resolveRemoteUrl).toHaveBeenCalledWith(
        "https://lemmy.world/c/news",
      ),
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
  });
});

describe("useFeedSource + useFeedData — Reddit signed in, Lemmy guest", () => {
  it("merges the starter's Lemmy picks into the Subscribed feed", async () => {
    const redditFeed = jest.fn(async () => ({ items: [post("r1")] }));
    const { manager, reddit, lemmy } = setup({ getFeed: redditFeed });
    (reddit as { account: unknown }).account = {
      ...reddit.account,
      username: "bob",
      isGuest: false,
    };
    const { result } = renderHook(() => {
      const src = useFeedSource(
        { community: null, multi: null, group: null, mode: "subscribed" },
        {
          feedScope: "all",
          adapters: { reddit, lemmy: lemmy.a },
          lemmyAdapters: manager.lemmyAdapters(),
          adapterForEntity: (e) => manager.adapterForEntity(e),
          manager,
          groups: [starter(["memes"])],
          groupsLoaded: true,
        },
        [],
      );
      const feed = useFeedData(
        input(manager, reddit, {
          ...src,
          group: src.feedGroup,
          activePool: src.activePool,
        }),
      );
      return { src, feed };
    });
    expect(result.current.src.starterHome).toBeNull();
    expect(result.current.src.starterExtra?.members).toHaveLength(1);
    expect(result.current.src.mixed).toBe(true);
    await waitFor(() =>
      expect(result.current.feed.items.map((p) => p.id).sort()).toEqual([
        "l1",
        "r1",
      ]),
    );
    expect(redditFeed).toHaveBeenCalledWith(
      expect.objectContaining({ listingType: "home" }),
      expect.anything(),
    );
    expect(lemmy.getFeed).toHaveBeenCalledWith(
      expect.objectContaining({
        communityId: expect.stringContaining("memes"),
      }),
      expect.anything(),
    );
  });
});

describe("useFeedData — votes changed elsewhere", () => {
  afterEach(() => jest.restoreAllMocks());

  it("a page fetched long after your vote corrects it", async () => {
    const mine = { ...post("p1"), userVote: 0, score: 10, saved: false };
    await castPostVote({ vote: async () => ({ userVote: 1 }) }, mine, 1);
    const later = Date.now() + 10 * 60_000;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    const { manager, reddit, lemmy } = setup();
    // Taken back on the website since.
    lemmy.getFeed.mockImplementation(
      async () =>
        ({ items: [{ ...mine, score: 30 }], nextCursor: undefined }) as never,
    );
    const { result } = renderHook(() =>
      useFeedData(input(manager, reddit, { activePool: [lemmy.a] })),
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(viewerStateOf(mine)).toMatchObject({ userVote: 0, score: 30 });
  });
});

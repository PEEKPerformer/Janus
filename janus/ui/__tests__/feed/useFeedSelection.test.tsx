import { act, renderHook } from "@testing-library/react-native";

import { useFeedSelection } from "../../screens/feed/useFeedSelection";
import { useFeedSource } from "../../screens/feed/useFeedSource";
import { __resetOffline, __setOffline } from "../../../app/offline";
import { makeMockAdapter } from "../testUtils";
import type { Community, Multireddit } from "../../../core/model";

jest.mock("../../../app/communityAffinity", () => ({
  recordCommunityVisit: jest.fn(async () => {}),
}));

const fav = {
  id: "lemmy:lemmy.world:community:7",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
} as any;

/** An adapterForEntity whose getCommunity waits for `release()`. */
function gated() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const full = { ...fav, subscriberCount: 5 } as Community;
  const getCommunity = jest.fn(async () => {
    await gate;
    return full;
  });
  const adapter = makeMockAdapter("lemmy", { getCommunity } as any);
  return { adapterForEntity: () => adapter, release, full, getCommunity };
}

afterEach(() => __resetOffline());

describe("useFeedSelection", () => {
  it("starts on the route's community and the default mode", () => {
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: fav,
        defaultFeed: "subscribed",
        adapterForEntity: jest.fn() as any,
      }),
    );
    expect(result.current.community).toBe(fav);
    expect(result.current.mode).toBe("subscribed");
  });

  it("a favorite that resolves after another pick is dropped", async () => {
    const g = gated();
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: null,
        defaultFeed: "all",
        adapterForEntity: g.adapterForEntity as any,
      }),
    );
    act(() => result.current.selectFavorite(fav));
    act(() => result.current.selectScope("local"));
    await act(async () => g.release());
    expect(result.current.community).toBeNull();
    expect(result.current.mode).toBe("local");
  });

  it("clearCommunity doesn't bump the sequence: a pending favorite still lands", async () => {
    const g = gated();
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: null,
        defaultFeed: "all",
        adapterForEntity: g.adapterForEntity as any,
      }),
    );
    act(() => result.current.selectFavorite(fav));
    act(() => result.current.clearCommunity());
    await act(async () => g.release());
    expect(result.current.community).toBe(g.full);
  });

  it("offline opens the snapshot without hydrating", () => {
    __setOffline(true);
    const g = gated();
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: null,
        defaultFeed: "all",
        adapterForEntity: g.adapterForEntity as any,
      }),
    );
    act(() => result.current.selectFavorite(fav));
    expect(g.getCommunity).not.toHaveBeenCalled();
    expect(result.current.community).toMatchObject({ id: fav.id });
  });

  it("selections are exclusive; 'subscribed' switches the mode", () => {
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: null,
        defaultFeed: "all",
        adapterForEntity: jest.fn() as any,
      }),
    );
    const multi = { id: "m1" } as Multireddit;
    act(() => result.current.selectMulti(multi));
    expect(result.current.multi).toBe(multi);
    act(() => result.current.selectGroup({ id: "g1" } as any));
    expect(result.current.multi).toBeNull();
    expect(result.current.group).toMatchObject({ id: "g1" });
    act(() => result.current.selectCommunity("subscribed"));
    expect(result.current.group).toBeNull();
    expect(result.current.mode).toBe("subscribed");
  });

  it("drawer callbacks are stable across renders", () => {
    const adapterForEntity = jest.fn() as any;
    const { result, rerender } = renderHook(() =>
      useFeedSelection({
        routeCommunity: null,
        defaultFeed: "all",
        adapterForEntity,
      }),
    );
    const first = result.current;
    rerender({});
    for (const k of [
      "selectCommunity",
      "selectMulti",
      "selectFavorite",
      "selectGroup",
      "selectScope",
    ] as const)
      expect(result.current[k]).toBe(first[k]);
  });
});

describe("useFeedSource", () => {
  const reddit = makeMockAdapter("reddit");
  const lemmy = makeMockAdapter("lemmy");
  const signedInLemmy = makeMockAdapter("lemmy", {
    account: { ...lemmy.account, isGuest: false },
  } as any);
  const ctx = (lemmyAdapters = [lemmy], feedScope = "all" as const) => ({
    feedScope,
    adapters: { reddit, lemmy: lemmyAdapters[0] },
    lemmyAdapters,
    adapterForEntity: () => lemmy,
    manager: { signedInAdapters: () => [] },
    groups: [],
    groupsLoaded: true,
  });
  const sel = (over: object = {}) => ({
    community: null,
    multi: null,
    group: null,
    mode: "all" as const,
    ...over,
  });

  it("Subscribed with nobody signed in falls back to All", () => {
    const { result } = renderHook(() =>
      useFeedSource(sel({ mode: "subscribed" }), ctx() as any, []),
    );
    expect(result.current.effectiveMode).toBe("all");
    // The signed-out Reddit sits out: All is the Lemmy pool alone.
    expect(result.current.mixed).toBe(false);
    expect(result.current.poolKey).toBe("lemmy:lemmy.world");
    expect(result.current.singleAdapter).toBe(lemmy);
  });

  it("Subscribed narrows to the signed-in adapters", () => {
    const { result } = renderHook(() =>
      useFeedSource(
        sel({ mode: "subscribed" }),
        ctx([signedInLemmy]) as any,
        [],
      ),
    );
    expect(result.current.effectiveMode).toBe("subscribed");
    expect(result.current.activePool).toEqual([signedInLemmy]);
    expect(result.current.singleAdapter).toBe(signedInLemmy);
    expect(result.current.ownAccount).toBe(signedInLemmy.account);
  });

  it("a community uses its own adapter and sorts", () => {
    const { result } = renderHook(() =>
      useFeedSource(sel({ community: fav }), ctx() as any, []),
    );
    expect(result.current.communityAdapter).toBe(lemmy);
    expect(result.current.singleAdapter).toBe(lemmy);
    expect(result.current.feedSorts).toBe(lemmy.capabilities.sorts.feed);
  });

  it("a signed-out Reddit leaves the merged All pool", () => {
    const { result } = renderHook(() => useFeedSource(sel(), ctx() as any, []));
    expect(result.current.pool).toEqual([lemmy]);
    expect(result.current.mixed).toBe(false);
  });

  it("a guest's picks become the Subscribed home (and keep the mode)", () => {
    const picks = [
      { source: "lemmy" as const, instance: "lemmy.world", name: "t" },
    ];
    const { result } = renderHook(() =>
      useFeedSource(
        sel({ mode: "subscribed" }),
        { ...ctx(), groupsLoaded: false } as any,
        picks,
      ),
    );
    expect(result.current.starterHome).toMatchObject({
      id: "starter",
      name: "Your communities",
      members: picks,
    });
    expect(result.current.feedGroup).toBe(result.current.starterHome);
    expect(result.current.effectiveMode).toBe("subscribed");
    expect(result.current.singleAdapter).toBeNull();
  });

  it("a selected group or community wins over the starter home", () => {
    const picks = [
      { source: "lemmy" as const, instance: "lemmy.world", name: "t" },
    ];
    const g = { id: "g", name: "G", members: [] };
    const { result } = renderHook(() =>
      useFeedSource(sel({ mode: "subscribed", group: g }), ctx() as any, picks),
    );
    expect(result.current.starterHome).toBeNull();
    expect(result.current.feedGroup).toBe(g);
  });
});

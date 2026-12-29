import { act, renderHook } from "@testing-library/react-native";

import { useFeedSelection } from "../../screens/feed/useFeedSelection";
import { useFeedSource } from "../../screens/feed/useFeedSource";
import { useCommunityFollow } from "../../screens/feed/useCommunityFollow";
import { __resetOffline, __setOffline } from "../../../app/offline";
import { recordCommunityVisit } from "../../../app/communityAffinity";
import { cachedCommunity } from "../../../app/communityAbout";
import { COMMUNITY_ABOUT_CACHE } from "../../../app/contentCaches";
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
  const full = {
    ...fav,
    subscriberCount: 5,
    subscription: "subscribed",
    isNSFW: true,
  } as Community;
  const getCommunity = jest.fn(async () => {
    await gate;
    return full;
  });
  const adapter = makeMockAdapter("lemmy", { getCommunity } as any);
  return { adapterForEntity: () => adapter, release, full, getCommunity };
}

afterEach(() => {
  __resetOffline();
  COMMUNITY_ABOUT_CACHE.removeWhere(() => true);
  jest.clearAllMocks();
});

describe("useFeedSelection", () => {
  it("starts on the route's community and the default mode", () => {
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: fav,
        defaultFeed: "subscribed",
        adapterForEntity: gated().adapterForEntity as any,
      }),
    );
    expect(result.current.community).toBe(fav);
    expect(result.current.mode).toBe("subscribed");
  });

  it("a tapped name opens at once and fills in when the lookup lands", async () => {
    const g = gated();
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: fav,
        defaultFeed: "all",
        adapterForEntity: g.adapterForEntity as any,
      }),
    );
    expect(result.current.community).toBe(fav);
    expect(recordCommunityVisit).not.toHaveBeenCalled();
    await act(async () => g.release());
    expect(result.current.community).toBe(g.full);
    expect(g.getCommunity).toHaveBeenCalledTimes(1);
    // One visit, to the community as looked up (its own spelling and flags).
    expect(recordCommunityVisit).toHaveBeenCalledTimes(1);
    expect(recordCommunityVisit).toHaveBeenCalledWith(
      expect.objectContaining({ id: g.full.id, nsfw: true }),
      expect.any(Number),
    );
    // The next tap on it doesn't ask again.
    expect(cachedCommunity(fav.id)).toEqual(g.full);
  });

  it("another account asks for itself whether it follows it", async () => {
    const as = (name: string, subscription: string) =>
      makeMockAdapter("lemmy", {
        account: { ...makeMockAdapter("lemmy").account, id: name },
        getCommunity: async () => ({ ...fav, subscription }),
      } as any);
    const alice = as("alice", "subscribed");
    const bob = as("bob", "none");
    const { result, rerender } = renderHook(
      ({ adapter }: { adapter: typeof alice }) => {
        const { community } = useFeedSelection({
          routeCommunity: { ...fav, subscription: "subscribed" },
          defaultFeed: "all",
          adapterForEntity: () => adapter,
        });
        return { community, ...useCommunityFollow(community, adapter) };
      },
      { initialProps: { adapter: alice } },
    );
    await act(async () => {});
    expect(result.current.following).toBe(true);
    rerender({ adapter: bob });
    // Not alice's answer while it's being asked.
    expect(result.current.following).toBe(false);
    await act(async () => {});
    expect(result.current.community).toMatchObject({ subscription: "none" });
    expect(result.current.following).toBe(false);
    rerender({ adapter: alice });
    await act(async () => {});
    expect(result.current.following).toBe(true);
  });

  it("a failed lookup keeps the community open", async () => {
    const getCommunity = jest.fn(async () => {
      throw new Error("refused");
    });
    const adapter = makeMockAdapter("lemmy", { getCommunity } as any);
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: fav,
        defaultFeed: "all",
        adapterForEntity: () => adapter,
      }),
    );
    await act(async () => {});
    expect(getCommunity).toHaveBeenCalledTimes(1);
    expect(result.current.community).toBe(fav);
  });

  it("a favorite is selected right away, before its lookup", async () => {
    const g = gated();
    const { result } = renderHook(() =>
      useFeedSelection({
        routeCommunity: null,
        defaultFeed: "all",
        adapterForEntity: g.adapterForEntity as any,
      }),
    );
    act(() => result.current.selectFavorite(fav));
    expect(result.current.community).toMatchObject({ id: fav.id });
    await act(async () => g.release());
    expect(result.current.community).toBe(g.full);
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

  it("a lookup that lands after clearCommunity doesn't bring it back", async () => {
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
    expect(result.current.community).toBeNull();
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
    expect(recordCommunityVisit).toHaveBeenCalledTimes(1);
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

  it("a picked custom feed follows its stored copy, and goes with it", () => {
    const feed = (name: string) => ({
      id: "g1",
      name: "Privacy",
      members: [{ source: "reddit" as const, name }],
    });
    const { result, rerender } = renderHook(
      ({ groups }: { groups?: any[] }) =>
        useFeedSelection({
          routeCommunity: null,
          defaultFeed: "all",
          adapterForEntity: jest.fn() as any,
          groups,
        }),
      { initialProps: { groups: undefined as any } },
    );
    act(() => result.current.selectGroup(feed("privacy")));
    expect(result.current.group?.members).toHaveLength(1);
    // Edited on its own page.
    const edited = feed("degoogle");
    rerender({ groups: [edited] });
    expect(result.current.group).toBe(edited);
    // Deleted: the default feed, not a ghost.
    rerender({ groups: [] });
    expect(result.current.group).toBeNull();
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

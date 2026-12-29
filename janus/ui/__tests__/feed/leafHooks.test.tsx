/**
 * renderHook tests for the FeedScreen leaf hooks (screens/feed/use*.ts).
 */
import { Platform } from "react-native";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useCommunityFollow } from "../../screens/feed/useCommunityFollow";
import { useDownvotePermissions } from "../../screens/feed/useDownvotePermissions";
import { useFlairFilter } from "../../screens/feed/useFlairFilter";
import { useFollowedSeries } from "../../screens/feed/useFollowedSeries";
import { useMuteActions } from "../../screens/feed/useMuteActions";
import { useMultiredditPicker } from "../../screens/feed/useMultiredditPicker";
import { useOutboxDrain } from "../../screens/feed/useOutboxDrain";
import {
  __resetSplitDetailMemory,
  useSplitDetail,
} from "../../screens/feed/useSplitDetail";
import { makeMockAdapter } from "../testUtils";
import { rememberCommunity } from "../../../app/communityAbout";
import { COMMUNITY_ABOUT_CACHE } from "../../../app/contentCaches";
import { isPostSeen } from "../../../app/seenPosts";
import {
  __resetThreadSeries,
  followSeries,
  restoreSeries,
  unfollowSeries,
  unfollowSeriesById,
  type FollowedSeries,
} from "../../../app/threadSeries";
import {
  DEFAULT_SETTINGS,
  type JanusSettings,
} from "../../../app/settingsStore";
import type { SettingsPatch } from "../../SettingsContext";
import type { Community, Post } from "../../../core/model";

jest.mock("../../components/Toast", () => ({ showToast: jest.fn() }));
jest.mock("../../../app/subscriptionEvents", () => {
  const actual = jest.requireActual("../../../app/subscriptionEvents");
  return {
    ...actual,
    emitSubscriptionChanged: jest.fn(actual.emitSubscriptionChanged),
  };
});
jest.mock("../../../app/outbox", () => ({
  onOutboxVoteSent: jest.fn(),
  drainOutbox: jest.fn(async () => {}),
  outboxCount: jest.fn(() => 1),
}));
jest.mock("../../../app/offline", () => ({ isOffline: jest.fn(() => false) }));

/* eslint-disable import/first */
import { showToast } from "../../components/Toast";
import { emitSubscriptionChanged } from "../../../app/subscriptionEvents";
import { drainOutbox, outboxCount } from "../../../app/outbox";
import { isOffline } from "../../../app/offline";
/* eslint-enable import/first */

const toast = showToast as jest.Mock;

const community = {
  id: "lemmy:lemmy.world:community:7",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
  subscription: "notSubscribed",
} as unknown as Community;

const signedIn = (over: object = {}) =>
  makeMockAdapter("lemmy", {
    account: {
      ...makeMockAdapter("lemmy").account,
      isGuest: false,
    },
    ...over,
  } as any);

beforeEach(() => {
  jest.clearAllMocks();
  COMMUNITY_ABOUT_CACHE.removeWhere(() => true);
});

describe("useCommunityFollow", () => {
  it("guests can't follow; no community, no follow", () => {
    const { result } = renderHook(() =>
      useCommunityFollow(community, makeMockAdapter("lemmy")),
    );
    expect(result.current.canFollow).toBe(false);
    const none = renderHook(() => useCommunityFollow(null, null));
    expect(none.result.current.canFollow).toBe(false);
  });

  it("offers nothing until it's known whether you already follow it", () => {
    const { subscription: _s, ...snapshot } = community;
    const { result } = renderHook(() =>
      useCommunityFollow(snapshot as Community, signedIn()),
    );
    expect(result.current.canFollow).toBe(false);
  });

  it("seeds from the community's subscription and follows optimistically, once", async () => {
    let release!: () => void;
    const setSubscription = jest.fn(
      () => new Promise<Community>((r) => (release = () => r(community))),
    );
    const adapter = signedIn({ setSubscription });
    const { result } = renderHook(() => useCommunityFollow(community, adapter));
    expect(result.current.following).toBe(false);
    expect(result.current.canFollow).toBe(true);

    let first!: Promise<void>;
    act(() => {
      first = result.current.toggleFollow();
    });
    expect(result.current.following).toBe(true); // optimistic
    // Busy guard: a second tap while the first is in flight is ignored.
    act(() => void result.current.toggleFollow());
    expect(setSubscription).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await first;
    });
    expect(emitSubscriptionChanged).toHaveBeenCalledWith({
      communityId: community.id,
      subscribed: true,
      community,
    });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Following technology" }),
    );
  });

  it("rolls back and toasts on failure", async () => {
    const adapter = signedIn({
      setSubscription: jest.fn(async () => {
        throw new Error("nope");
      }),
    });
    const { result } = renderHook(() => useCommunityFollow(community, adapter));
    await act(async () => result.current.toggleFollow());
    expect(result.current.following).toBe(false);
    expect(emitSubscriptionChanged).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({
      message: "Couldn't follow technology",
      tone: "danger",
    });
  });

  it("hears a follow made on another screen", () => {
    const { result } = renderHook(() =>
      useCommunityFollow(community, signedIn()),
    );
    act(() =>
      emitSubscriptionChanged({ communityId: "other", subscribed: true }),
    );
    expect(result.current.following).toBe(false);
    act(() =>
      emitSubscriptionChanged({ communityId: community.id, subscribed: true }),
    );
    expect(result.current.following).toBe(true);
  });

  it("a copy from before you followed it opens as followed", () => {
    const at = jest.spyOn(Date, "now");
    const start = Date.now();
    const opened = (c = community) => {
      const hook = renderHook(() => useCommunityFollow(c, signedIn()));
      const { following } = hook.result.current;
      hook.unmount();
      return following;
    };
    emitSubscriptionChanged({ communityId: community.id, subscribed: true });
    // The same search result again: it still says you don't follow it.
    expect(opened()).toBe(true);
    // Left on the website since, and looked up: that's the newer word.
    at.mockReturnValue(start + 1000);
    rememberCommunity({ ...community, subscription: "none" } as Community);
    expect(opened()).toBe(false);
    at.mockReturnValue(start + 2000);
    emitSubscriptionChanged({ communityId: community.id, subscribed: false });
    expect(opened({ ...community, subscription: "subscribed" })).toBe(false);
    at.mockRestore();
  });

  it("re-seeds when the community's subscription changes", () => {
    const adapter = signedIn();
    const { result, rerender } = renderHook(
      ({ c }: { c: Community }) => useCommunityFollow(c, adapter),
      { initialProps: { c: community } },
    );
    expect(result.current.following).toBe(false);
    rerender({ c: { ...community, subscription: "subscribed" } as Community });
    expect(result.current.following).toBe(true);
  });
});

describe("useFollowedSeries", () => {
  afterEach(() => __resetThreadSeries());

  it("the strip hears of a series followed or dropped on another screen", () => {
    const { result } = renderHook(() =>
      useFollowedSeries({
        community,
        communityAdapter: null,
        adapterForEntity: jest.fn() as any,
        items: [],
        openPost: jest.fn(),
      }),
    );
    const labels = () => result.current.followedHere.map((s) => s.label);
    expect(labels()).toEqual([]);
    let daily!: FollowedSeries;
    act(() => {
      daily = followSeries({
        title: "Daily Question Thread - June 9, 2026",
        source: "lemmy",
        community,
      })!;
    });
    expect(labels()).toEqual(["Daily Question Thread"]);
    act(() => unfollowSeriesById(daily.id)); // the Briefing's Unfollow
    expect(labels()).toEqual([]);
    act(() => restoreSeries(daily)); // and its Undo
    expect(labels()).toEqual(["Daily Question Thread"]);
    act(() => unfollowSeries(community.id, "Daily Question Thread"));
    expect(labels()).toEqual([]);
  });
});

describe("useMuteActions", () => {
  /** A tiny settings store the hook writes through. */
  function store(initial: Partial<JanusSettings["filters"]> = {}) {
    let settings: JanusSettings = {
      ...DEFAULT_SETTINGS,
      filters: { ...DEFAULT_SETTINGS.filters, ...initial },
    };
    const set = (patch: SettingsPatch) => {
      const p = typeof patch === "function" ? patch(settings) : patch;
      settings = { ...settings, ...p };
    };
    return { get: () => settings, set };
  }
  const lastAction = () =>
    toast.mock.calls[toast.mock.calls.length - 1][0].action;

  it("mutes with a label and an Undo that takes back only that mute", () => {
    const s = store({ mutedCommunities: ["other" as any] });
    const { result } = renderHook(() =>
      useMuteActions({ filters: s.get().filters, set: s.set }),
    );
    result.current.mute("mutedCommunities", "c1", "technology");
    expect(s.get().filters.mutedCommunities).toEqual(["other", "c1"]);
    expect(s.get().filters.mutedLabels).toEqual({ c1: "technology" });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Muted technology" }),
    );
    lastAction().onPress();
    expect(s.get().filters.mutedCommunities).toEqual(["other"]);
    expect(s.get().filters.mutedLabels).toEqual({});
  });

  it("no Undo when it was already muted", () => {
    const s = store({ mutedUsers: ["u1" as any] });
    const { result } = renderHook(() =>
      useMuteActions({ filters: s.get().filters, set: s.set }),
    );
    result.current.muteUser({
      author: { id: "u1", handle: "bob" },
    } as unknown as Post);
    expect(lastAction()).toBeUndefined();
    expect(s.get().filters.mutedUsers).toEqual(["u1"]);
  });

  it("unmute lifts every matching id; Undo restores ids and their labels", () => {
    const s = store({
      mutedCommunities: ["a" as any, "b" as any, "keep" as any],
      mutedLabels: { a: "tech@x", b: "tech@y", keep: "k" },
    });
    const { result } = renderHook(() =>
      useMuteActions({ filters: s.get().filters, set: s.set }),
    );
    result.current.unmuteCommunity(["a", "b"] as any, "technology");
    expect(s.get().filters.mutedCommunities).toEqual(["keep"]);
    expect(s.get().filters.mutedLabels).toEqual({ keep: "k" });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Unmuted technology" }),
    );
    lastAction().onPress();
    expect(s.get().filters.mutedCommunities).toEqual(["keep", "a", "b"]);
    expect(s.get().filters.mutedLabels).toEqual({
      keep: "k",
      a: "tech@x",
      b: "tech@y",
    });
  });
});

describe("useOutboxDrain", () => {
  const nav = () => {
    const listeners: (() => void)[] = [];
    return {
      listeners,
      addListener: jest.fn((_e: string, fn: () => void) => {
        listeners.push(fn);
        return () => {};
      }),
    };
  };
  const adapterForEntity = jest.fn() as any;

  it("drains on mount and on focus while connected with a backlog", () => {
    const n = nav();
    renderHook(() =>
      useOutboxDrain({
        offline: false,
        adapterForEntity,
        navigation: n as any,
      }),
    );
    expect(drainOutbox).toHaveBeenCalledTimes(1);
    expect(n.addListener).toHaveBeenCalledWith("focus", expect.any(Function));
    n.listeners[0]();
    expect(drainOutbox).toHaveBeenCalledTimes(2);
    (outboxCount as jest.Mock).mockReturnValueOnce(0);
    n.listeners[0]();
    expect(drainOutbox).toHaveBeenCalledTimes(2);
  });

  it("drains on the offline → online flip", () => {
    (isOffline as jest.Mock).mockReturnValue(true);
    const n = nav();
    const { rerender } = renderHook(
      ({ offline }: { offline: boolean }) =>
        useOutboxDrain({ offline, adapterForEntity, navigation: n as any }),
      { initialProps: { offline: true } },
    );
    expect(drainOutbox).not.toHaveBeenCalled();
    (isOffline as jest.Mock).mockReturnValue(false);
    rerender({ offline: false });
    expect(drainOutbox).toHaveBeenCalledWith(adapterForEntity);
  });
});

describe("useDownvotePermissions", () => {
  it("probes each pool key once and defaults to allow", async () => {
    const probe = jest.fn(async () => false);
    const hexbear = {
      ...makeMockAdapter("lemmy", { getDownvotesEnabled: probe } as any),
      instance: "hexbear.net",
    } as any;
    const plain = makeMockAdapter("lemmy");
    const { result, rerender } = renderHook(
      ({ pool, key }: { pool: any[]; key: string }) =>
        useDownvotePermissions(pool, key),
      { initialProps: { pool: [hexbear], key: "lemmy:hexbear.net" } },
    );
    const post = (instance: string) =>
      ({ source: "lemmy", instance }) as unknown as Post;
    await waitFor(() =>
      expect(result.current(post("hexbear.net"))).toBe(false),
    );
    expect(result.current(post("unknown.example"))).toBe(true);

    // Same key, new pool identity: no re-probe (deps are [poolKey]).
    rerender({ pool: [hexbear], key: "lemmy:hexbear.net" });
    // New key including the probed instance: only the new one is probed.
    rerender({
      pool: [hexbear, plain],
      key: "lemmy:hexbear.net,lemmy:lemmy.world",
    });
    await waitFor(() => expect(result.current(post("lemmy.world"))).toBe(true));
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe("useFlairFilter", () => {
  const flaired = [
    { id: "1", flair: { text: "News" } },
    { id: "2", flair: { text: "News" } },
    { id: "3", flair: { text: "Meta" } },
  ] as unknown as Post[];

  it("chips only on a community; the active flair resets on community change", () => {
    const { result, rerender } = renderHook(
      ({ c }: { c: Community | null }) => useFlairFilter(c, flaired),
      { initialProps: { c: community as Community | null } },
    );
    expect(result.current.flairChips.map((f) => f.text)).toEqual([
      "News",
      "Meta",
    ]);
    act(() => result.current.setActiveFlair("News"));
    expect(result.current.activeFlair).toBe("News");
    rerender({ c: { ...community, id: "other" } as Community });
    expect(result.current.activeFlair).toBeNull();
    rerender({ c: null });
    expect(result.current.flairChips).toEqual([]);
  });
});

describe("useFlairFilter: the active chip", () => {
  const wearing = (...flairs: string[]) =>
    flairs.map((text, i) => ({
      id: `${text}${i}`,
      flair: { text },
    })) as unknown as Post[];

  it("stays in the row when no loaded post wears it, and the row keeps its order", () => {
    const { result, rerender } = renderHook(
      ({ items }: { items: Post[] }) => useFlairFilter(community, items),
      { initialProps: { items: wearing("News", "News", "Meta") } },
    );
    act(() => result.current.setActiveFlair("Meta"));
    // Another sort: nothing here is Meta, and Art is now the biggest.
    rerender({ items: wearing("Art", "Art", "Art", "News") });
    expect(result.current.flairChips).toEqual([
      { text: "News", count: 1 },
      { text: "Meta", count: 0 },
      { text: "Art", count: 3 },
    ]);
    act(() => result.current.setActiveFlair(null));
    expect(result.current.flairChips.map((c) => c.text)).toEqual([
      "News",
      "Art",
    ]);
  });
});

describe("useMultiredditPicker", () => {
  it("lists the user's multis and adds the community; an empty list says so", async () => {
    const addToMultireddit = jest.fn(async () => {});
    const reddit = makeMockAdapter("reddit", {
      getMultireddits: async () => [{ id: "m1", name: "news" }],
      addToMultireddit,
    } as any);
    const { result } = renderHook(() => useMultiredditPicker(reddit));
    await act(async () =>
      result.current.openMultiPicker({ id: "c1", handle: "r/pics" } as any),
    );
    expect(result.current.multiPick?.title).toBe("Add r/pics to…");
    result.current.multiPick!.items[0].onPress();
    expect(addToMultireddit).toHaveBeenCalledWith("m1", "c1");
    act(() => result.current.closeMultiPicker());
    expect(result.current.multiPick).toBeNull();

    const none = renderHook(() =>
      useMultiredditPicker(makeMockAdapter("reddit")),
    );
    await act(async () =>
      none.result.current.openMultiPicker({ id: "c1", handle: "r/x" } as any),
    );
    expect(none.result.current.multiPick).toEqual({
      title: "No multireddits yet — create one in the menu.",
      items: [],
    });
  });
});

describe("useSplitDetail", () => {
  const post = {
    id: "p1",
    source: "lemmy",
    instance: "lemmy.world",
    community: { id: "c1", name: "t", handle: "t" },
    media: [],
  } as unknown as Post;

  // jest-expo's window is 750pt wide: on a pad that's the medium class, so
  // split view hinges on the setting.
  let isPad: jest.SpyInstance;
  beforeEach(() => {
    __resetSplitDetailMemory();
    isPad = jest
      .spyOn(Platform as unknown as { isPad: boolean }, "isPad", "get")
      .mockReturnValue(true);
  });
  afterEach(() => isPad.mockRestore());

  it("opening a folded card reads the copies in it too", () => {
    const { result } = renderHook(() =>
      useSplitDetail({
        navigation: { navigate: jest.fn() } as any,
        splitViewSetting: false,
      }),
    );
    act(() => result.current.openPost(post, [companion]));
    expect([post, companion].map(isPostSeen)).toEqual([true, true]);
  });

  it("a phone never splits, even in a wide (landscape) window", () => {
    isPad.mockReturnValue(false);
    const navigation = { navigate: jest.fn() };
    const { result } = renderHook(() =>
      useSplitDetail({ navigation: navigation as any, splitViewSetting: true }),
    );
    expect(result.current.splitView).toBe(false);
    act(() => result.current.openPost(post));
    expect(navigation.navigate).toHaveBeenCalledWith("Post", { post });
  });

  it("I8: shrinking to compact pushes the open post once and clears the pane", () => {
    const navigation = { navigate: jest.fn(), isFocused: () => true };
    const { result, rerender } = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: true,
        routeKey: "feed-1",
      }),
    );
    act(() => result.current.openPost(post, [companion]));
    expect(navigation.navigate).not.toHaveBeenCalled();
    isPad.mockReturnValue(false); // the window class drops to compact
    rerender({});
    expect(result.current.splitView).toBe(false);
    expect(navigation.navigate).toHaveBeenCalledTimes(1);
    expect(navigation.navigate).toHaveBeenCalledWith("Post", {
      post,
      companions: [companion],
    });
    expect(result.current.detailPost).toBeNull();
    rerender({});
    expect(navigation.navigate).toHaveBeenCalledTimes(1);
  });

  it("I8: a post waiting behind gallery mode isn't pushed when the window shrinks (review-wave34)", () => {
    const navigation = { navigate: jest.fn(), isFocused: () => true };
    let paneHidden = false;
    const { result, rerender } = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: true,
        routeKey: "feed-g",
        paneHidden,
      }),
    );
    act(() => result.current.openPost(post));
    paneHidden = true; // gallery mode sets the pane aside
    rerender({});
    isPad.mockReturnValue(false); // then the window drops to compact
    rerender({});
    expect(navigation.navigate).not.toHaveBeenCalled();
    // …and it's still waiting when the pane comes back.
    isPad.mockReturnValue(true);
    paneHidden = false;
    rerender({});
    expect(result.current.detailPost).toBe(post);
  });

  it("I8: an unfocused feed keeps its post for when the window widens again", () => {
    const navigation = { navigate: jest.fn(), isFocused: () => false };
    const { result, rerender } = renderHook(() =>
      useSplitDetail({ navigation: navigation as any, splitViewSetting: true }),
    );
    act(() => result.current.openPost(post));
    isPad.mockReturnValue(false);
    rerender({});
    expect(navigation.navigate).not.toHaveBeenCalled();
    isPad.mockReturnValue(true);
    rerender({});
    expect(result.current.detailPost).toBe(post);
  });

  it("I8: a remount (Dynamic Type change) restores the open post by route key", () => {
    const navigation = { navigate: jest.fn() };
    const first = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: true,
        routeKey: "feed-1",
      }),
    );
    act(() => first.result.current.openPost(post));
    first.unmount();
    const again = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: true,
        routeKey: "feed-1",
      }),
    );
    expect(again.result.current.detailPost).toBe(post);
    // Another route doesn't inherit it.
    const other = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: true,
        routeKey: "community-2",
      }),
    );
    expect(other.result.current.detailPost).toBeNull();
  });

  it("split view opens the post in the detail pane", () => {
    const navigation = { navigate: jest.fn() };
    const { result } = renderHook(() =>
      useSplitDetail({ navigation: navigation as any, splitViewSetting: true }),
    );
    expect(result.current.splitView).toBe(true);
    act(() => result.current.openPost(post));
    expect(result.current.detailPost).toBe(post);
    expect(navigation.navigate).not.toHaveBeenCalled();
  });

  it("without split view it pushes the Post screen", () => {
    const navigation = { navigate: jest.fn() };
    const { result } = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: false,
      }),
    );
    expect(result.current.splitView).toBe(false);
    act(() => result.current.openPost(post));
    expect(navigation.navigate).toHaveBeenCalledWith("Post", { post });
    expect(result.current.detailPost).toBeNull();
  });

  const companion = {
    ...post,
    id: "p2",
    community: { id: "c2", name: "u", handle: "u" },
  } as unknown as Post;

  it("split view carries the companion posts into the detail pane", () => {
    const { result } = renderHook(() =>
      useSplitDetail({
        navigation: { navigate: jest.fn() } as any,
        splitViewSetting: true,
      }),
    );
    expect(result.current.detailCompanions).toEqual([]);
    act(() => result.current.openPost(post, [companion]));
    expect(result.current.detailPost).toBe(post);
    expect(result.current.detailCompanions).toEqual([companion]);
    // A plain open afterwards drops them again.
    act(() => result.current.openPost(post));
    expect(result.current.detailCompanions).toEqual([]);
  });

  it("pushing the Post screen passes the companion posts along", () => {
    const navigation = { navigate: jest.fn() };
    const { result } = renderHook(() =>
      useSplitDetail({
        navigation: navigation as any,
        splitViewSetting: false,
      }),
    );
    act(() => result.current.openPost(post, [companion]));
    expect(navigation.navigate).toHaveBeenCalledWith("Post", {
      post,
      companions: [companion],
    });
  });
});

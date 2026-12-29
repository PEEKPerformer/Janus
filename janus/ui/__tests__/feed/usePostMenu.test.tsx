import { act, renderHook } from "@testing-library/react-native";

import { usePostMenu } from "../../screens/feed/usePostMenu";
import { hasSeenHint, resetHints } from "../../../app/hints";
import { makeMockAdapter } from "../testUtils";
import type { Post } from "../../../core/model";
import { openReportFor } from "../../reportFlow";
import { showToast } from "../../components/Toast";
import { isPostSeen, isSeen, markPostsSeen } from "../../../app/seenPosts";
import {
  __resetThreadSeries,
  isFollowedSeries,
} from "../../../app/threadSeries";
import { Vote } from "../../../core/vote";

jest.mock("../../reportFlow", () => ({ openReportFor: jest.fn() }));
jest.mock("../../components/Toast", () => ({ showToast: jest.fn() }));
jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => true),
}));

const post = {
  id: "lemmy:lemmy.world:post:1",
  source: "lemmy",
  instance: "lemmy.world",
  title: "Daily Discussion Thread - March 3",
  community: { id: "lemmy:lemmy.world:community:7", handle: "technology" },
  author: { id: "lemmy:lemmy.world:user:1", handle: "bob" },
  media: [],
  ext: { source: "lemmy", apId: "https://lemmy.world/post/1" },
} as unknown as Post;

function setup(
  over: {
    reddit?: any;
    adapter?: any;
    allowDownvote?: () => boolean;
    cardOf?: (p: Post) => Post[];
    showsVotes?: boolean;
  } = {},
) {
  const deps = {
    adapterForEntity: (() => over.adapter ?? makeMockAdapter("lemmy")) as any,
    reddit: over.reddit ?? makeMockAdapter("reddit"),
    muteCommunity: jest.fn(),
    muteUser: jest.fn(),
    openMultiPicker: jest.fn(async () => {}),
    openAuthor: jest.fn(),
    hidePost: jest.fn(),
    allowDownvote: over.allowDownvote,
    cardOf: over.cardOf,
    showsVotes: over.showsVotes,
  };
  return { ...renderHook(() => usePostMenu(deps)), deps };
}

beforeEach(() => {
  resetHints();
  (showToast as jest.Mock).mockClear();
});

describe("usePostMenu", () => {
  it("builds items only while a post is open, in order", () => {
    const { result } = setup();
    expect(result.current.items).toEqual([]);
    act(() => result.current.openMenu(post));
    expect(result.current.items.map((i) => i.label)).toEqual([
      "Share",
      "Copy link",
      "Read later",
      "Mark as read",
      "Hide post",
      "Follow thread series",
      "View bob",
      "Mute technology",
      "Mute bob",
    ]);
    act(() => result.current.closeMenu());
    expect(result.current.menuPost).toBeNull();
    expect(result.current.items).toEqual([]);
  });

  it("opening the menu retires the shared long-press tip", () => {
    const { result } = setup();
    expect(result.current.longPressTipSeen).toBe(false);
    act(() => result.current.openMenu(post));
    expect(hasSeenHint("feed.longPress")).toBe(true);
    expect(result.current.longPressTipSeen).toBe(true);
  });

  it("mute items and series follow reach their handlers", () => {
    const { result, deps } = setup();
    act(() => result.current.openMenu(post));
    const byLabel = (l: string) =>
      result.current.items.find((i) => i.label === l)!;
    byLabel("Mute technology").onPress();
    expect(deps.muteCommunity).toHaveBeenCalledWith(post);
    byLabel("Mute bob").onPress();
    expect(deps.muteUser).toHaveBeenCalledWith(post);
    act(() => byLabel("Follow thread series").onPress());
    expect(isFollowedSeries(post.community.id, post.title)).toBe(true);
    __resetThreadSeries();
  });

  it("a signed-in reporter gets Report; Reddit multireddits need a signed-in Reddit", () => {
    const reddit = makeMockAdapter("reddit", {
      account: { ...makeMockAdapter("reddit").account, isGuest: false },
      addToMultireddit: jest.fn(),
    } as any);
    const reporter = makeMockAdapter("reddit", {
      account: { ...makeMockAdapter("reddit").account, isGuest: false },
      reportContent: jest.fn(),
    } as any);
    const { result } = setup({ reddit, adapter: reporter });
    act(() =>
      result.current.openMenu({
        ...post,
        source: "reddit",
        title: "A one-off",
      } as Post),
    );
    expect(result.current.items.map((i) => i.label)).toEqual([
      "Upvote",
      "Downvote",
      "Save",
      "Share",
      "Copy link",
      "Read later",
      "Mark as read",
      "Hide post",
      "View bob",
      "Mute technology",
      "Mute bob",
      "Add to multireddit",
      "Report",
    ]);
  });

  it("Report opens the adapter-aware report sheet for the post", () => {
    const reporter = makeMockAdapter("lemmy", {
      account: { ...makeMockAdapter("lemmy").account, isGuest: false },
      reportContent: jest.fn(),
    } as any);
    const { result } = setup({ adapter: reporter });
    act(() => result.current.openMenu(post));
    const report = result.current.items.find((i) => i.label === "Report")!;
    expect(report.destructive).toBe(true);
    report.onPress();
    expect(openReportFor).toHaveBeenCalledWith({
      kind: "post",
      target: post.id,
      adapter: reporter,
      community: post.community,
    });
  });

  describe("voting, saving and reading from the menu", () => {
    const signedIn = (over: object = {}) =>
      makeMockAdapter("lemmy", {
        account: { ...makeMockAdapter("lemmy").account, isGuest: false },
        vote: jest.fn(async (_id: string, userVote: Vote) => ({ userVote })),
        save: jest.fn(async () => {}),
        ...over,
      } as any);
    const mine: Post = { ...post, userVote: Vote.None, score: 5, saved: false };
    const labels = (r: ReturnType<typeof setup>) =>
      r.result.current.items.map((i) => i.label);
    const tap = (r: ReturnType<typeof setup>, label: string) =>
      act(async () =>
        r.result.current.items.find((i) => i.label === label)!.onPress(),
      );

    it("votes and saves, and offers to take them back next time", async () => {
      const adapter = signedIn();
      const r = setup({ adapter });
      act(() => r.result.current.openMenu(mine));
      expect(labels(r).slice(0, 3)).toEqual(["Upvote", "Downvote", "Save"]);
      await tap(r, "Upvote");
      await tap(r, "Save");
      expect(adapter.vote).toHaveBeenCalledWith(mine.id, Vote.Up);
      expect(adapter.save).toHaveBeenCalledWith(mine.id, true);
      expect(showToast).not.toHaveBeenCalled(); // the card shows both
      // The list hands over its raw copy again; the menu knows better.
      act(() => r.result.current.openMenu({ ...mine }));
      expect(labels(r).slice(0, 3)).toEqual([
        "Remove upvote",
        "Downvote",
        "Unsave",
      ]);
      await tap(r, "Remove upvote");
      expect(adapter.vote).toHaveBeenLastCalledWith(mine.id, Vote.None);
    });

    it("confirms in a toast where the list can't show it (the grid)", async () => {
      const r = setup({ adapter: signedIn(), showsVotes: false });
      act(() => r.result.current.openMenu(mine));
      await tap(r, "Downvote");
      expect(showToast).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: "Downvoted" }),
      );
      await tap(r, "Save");
      expect(showToast).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: "Saved" }),
      );
    });

    it("leaves out what can't work: downvotes where there are none, votes on an archived post, both for guests", () => {
      const noDown = setup({
        adapter: signedIn(),
        allowDownvote: () => false,
      });
      act(() => noDown.result.current.openMenu(mine));
      expect(labels(noDown).slice(0, 3)).toEqual(["Upvote", "Save", "Share"]);
      const old = setup({ adapter: signedIn() });
      act(() =>
        old.result.current.openMenu({ ...mine, interactionStatus: "archived" }),
      );
      expect(labels(old).slice(0, 2)).toEqual(["Save", "Share"]);
      const guest = setup();
      act(() => guest.result.current.openMenu(mine));
      expect(labels(guest)[0]).toBe("Share");
    });

    it("marks read and unread, hides, and opens the author", async () => {
      const r = setup();
      act(() => r.result.current.openMenu(mine));
      await tap(r, "Mark as read");
      expect(isSeen(mine.id)).toBe(true);
      act(() => r.result.current.openMenu({ ...mine }));
      await tap(r, "Mark as unread");
      expect(isSeen(mine.id)).toBe(false);
      await tap(r, "Hide post");
      expect(r.deps.hidePost).toHaveBeenCalledWith({ ...mine });
      await tap(r, "View bob");
      expect(r.deps.openAuthor).toHaveBeenCalled();
    });

    it("reads and unreads the copies folded into the card with it", async () => {
      const twin = { ...mine, id: "hn:news:post:9" as Post["id"] };
      const r = setup({ cardOf: (p) => [p, twin] });
      act(() => r.result.current.openMenu(mine));
      await tap(r, "Mark as read");
      expect([mine, twin].map(isPostSeen)).toEqual([true, true]);
      act(() => r.result.current.openMenu({ ...mine }));
      await tap(r, "Mark as unread");
      expect([mine, twin].map(isPostSeen)).toEqual([false, false]);
    });

    it("a post read through another instance can be marked unread", async () => {
      const dedupKey = "https://lemmy.world/post/1" as Post["dedupKey"];
      const here = { ...mine, dedupKey };
      markPostsSeen([{ ...here, id: "lemmy:lemmy.ml:post:9" as Post["id"] }]);
      const r = setup();
      act(() => r.result.current.openMenu(here));
      await tap(r, "Mark as unread");
      expect(isPostSeen(here)).toBe(false);
    });

    it("a deleted author has no profile to view", () => {
      const r = setup();
      act(() =>
        r.result.current.openMenu({
          ...mine,
          author: { ...mine.author, username: "[deleted]" },
        }),
      );
      expect(labels(r).some((l) => l.startsWith("View "))).toBe(false);
    });
  });

  it("guests get no Report", () => {
    const { result } = setup({
      adapter: makeMockAdapter("lemmy", { reportContent: jest.fn() } as any),
    });
    act(() => result.current.openMenu(post));
    expect(result.current.items.some((i) => i.label === "Report")).toBe(false);
  });
});

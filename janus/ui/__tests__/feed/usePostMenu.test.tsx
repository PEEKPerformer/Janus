import { act, renderHook } from "@testing-library/react-native";

import { usePostMenu } from "../../screens/feed/usePostMenu";
import { hasSeenHint, resetHints } from "../../../app/hints";
import { makeMockAdapter } from "../testUtils";
import type { Post } from "../../../core/model";
import { openReportFor } from "../../reportFlow";

jest.mock("../../reportFlow", () => ({ openReportFor: jest.fn() }));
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

function setup(over: { reddit?: any; adapter?: any } = {}) {
  const deps = {
    adapterForEntity: (() => over.adapter ?? makeMockAdapter("lemmy")) as any,
    reddit: over.reddit ?? makeMockAdapter("reddit"),
    muteCommunity: jest.fn(),
    muteUser: jest.fn(),
    openMultiPicker: jest.fn(async () => {}),
    onSeriesChanged: jest.fn(),
  };
  return { ...renderHook(() => usePostMenu(deps)), deps };
}

beforeEach(() => resetHints());

describe("usePostMenu", () => {
  it("builds items only while a post is open, in order", () => {
    const { result } = setup();
    expect(result.current.items).toEqual([]);
    act(() => result.current.openMenu(post));
    expect(result.current.items.map((i) => i.label)).toEqual([
      "Share",
      "Copy link",
      "Read later",
      "Follow thread series",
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
    expect(deps.onSeriesChanged).toHaveBeenCalled();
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
      "Share",
      "Copy link",
      "Read later",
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

  it("guests get no Report", () => {
    const { result } = setup({
      adapter: makeMockAdapter("lemmy", { reportContent: jest.fn() } as any),
    });
    act(() => result.current.openMenu(post));
    expect(result.current.items.some((i) => i.label === "Report")).toBe(false);
  });
});

import { act, renderHook } from "@testing-library/react-native";

import { useVisibleEntries } from "../../screens/feed/useVisibleEntries";
import { showToast } from "../../components/Toast";
import { hideFromFeeds, useUnhidden } from "../../postState";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import {
  __resetSeenPosts,
  initSeenPosts,
  markPostsSeen,
  markSeen,
} from "../../../app/seenPosts";
import { hiddenPostCount } from "../../../app/viewerPosts";
import type { Community, Post } from "../../../core/model";

jest.mock("../../components/Toast", () => ({ showToast: jest.fn() }));

const post = (id: string, over: Partial<Post> = {}) =>
  ({
    id,
    title: id,
    body: { text: "" },
    media: [],
    community: { id: "c", handle: "c" },
    author: { id: "u", handle: "u" },
    ...over,
  }) as unknown as Post;

type P = Partial<Parameters<typeof useVisibleEntries>[0]> & { items: Post[] };
function setup(initial: P) {
  const hook = renderHook(
    ({ items, ...p }: P) =>
      useVisibleEntries({
        items: useUnhidden(items), // as useFeedData hands them over
        filters: DEFAULT_SETTINGS.filters,
        hideNsfw: false,
        hideSeenPosts: true,
        collapseCrossNetwork: false,
        seenReady: true,
        community: null,
        activeFlair: null,
        ...p,
      }),
    { initialProps: initial },
  );
  return {
    ...hook,
    shown: () => hook.result.current.feedEntries.map((e) => e.post.id),
  };
}

beforeEach(async () => {
  __resetSeenPosts();
  await initSeenPosts();
});

describe("useVisibleEntries: Hide read posts", () => {
  it("a post opened while reading stays through load-more, and goes on refresh", () => {
    markSeen("old");
    const page1 = [post("old"), post("a"), post("b")];
    const { rerender, shown } = setup({ items: page1, generation: 1 });
    expect(shown()).toEqual(["a", "b"]);

    markSeen("a");
    // Load-more: `a` sits above the reader. `d` was read somewhere else.
    markSeen("d");
    const page2 = [...page1, post("c"), post("d")];
    rerender({ items: page2, generation: 1 });
    expect(shown()).toEqual(["a", "b", "c"]);
    // Another filter changing isn't a new list either.
    rerender({
      items: page2,
      generation: 1,
      filters: { ...DEFAULT_SETTINGS.filters, keywords: ["b"] },
    });
    expect(shown()).toEqual(["a", "c"]);

    rerender({ items: [...page1], generation: 2 });
    expect(shown()).toEqual(["b"]);
  });

  it("turning the setting off and on again applies it to everything read so far", () => {
    const items = [post("a"), post("b")];
    const { rerender, shown } = setup({ items, generation: 1 });
    markSeen("a");
    rerender({ items, generation: 1, hideSeenPosts: false });
    expect(shown()).toEqual(["a", "b"]);
    rerender({ items, generation: 1, hideSeenPosts: true });
    expect(shown()).toEqual(["b"]);
  });

  it("names the filter that emptied the list", () => {
    markSeen("a");
    const items = [post("a", { isNSFW: true })];
    const { rerender, result } = setup({ items });
    const by = () => result.current.hiddenBy;
    expect(by()).toBe("read");
    rerender({ items, hideNsfw: true });
    expect(by()).toBe("nsfw");
    rerender({
      items: [...items, post("b")],
      hideNsfw: true,
      filters: { ...DEFAULT_SETTINGS.filters, keywords: ["b"] },
    });
    expect(by()).toBe("filters");
    rerender({
      items,
      community: { id: "c" } as Community,
      activeFlair: "News",
    });
    expect(by()).toBe("flair");
    rerender({ items: [] });
    expect(by()).toBeNull();
    rerender({ items, hideSeenPosts: false });
    expect(by()).toBeNull();
  });
});

describe("useVisibleEntries: one post from two instances", () => {
  const copy = (instance: string) =>
    post(`lemmy:${instance}:post:1`, {
      source: "lemmy",
      instance,
      dedupKey: "https://lemmy.world/post/1" as Post["dedupKey"],
      ext: { source: "lemmy", apId: "", local: false },
    });

  it("shows once even with the repost collapse off, and keeps its copy till the list starts over", () => {
    const [guest, mine] = [copy("lemmy.zip"), copy("lemmy.ml")];
    const { rerender, shown } = setup({
      items: [guest],
      generation: 1,
      lemmyAccounts: "hexbear.net,lemmy.ml",
    });
    const more = [guest, post("a"), mine];
    rerender({
      items: more,
      generation: 1,
      lemmyAccounts: "hexbear.net,lemmy.ml",
    });
    expect(shown()).toEqual([guest.id, "a"]);
    rerender({
      items: more,
      generation: 2,
      lemmyAccounts: "hexbear.net,lemmy.ml",
    });
    expect(shown()).toEqual([mine.id, "a"]);
  });

  it("read through one instance, another's copy of it is read", () => {
    markPostsSeen([copy("lemmy.world")]);
    const { shown } = setup({ items: [copy("lemmy.ml"), post("a")] });
    expect(shown()).toEqual(["a"]);
  });

  it("hiding it hides every copy, also one that comes later; Undo brings it back", () => {
    const items = [copy("lemmy.world"), post("a"), copy("lemmy.ml")];
    const { rerender, shown } = setup({ items, generation: 1 });
    expect(shown()).toEqual([items[0].id, "a"]);
    act(() => hideFromFeeds([items[0]]));
    expect(shown()).toEqual(["a"]);
    expect(hiddenPostCount()).toBe(1); // what Settings says
    rerender({ items: [copy("lemmy.zip"), ...items], generation: 2 });
    expect(shown()).toEqual(["a"]);
    const [{ action }] = (showToast as jest.Mock).mock.lastCall;
    act(() => action.onPress());
    expect(shown()).toEqual([copy("lemmy.zip").id, "a"]);
  });
});

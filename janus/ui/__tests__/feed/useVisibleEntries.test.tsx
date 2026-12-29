import { renderHook } from "@testing-library/react-native";

import { useVisibleEntries } from "../../screens/feed/useVisibleEntries";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import {
  __resetSeenPosts,
  initSeenPosts,
  markSeen,
} from "../../../app/seenPosts";
import type { Community, Post } from "../../../core/model";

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
    (p: P) =>
      useVisibleEntries({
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

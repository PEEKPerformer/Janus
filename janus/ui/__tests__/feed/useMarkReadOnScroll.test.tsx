import { renderHook } from "@testing-library/react-native";

import { useMarkReadOnScroll } from "../../screens/feed/useMarkReadOnScroll";
import { isSeen } from "../../../app/seenPosts";
import type { FeedEntry } from "../../../app/crosspostCollapse";
import type { Post } from "../../../core/model";

const post = (id: string) => ({ id }) as unknown as Post;
const entry = (id: string, ...companions: string[]): FeedEntry => ({
  post: post(id),
  companions: companions.map(post),
});
const LIST = [entry("a", "a-twin"), entry("b"), entry("c"), entry("d")];
/** What's on screen now. */
const on = (...rows: number[]) =>
  rows.map((index) => ({
    item: LIST[index],
    key: LIST[index]?.post.id ?? String(index),
    index,
    isViewable: true,
    timestamp: 0,
  }));

const setup = (enabled = true) =>
  renderHook(
    ({ on: e, list }: { on: boolean; list: FeedEntry[] }) =>
      useMarkReadOnScroll(e, list),
    { initialProps: { on: enabled, list: LIST } },
  );
const read = () =>
  ["a", "a-twin", "b", "c", "d"].filter((id) => isSeen(id)).join(" ");

it("marks a card once it has gone past the top, with its folded copies", () => {
  const { result } = setup();
  result.current(on(0, 1));
  expect(read()).toBe("");
  result.current(on(1, 2));
  expect(read()).toBe("a a-twin");
});

it("leaves alone a card that went off the bottom as you scrolled back up", () => {
  const { result } = setup();
  result.current(on(1, 2));
  result.current(on(0, 1));
  expect(read()).toBe("");
});

it("still counts a card when nothing was settled on screen as it left", () => {
  const { result } = setup();
  result.current(on(0, 1));
  result.current(on());
  expect(read()).toBe("");
  result.current(on(3));
  expect(read()).toBe("a a-twin b");
});

it("a refresh back to the top marks nothing", () => {
  const { result } = setup();
  result.current(on(2, 3));
  result.current(on(0, 1));
  result.current(on(1, 2));
  expect(read()).toBe("a a-twin");
});

it("after a refresh in place, it's the new posts you scroll past", () => {
  const { result, rerender } = setup();
  result.current(on(0, 1));
  // Rows 0 and 1 are still the ones on screen, so the list says nothing.
  rerender({ on: true, list: [entry("c", "a-twin"), entry("d"), ...LIST] });
  result.current(on(2, 3));
  expect(read()).toBe("a-twin c d");
});

it("a list that got shorter has nothing to mark", () => {
  const { result, rerender } = setup();
  result.current(on(1, 2));
  rerender({ on: true, list: [] });
  result.current(on(3));
  expect(read()).toBe("");
});

it("does nothing while the setting is off", () => {
  const { result, rerender } = setup(false);
  result.current(on(0));
  result.current(on(1));
  expect(read()).toBe("");
  rerender({ on: true, list: LIST });
  result.current(on(2));
  expect(read()).toBe("b");
});

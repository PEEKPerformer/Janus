import React from "react";
import { act, render, renderHook } from "@testing-library/react-native";
import {
  FoldRow,
  useFoldMotion,
  type FoldMotion,
} from "../screens/post/foldMotion";
import { __setReduceMotion } from "../motion";

/**
 * Folding replies: where each row starts from. The mocked spring ends at
 * once, so what's checked is the distance each row was given to cover.
 */

const HEIGHT = 100;
const keyOf = (r: { id: string }) => r.id;
const list = (...ids: string[]) => ids.map((id) => ({ id }));

function setup(first: { id: string }[], screenHeight = 0) {
  let rows = first;
  const ref = {
    current: {
      getLayout: (i: number) =>
        i < rows.length ? { y: i * HEIGHT } : undefined,
      getChildContainerDimensions: () => ({ height: rows.length * HEIGHT }),
      getWindowSize: () => ({ height: screenHeight }),
    },
  } as never;
  const hook = renderHook(
    ({ rows }: { rows: { id: string }[] }) => useFoldMotion(ref, rows, keyOf),
    { initialProps: { rows } },
  );
  const slots: Record<string, any> = {};
  const attach = (
    id: string,
    motion: FoldMotion = hook.result.current.motion,
  ) => {
    slots[id] = { offset: { value: 0 }, fade: { value: 0 } };
    return motion.attach(id, slots[id]);
  };
  const change = (next: { id: string }[]) => {
    rows = next;
    hook.rerender({ rows });
  };
  return { hook, slots, attach, change };
}

beforeEach(() => __setReduceMotion(false));
afterAll(() => __setReduceMotion(undefined));

it("rows below a folded comment start where they were; the rest stay put", () => {
  const { hook, slots, attach, change } = setup(
    list("a", "a1", "a2", "b", "c"),
  );
  ["a", "b", "c"].forEach((id) => attach(id));
  hook.result.current.prepare();
  change(list("a", "b", "c"));
  hook.result.current.onCommit();
  expect(slots.a.offset.value).toBe(0);
  expect(slots.b.offset.value).toBe(2 * HEIGHT);
  expect(slots.c.offset.value).toBe(2 * HEIGHT);
});

it("unfolded rows fade in while the ones below make room", () => {
  const { hook, slots, attach, change } = setup(list("a", "b"));
  attach("a");
  attach("b");
  hook.result.current.prepare();
  change(list("a", "a1", "b"));
  attach("a1"); // mounted by the same commit
  hook.result.current.onCommit();
  expect(slots.a1).toMatchObject({ offset: { value: 0 }, fade: { value: 1 } });
  expect(slots.b).toMatchObject({
    offset: { value: -HEIGHT },
    fade: { value: 0 },
  });
});

it("folding again midway carries on from where each row is", () => {
  const { hook, slots, attach, change } = setup(
    list("a", "a1", "b", "b1", "c"),
  );
  ["a", "b", "c"].forEach((id) => attach(id));
  hook.result.current.prepare();
  change(list("a", "b", "b1", "c"));
  hook.result.current.onCommit();
  // Half way through the first fold, b (which slid under the finger) goes.
  hook.result.current.motion.progress.value = 0.5;
  hook.result.current.prepare();
  change(list("a", "b", "c"));
  hook.result.current.onCommit();
  expect(slots.b.offset.value).toBe(0.5 * HEIGHT);
  expect(slots.c.offset.value).toBe(1.5 * HEIGHT);
});

it("a row that scrolls in mid-fold moves with the others", () => {
  const { hook, slots, attach, change } = setup(list("a", "a1", "b", "c"));
  attach("a");
  hook.result.current.prepare();
  change(list("a", "b", "c"));
  hook.result.current.onCommit();
  attach("c");
  expect(slots.c.offset.value).toBe(HEIGHT);
});

it("never comes from further than a screen away", () => {
  const many = Array.from({ length: 400 }, (_, i) => `a${i}`);
  const { hook, slots, attach, change } = setup(list("a", ...many, "b"));
  attach("b");
  hook.result.current.prepare();
  change(list("a", "b"));
  hook.result.current.onCommit();
  expect(slots.b.offset.value).toBeLessThan(2000);
  expect(slots.b.offset.value).toBeGreaterThan(0);
});

it("when the list moves too, rows come from where they were on the screen", () => {
  const { hook, slots, attach, change } = setup(
    list("a", "a1", "a2", "a3", "b", "c"),
  );
  ["a", "b"].forEach((id) => attach(id));
  // 250 down, with a 50 pt header: b is 200 below the top. It's put at 60.
  hook.result.current.prepare({ key: "b", y: 60, from: 250, header: 50 });
  change(list("a", "b", "c"));
  hook.result.current.onCommit();
  expect(slots.b.offset.value).toBe(200 - 60);
  // Its folded thread's line, 200 above the top, comes down to -40.
  expect(slots.a.offset.value).toBe(-200 - -40);
});

it("near the end, the list goes only as far as it can", () => {
  const { hook, slots, attach, change } = setup(
    list("a", "b", "b1", "b2", "b3", "b4", "c"),
    250,
  );
  ["a", "b", "c"].forEach((id) => attach(id));
  // 450 down, with a 50 pt header: c is 200 below the top. To put it at 60
  // the list would go to 190, but 50 + 300 - 250 = 100 is its end.
  hook.result.current.prepare({ key: "c", y: 60, from: 450, header: 50 });
  change(list("a", "b", "c"));
  hook.result.current.onCommit();
  // So it ends up 150 below the top.
  expect(slots.c.offset.value).toBe(200 - 150);
  expect(slots.b.offset.value).toBe(-300 - 50);
});

it("with less than a screen left, it's at its top", () => {
  const { hook, slots, attach, change } = setup(
    list("a", "a1", "a2", "a3", "b"),
    400,
  );
  attach("b");
  hook.result.current.prepare({ key: "b", y: 60, from: 150, header: 50 });
  change(list("a", "b"));
  hook.result.current.onCommit();
  // From 50 + 400 - 150 to 50 + 100.
  expect(slots.b.offset.value).toBe(300 - 150);
});

it("nothing moves for other changes, or under Reduce Motion", () => {
  const { hook, slots, attach, change } = setup(list("a", "a1", "b"));
  attach("b");
  change(list("a", "b")); // a live update: not a fold
  hook.result.current.onCommit();
  expect(slots.b.offset.value).toBe(0);
  __setReduceMotion(true);
  hook.result.current.prepare();
  change(list("b"));
  hook.result.current.onCommit();
  expect(slots.b.offset.value).toBe(0);
});

it("FoldRow joins under its row's key and leaves when its cell is reused", () => {
  const detach = jest.fn();
  const attach = jest.fn(() => detach);
  const motion = { progress: { value: 0 }, attach } as unknown as FoldMotion;
  const row = (id: string) => (
    <FoldRow rowKey={id} motion={motion}>
      <></>
    </FoldRow>
  );
  const view = render(row("a"));
  expect(attach).toHaveBeenLastCalledWith("a", expect.anything());
  act(() => view.rerender(row("b")));
  expect(detach).toHaveBeenCalledTimes(1);
  expect(attach).toHaveBeenLastCalledWith("b", expect.anything());
});

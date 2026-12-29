/**
 * Dragging the jump button: which side it ends up on, and that it's only told
 * apart from a tap by moving. The mocked springs end at once, so its place is
 * where a drag left it.
 */
import React from "react";
import { StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { JumpFab } from "../screens/post/JumpFab";

const onMove = jest.fn();
const onNext = jest.fn();
beforeEach(() => {
  onMove.mockClear();
  onNext.mockClear();
});

const fab = (side: "left" | "right") => (
  <JumpFab
    bottom={24}
    side={side}
    onNext={onNext}
    onPrev={() => {}}
    onMove={onMove}
  />
);
/** A gesture takes its new handlers a microtask after a render. */
const settled = () => act(async () => {});
const mount = async (side: "left" | "right" = "right") => {
  const view = render(fab(side));
  fireEvent(screen.getByTestId("jump-fab-area"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } },
  });
  await settled();
  return view;
};
const drag = (
  translationX: number,
  opts: { velocityX?: number; cancel?: boolean } = {},
) =>
  act(() =>
    fireGestureHandler(getByGestureTestId("jump-fab-drag"), [
      { state: State.BEGAN, translationX: 0 },
      { state: State.ACTIVE, translationX: 0 },
      { translationX },
      {
        state: opts.cancel ? State.CANCELLED : State.END,
        translationX,
        velocityX: opts.velocityX ?? 0,
      },
    ]),
  );

it("carried past the middle, it goes to the other side", async () => {
  await mount();
  drag(-200);
  expect(onMove).toHaveBeenCalledWith("left");
  expect(onNext).not.toHaveBeenCalled();
});

it("let go before the middle, it goes back", async () => {
  await mount();
  drag(-100);
  expect(onMove).not.toHaveBeenCalled();
});

it("a flick is enough", async () => {
  await mount();
  drag(-60, { velocityX: -900 });
  expect(onMove).toHaveBeenCalledWith("left");
});

it("from the left it goes to the right", async () => {
  await mount("left");
  drag(200);
  expect(onMove).toHaveBeenCalledWith("right");
});

it("comes back from where it was moved to", async () => {
  const view = await mount();
  drag(-300);
  view.rerender(fab("left"));
  await settled();
  onMove.mockClear();
  drag(290);
  expect(onMove).toHaveBeenCalledWith("right");
});

it("a drag the system cancels moves nothing", async () => {
  await mount();
  drag(-300, { cancel: true });
  expect(onMove).not.toHaveBeenCalled();
});

it("comes up on the side it's kept on", async () => {
  await mount("left");
  let node = screen.getByTestId("jump-fab").parent;
  while (node && StyleSheet.flatten(node.props.style)?.bottom === undefined)
    node = node.parent;
  expect(StyleSheet.flatten(node!.props.style)).toMatchObject({ left: 18 });
});

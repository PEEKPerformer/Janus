import React from "react";
import { StyleSheet, Text } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import { State, type PanGesture } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { SwipeableVoteRow } from "../components/SwipeableVoteRow";
import { Vote } from "../../core/vote";

function wrap(enabled: boolean) {
  return render(
    <SwipeableVoteRow
      enabled={enabled}
      allowDownvote
      userVote={Vote.None}
      saved={false}
      onUpvote={() => {}}
      onDownvote={() => {}}
      onSave={() => {}}
    >
      <Text>card body</Text>
    </SwipeableVoteRow>,
  );
}

describe("SwipeableVoteRow", () => {
  it("renders the wrapped card whether or not swipe is enabled", () => {
    wrap(true);
    expect(screen.getByText("card body")).toBeTruthy();
    screen.unmount();
    wrap(false);
    expect(screen.getByText("card body")).toBeTruthy();
  });

  describe("what a drag uncovers", () => {
    const opts = { includeHiddenElements: true } as const;
    const config = {
      rightShort: "upvote",
      rightLong: "downvote",
      leftShort: "save",
      leftLong: "none",
    } as const;
    const onAction = jest.fn();
    beforeEach(() => onAction.mockClear());
    const mount = () =>
      render(
        <SwipeableVoteRow
          enabled
          allowDownvote
          userVote={Vote.None}
          saved={false}
          config={config}
          onAction={onAction}
        >
          <Text>card body</Text>
        </SwipeableVoteRow>,
      );
    /** Mount and drag through `xs`, finger still down. */
    const drag = (...xs: number[]) => {
      mount();
      for (const translationX of xs)
        act(() =>
          (getByGestureTestId("swipe-row") as PanGesture).handlers.onUpdate!({
            translationX,
          } as never),
        );
    };
    const fill = () =>
      StyleSheet.flatten(screen.getByTestId("swipe-backing", opts).props.style)
        .backgroundColor;
    const icon = (a: string) => screen.queryByTestId(`swipe-icon-${a}`, opts);

    it("shows the first action from the start, and its colour once it's armed", () => {
      drag(30);
      const neutral = fill();
      expect(icon("upvote")).toBeTruthy();
      screen.unmount();
      drag(30, 80);
      const up = fill();
      expect(up).not.toBe(neutral);
      screen.unmount();
      drag(80, 140);
      expect(icon("downvote")).toBeTruthy();
      expect(fill()).not.toBe(up);
      expect(fill()).not.toBe(neutral);
    });

    it("turning back mid-drag swaps to the other side's action", () => {
      drag(80, -30);
      expect(icon("save")).toBeTruthy();
      expect(icon("upvote")).toBeNull();
    });

    it("a long throw onto an empty slot goes neutral: letting go does nothing", () => {
      drag(-30);
      const neutral = fill();
      screen.unmount();
      drag(-80, -140);
      expect(fill()).toBe(neutral);
    });

    it("a side with nothing on it stays put, and leaves the drag to iOS", () => {
      render(
        <SwipeableVoteRow
          enabled
          allowDownvote
          userVote={Vote.None}
          saved={false}
          config={{ ...config, rightShort: "none", rightLong: "none" }}
          onAction={onAction}
        >
          <Text>card body</Text>
        </SwipeableVoteRow>,
      );
      const pan = getByGestureTestId("swipe-row") as PanGesture;
      expect(pan.config.failOffsetXEnd).toBeGreaterThan(0);
      expect(pan.config.activeOffsetXEnd).toBeUndefined();
      expect(pan.config.activeOffsetXStart).toBeLessThan(0);
      // Pulled left, then all the way back past where it started.
      act(() => pan.handlers.onUpdate!({ translationX: 80 } as never));
      expect(icon("upvote")).toBeNull();
      expect(screen.queryByTestId(/^swipe-icon-/, opts)).toBeNull();
    });

    it("nothing on either side: no gesture at all", () => {
      const none = {
        rightShort: "none",
        rightLong: "none",
        leftShort: "none",
        leftLong: "none",
      } as const;
      render(
        <SwipeableVoteRow
          enabled
          allowDownvote
          userVote={Vote.None}
          saved={false}
          config={none}
        >
          <Text>card body</Text>
        </SwipeableVoteRow>,
      );
      expect(screen.getByText("card body")).toBeTruthy();
      expect(screen.queryByTestId("swipe-backing", opts)).toBeNull();
    });

    it("letting go does it; a drag the system cancels doesn't", () => {
      const release = (state: typeof State.END | typeof State.CANCELLED) =>
        act(() =>
          fireGestureHandler(getByGestureTestId("swipe-row"), [
            { state: State.BEGAN, translationX: 0 },
            { state: State.ACTIVE, translationX: 80 },
            { translationX: 80 },
            { state, translationX: 80 },
          ]),
        );
      mount();
      release(State.CANCELLED);
      expect(onAction).not.toHaveBeenCalled();
      release(State.END);
      expect(onAction).toHaveBeenCalledWith("upvote");
    });
  });
});

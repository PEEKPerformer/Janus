import React from "react";
import { StyleSheet } from "react-native";
import { act, screen, waitFor } from "@testing-library/react-native";
import { State, type PanGesture } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";

import { InboxScreen } from "../screens/InboxScreen";
import { buildId } from "../../core/ids";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

const id = (kind: "user" | "message", nativeId: string) =>
  buildId({ source: "lemmy", instance: "lemmy.world", kind, nativeId });

const reply: any = {
  id: id("message", "reply:1"),
  dedupKey: "dk-1",
  source: "lemmy",
  instance: "lemmy.world",
  kind: "commentReply",
  read: false,
  createdAt: 1700000000000,
  author: { id: id("user", "bob"), username: "bob", handle: "bob" },
  body: { text: "notification 1" },
  ext: { source: "lemmy", apId: "x", local: true },
};

async function mount() {
  const markRead = jest.fn(async () => {});
  renderWithAdapters(
    <InboxScreen
      navigation={mockNavigation as any}
      route={mockRoute(undefined) as any}
    />,
    {
      adapters: makeAdapters({
        lemmy: {
          account: {
            id: id("user", "me"),
            source: "lemmy",
            instance: "lemmy.world",
            username: "me",
            isGuest: false,
          },
          getInbox: async () => ({ items: [reply] }),
          markRead,
        },
      }),
    },
  );
  await screen.findByText("notification 1");
  return markRead;
}

describe("dragging an inbox row", () => {
  it("marks it read on letting go, not when the system cuts the drag short", async () => {
    const markRead = await mount();
    const release = (state: typeof State.END | typeof State.CANCELLED) =>
      act(() =>
        fireGestureHandler(getByGestureTestId("inbox-swipe"), [
          { state: State.BEGAN, translationX: 0 },
          { state: State.ACTIVE, translationX: 80 },
          { translationX: 80 },
          { state, translationX: 80 },
        ]),
      );
    release(State.CANCELLED);
    expect(markRead).not.toHaveBeenCalled();
    release(State.END);
    await waitFor(() => expect(markRead).toHaveBeenCalledWith(reply.id, true));
  });

  it("lights up once letting go would do it, and leaves the edge to swipe back", async () => {
    await mount();
    const fill = () =>
      StyleSheet.flatten(
        screen.getByTestId("inbox-swipe-backing", {
          includeHiddenElements: true,
        }).props.style,
      ).backgroundColor;
    const pan = getByGestureTestId("inbox-swipe") as PanGesture;
    expect(pan.config.hitSlop).toEqual({ left: -32 });
    const atRest = fill();
    act(() => pan.handlers.onUpdate!({ translationX: 40 } as never));
    expect(fill()).toBe(atRest);
    act(() => pan.handlers.onUpdate!({ translationX: 80 } as never));
    expect(fill()).not.toBe(atRest);
  });
});

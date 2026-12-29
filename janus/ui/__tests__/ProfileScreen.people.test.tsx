/**
 * What a profile lets you do about someone: mute them on this device (no
 * account needed), or block them on their network, both undoable.
 */
import React from "react";
import { Alert } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { ProfileScreen } from "../screens/ProfileScreen";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { listBlocked } from "../../app/blockedUsers";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { buildId } from "../../core/ids";
import type { User } from "../../core/model";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

const redditId = (name: string) =>
  buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: name,
  });
const me = {
  id: redditId("me"),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "me",
  isGuest: false,
};

let current: JanusSettings = DEFAULT_SETTINGS;
function Spy() {
  current = useSettings().settings;
  return null;
}

/** A name per test: what you did to someone is remembered for the session. */
function profile(
  name: string,
  over: Record<string, unknown> = {},
  user: Partial<User> = {},
) {
  const adapters = makeAdapters({
    reddit: {
      getUser: async () =>
        ({
          id: redditId(name),
          source: "reddit",
          instance: "www.reddit.com",
          username: name,
          handle: `u/${name}`,
          createdAt: 0,
          postScore: 1,
          ...user,
        }) as never,
      getUserContent: async () => ({ items: [] }),
      ...over,
    },
  });
  return renderWithAdapters(
    <SettingsProvider initial={DEFAULT_SETTINGS}>
      <ToastProvider>
        <Spy />
        <ProfileScreen
          navigation={mockNavigation as any}
          route={
            mockRoute({
              userId: redditId(name),
              source: "reddit",
              handle: `u/${name}`,
            }) as any
          }
        />
      </ToastProvider>
    </SettingsProvider>,
    { adapters, initialSource: "reddit" },
  );
}
const press = (label: string) =>
  act(async () => {
    fireEvent.press(screen.getByLabelText(label));
  });

describe("ProfileScreen: mute", () => {
  it("works signed out, and turns into Unmute", async () => {
    profile("loud");
    await screen.findByText("Nothing here yet");
    expect(screen.queryByLabelText("Message u/loud")).toBeNull();
    expect(screen.queryByLabelText("Block u/loud")).toBeNull();
    await press("Mute u/loud");
    expect(current.filters.mutedUsers).toEqual([redditId("loud")]);
    expect(current.filters.mutedLabels).toEqual({
      [redditId("loud")]: "u/loud",
    });
    await press("Unmute u/loud");
    expect(current.filters.mutedUsers).toEqual([]);
    expect(screen.getByText("Unmuted u/loud")).toBeTruthy();
    // Undo puts back exactly that mute, name and all.
    await press("Undo");
    expect(current.filters.mutedUsers).toEqual([redditId("loud")]);
    expect(current.filters.mutedLabels).toEqual({
      [redditId("loud")]: "u/loud",
    });
  });
});

describe("ProfileScreen: block", () => {
  beforeEach(() => {
    jest.spyOn(Alert, "alert").mockImplementation((_t, _m, buttons) => {
      (buttons ?? []).find((b) => b.style === "destructive")?.onPress?.();
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it("offers Undo, and Unblock from then on", async () => {
    const blockUser = jest.fn(async () => {});
    const first = profile("rude", { account: me, blockUser });
    await screen.findByText("Nothing here yet");
    await press("Block u/rude");
    expect(blockUser).toHaveBeenLastCalledWith(redditId("rude"), true);
    expect(screen.getByText("Blocked u/rude")).toBeTruthy();
    expect(screen.getByLabelText("Unblock u/rude")).toBeTruthy();
    expect(listBlocked(me.id).map((u) => u.handle)).toEqual(["u/rude"]);
    first.unmount();

    // The next visit knows.
    profile("rude", { account: me, blockUser });
    await screen.findByText("Nothing here yet");
    await press("Unblock u/rude");
    expect(blockUser).toHaveBeenLastCalledWith(redditId("rude"), false);
    expect(screen.getByLabelText("Block u/rude")).toBeTruthy();
    expect(listBlocked(me.id)).toEqual([]);
  });

  it("an Undo the server refuses says so, and stays blocked", async () => {
    const blockUser = jest.fn(async (_id: unknown, on: boolean) => {
      if (!on) throw new Error("nope");
    });
    profile("rude2", { account: me, blockUser });
    await screen.findByText("Nothing here yet");
    await press("Block u/rude2");
    await press("Undo");
    expect(screen.getByText("Couldn't unblock u/rude2")).toBeTruthy();
    expect(screen.getByLabelText("Unblock u/rude2")).toBeTruthy();
    expect(screen.getByText("Retry")).toBeTruthy();
  });

  it("takes Reddit's word for one you blocked elsewhere", async () => {
    profile("rude3", { account: me }, { blocked: true });
    await screen.findByText("Nothing here yet");
    expect(screen.getByLabelText("Unblock u/rude3")).toBeTruthy();
  });
});

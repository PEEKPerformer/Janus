import React from "react";
import { screen, fireEvent } from "@testing-library/react-native";
import { MessagesScreen } from "../screens/MessagesScreen";
import { ToastProvider } from "../components/Toast";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { buildId } from "../../core/ids";

const props = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};

const me = {
  account: {
    id: buildId({
      source: "lemmy",
      instance: "lemmy.world",
      kind: "user",
      nativeId: "me",
    }),
    source: "lemmy" as const,
    instance: "lemmy.world",
    username: "me",
    isGuest: false,
  },
};

describe("MessagesScreen", () => {
  it("offers Sign in when no account is signed in", async () => {
    renderWithAdapters(<MessagesScreen {...props} />);
    expect(screen.getByText("Not signed in")).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
    await settle();
  });

  it("explains where new messages start", async () => {
    const adapters = makeAdapters({
      lemmy: { ...me, getConversations: async () => ({ items: [] }) },
    });
    renderWithAdapters(
      <ToastProvider>
        <MessagesScreen {...props} />
      </ToastProvider>,
      { adapters },
    );
    await screen.findByText("No messages");
    fireEvent.press(screen.getByLabelText("New message"));
    expect(
      await screen.findByText("Open someone's profile and tap Message"),
    ).toBeTruthy();
  });

  it("labels a conversation with who, unread, source, time and excerpt (A18)", async () => {
    const bob = {
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "user",
        nativeId: "bob",
      }),
      handle: "bob@lemmy.world",
      name: "bob",
    };
    const convo: any = {
      id: bob.id,
      source: "lemmy",
      instance: "lemmy.world",
      correspondent: bob,
      unreadCount: 2,
      lastMessage: {
        id: "m1",
        source: "lemmy",
        instance: "lemmy.world",
        read: false,
        createdAt: Date.now() - 5 * 60_000,
        from: bob,
        to: bob,
        body: { text: "**See** you tomorrow" },
        fromMe: false,
      },
    };
    const adapters = makeAdapters({
      lemmy: { ...me, getConversations: async () => ({ items: [convo] }) },
    });
    renderWithAdapters(<MessagesScreen {...props} />, { adapters });
    expect(
      await screen.findByLabelText(
        "Conversation with bob@lemmy.world, 2 unread, lemmy.world, 5 minutes ago. See you tomorrow",
      ),
    ).toBeTruthy();
  });
});

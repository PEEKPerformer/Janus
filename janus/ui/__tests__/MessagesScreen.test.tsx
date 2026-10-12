import React from "react";
import { screen, fireEvent } from "@testing-library/react-native";
import { MessagesScreen } from "../screens/MessagesScreen";
import { ToastProvider } from "../components/Toast";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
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
  it("offers Sign in when no account is signed in", () => {
    renderWithAdapters(<MessagesScreen {...props} />);
    expect(screen.getByText("Not signed in")).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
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
});

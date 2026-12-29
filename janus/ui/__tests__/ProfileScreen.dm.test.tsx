/**
 * Profile → DM flow (W2 owning adapter, W6 identity, W37 subject in the
 * composer and landing in the thread after sending).
 */
import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ProfileScreen } from "../screens/ProfileScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { buildId } from "../../core/ids";
import { NetworkError, NotAuthenticatedError } from "../../core/errors";
import { SettingsProvider } from "../SettingsContext";

const redditUser = buildId({
  source: "reddit",
  instance: "www.reddit.com",
  kind: "user",
  nativeId: "alice",
});
const me = {
  account: {
    id: buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "user",
      nativeId: "me",
    }),
    source: "reddit" as const,
    instance: "www.reddit.com",
    username: "me",
    isGuest: false,
  },
};
const alice = {
  id: redditUser,
  dedupKey: "t2_a",
  source: "reddit",
  instance: "www.reddit.com",
  username: "alice",
  handle: "u/alice",
  createdAt: 0,
  isBot: false,
  isAdmin: false,
  postScore: 1,
  commentScore: 1,
};

function renderProfile(over: Record<string, unknown>) {
  const adapters = makeAdapters({
    reddit: {
      ...me,
      getUser: async () => alice as never,
      getUserContent: async () => ({ items: [] }),
      ...over,
    },
  });
  return renderWithAdapters(
    <SettingsProvider>
      <ProfileScreen
        navigation={mockNavigation as any}
        route={
          mockRoute({
            userId: redditUser,
            source: "reddit",
            handle: "u/alice",
          }) as any
        }
      />
    </SettingsProvider>,
    { adapters, initialSource: "reddit" },
  );
}

beforeEach(() => mockNavigation.navigate.mockClear());

describe("ProfileScreen DMs", () => {
  it("asks for the Reddit subject inside the composer and opens the thread after sending", async () => {
    const sendMessage = jest.fn(async () => {});
    renderProfile({ sendMessage });
    fireEvent.press(await screen.findByLabelText("Message u/alice"));
    expect(screen.getByLabelText("as u/me on Reddit")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Message subject"), "Hi");
    fireEvent.changeText(screen.getByLabelText("Comment text"), "hello");
    fireEvent.press(screen.getByLabelText("Send"));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        to: redditUser,
        markdown: "hello",
        subject: "Hi",
      }),
    );
    await waitFor(() =>
      expect(mockNavigation.navigate).toHaveBeenCalledWith("MessageThread", {
        correspondentId: redditUser,
        source: "reddit",
        instance: "www.reddit.com",
        handle: "u/alice",
      }),
    );
  });

  it("shows a send failure inline in the composer, with Sign in", async () => {
    renderProfile({
      sendMessage: async () => {
        throw new NotAuthenticatedError();
      },
    });
    fireEvent.press(await screen.findByLabelText("Message u/alice"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "hello");
    fireEvent.press(screen.getByLabelText("Send"));
    expect(
      await screen.findByText("Sign in to Reddit to send your message"),
    ).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it("a send that got no answer leads to the conversation, not a resend", async () => {
    renderProfile({
      sendMessage: async () => {
        throw new NetworkError("Network request timed out");
      },
    });
    fireEvent.press(await screen.findByLabelText("Message u/alice"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "hello");
    fireEvent.press(screen.getByLabelText("Send"));
    expect(
      await screen.findByText(
        /^Reddit didn't answer — your message may have been sent\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Retry")).toBeNull();
    fireEvent.press(screen.getByText("Open conversation"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      "MessageThread",
      expect.objectContaining({ correspondentId: redditUser }),
    );
  });
});

/**
 * The Reddit sign-in overlay: the session cookie, and nothing else, means the
 * user is through; a failure can be retried without typing a password again.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { NetworkError, NotAuthenticatedError } from "../../core/errors";
import { SessionUnconfirmedError } from "../../sources/reddit/identity";
import RedditCookies from "../../sources/reddit/RedditCookies";
import { RedditLoginModal } from "../components/RedditLoginModal";
import { ThemeProvider } from "../theme";

const mockInjected: string[] = [];
jest.mock("react-native-webview", () => {
  const ReactActual = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    WebView: ReactActual.forwardRef((props: any, ref: any) => {
      ReactActual.useImperativeHandle(ref, () => ({
        injectJavaScript: (js: string) => mockInjected.push(js),
        reload: () => {},
      }));
      return ReactActual.createElement(View, props);
    }),
  };
});

const ACCOUNT = {
  id: "reddit:www.reddit.com:user:alice" as never,
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "alice",
  isGuest: false,
};

let signedIn = false;
beforeEach(() => {
  jest.useFakeTimers();
  mockInjected.length = 0;
  signedIn = false;
  jest
    .spyOn(RedditCookies, "hasSessionCookieBeenSet")
    .mockImplementation(async () => signedIn);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const tick = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

async function open(complete: jest.Mock, prepare = jest.fn(async () => {})) {
  const onSuccess = jest.fn();
  const onClose = jest.fn();
  render(
    <ThemeProvider appearance="dark" fontScale={1}>
      <RedditLoginModal
        prepare={prepare}
        complete={complete}
        onSuccess={onSuccess}
        onClose={onClose}
      />
    </ThemeProvider>,
  );
  await tick(0);
  return { onSuccess, onClose, prepare };
}

const say = (m: unknown, url = "https://www.reddit.com/") =>
  act(async () => {
    screen.getByTestId("reddit-login-page").props.onMessage({
      nativeEvent: { data: JSON.stringify(m), url },
    });
  });

describe("RedditLoginModal", () => {
  it("leaving the login page isn't signing in: only the session cookie is", async () => {
    const complete = jest.fn();
    await open(complete);
    const web = screen.getByTestId("reddit-login-page");
    act(() =>
      web.props.onNavigationStateChange({
        url: "https://accounts.google.com/signin",
      }),
    );
    await tick(3000);
    expect(complete).not.toHaveBeenCalled();
    expect(screen.getByTestId("reddit-login-page")).toBeTruthy();
    // The header says whose page this is.
    expect(screen.getByText("accounts.google.com")).toBeTruthy();
  });

  it("passes on who the page says signed in, with the page gone", async () => {
    let pageUp = true;
    const complete = jest.fn(async () => {
      pageUp = !!screen.queryByTestId("reddit-login-page");
      return ACCOUNT;
    });
    const { onSuccess } = await open(complete);
    signedIn = true;
    await tick(600);
    expect(mockInjected).toHaveLength(1);
    expect(complete).not.toHaveBeenCalled();
    await say({ type: "identity", username: "alice", accountId: "t2_abc" });
    await tick(200);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "webview",
        page: { username: "alice", accountId: "t2_abc" },
      }),
    );
    expect(pageUp).toBe(false);
    expect(onSuccess).toHaveBeenCalledWith(ACCOUNT);
  });

  it("a page that never answers doesn't hold sign-in up", async () => {
    const complete = jest.fn(async () => ACCOUNT);
    const { onSuccess } = await open(complete);
    signedIn = true;
    await tick(600);
    await tick(5000);
    await tick(200);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalled();
  });

  it("an unconfirmed session can be asked again without signing in again", async () => {
    const complete = jest
      .fn()
      .mockRejectedValueOnce(
        new SessionUnconfirmedError("app:edge_block json:forbidden"),
      )
      .mockResolvedValueOnce(ACCOUNT);
    const { onSuccess, prepare } = await open(complete);
    signedIn = true;
    await tick(600);
    await say({ type: "identity" });
    await tick(200);
    expect(screen.getByText("Reddit wouldn't say who you are")).toBeTruthy();
    expect(screen.getByText("app:edge_block json:forbidden")).toBeTruthy();

    fireEvent.press(screen.getByTestId("reddit-login-retry"));
    await tick(200);
    expect(onSuccess).toHaveBeenCalledWith(ACCOUNT);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("a session Reddit dropped starts over on a clean jar", async () => {
    const complete = jest.fn().mockRejectedValue(new NotAuthenticatedError());
    const { prepare } = await open(complete);
    signedIn = true;
    await tick(600);
    await say({ type: "identity" });
    await tick(200);
    expect(screen.queryByTestId("reddit-login-retry")).toBeNull();
    signedIn = false;
    fireEvent.press(screen.getByTestId("reddit-login-restart"));
    await tick(0);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("reddit-login-page")).toBeTruthy();
  });

  it("losing the connection at the last step offers to finish", async () => {
    const complete = jest
      .fn()
      .mockRejectedValue(new NetworkError("Network request failed"));
    await open(complete);
    signedIn = true;
    await tick(600);
    await say({ type: "identity" });
    await tick(200);
    expect(screen.getByText("Couldn't reach Reddit")).toBeTruthy();
    expect(screen.getByTestId("reddit-login-retry")).toBeTruthy();
  });

  it("a page that didn't load can be reloaded", async () => {
    await open(jest.fn());
    act(() => screen.getByTestId("reddit-login-page").props.onError({}));
    fireEvent.press(screen.getByTestId("reddit-login-reload"));
    expect(screen.queryByText("Reddit didn't load")).toBeNull();
  });

  it("opens the Apple popup over the page, and closing it stays in sign-in", async () => {
    const { onClose } = await open(jest.fn());
    await say({
      type: "popupOpen",
      url: "https://appleid.apple.com/auth/authorize",
    });
    expect(screen.getByTestId("reddit-login-popup")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Close Apple sign-in"));
    expect(screen.queryByTestId("reddit-login-popup")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

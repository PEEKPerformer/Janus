/**
 * The Hacker News sign-in overlay: the site's own page until its cookie turns
 * up, then an account, with nothing of the session left lying about.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import CookieManager from "@preeternal/react-native-cookie-manager";

import {
  NetworkError,
  NotAuthenticatedError,
  ParseError,
} from "../../core/errors";
import { hnId } from "../../sources/hn";
import { HnLoginModal } from "../components/HnLoginModal";
import { ThemeProvider } from "../theme";

jest.mock("react-native-webview", () => {
  const { View } = jest.requireActual("react-native");
  return { WebView: View };
});
const mockJar: Record<string, { value: string }> = {};
jest.mock("@preeternal/react-native-cookie-manager", () => ({
  __esModule: true,
  default: {
    get: jest.fn(async () => ({ ...mockJar })),
    clearByName: jest.fn(async (_url: string, name: string) => {
      delete mockJar[name];
      return true;
    }),
    clearAll: jest.fn(),
  },
}));

const ACCOUNT = {
  id: hnId("user", "alice"),
  source: "hn" as const,
  instance: "news.ycombinator.com",
  username: "alice",
  isGuest: false,
};

beforeEach(() => {
  jest.useFakeTimers();
  for (const k of Object.keys(mockJar)) delete mockJar[k];
});
afterEach(() => jest.useRealTimers());

const tick = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

/** The site took the password: its cookie is in the jar. */
async function arrive() {
  mockJar.user = { value: "alice&T0ken" };
  await tick(500); // seen, and the page taken down
  await tick(200);
}

async function open(complete: jest.Mock) {
  const onSuccess = jest.fn();
  const onClose = jest.fn();
  render(
    <ThemeProvider appearance="dark" fontScale={1}>
      <HnLoginModal
        complete={complete}
        onSuccess={onSuccess}
        onClose={onClose}
      />
    </ThemeProvider>,
  );
  await tick(0);
  return { onSuccess, onClose };
}

it("signs in when the site's cookie turns up, and takes it out of the jar", async () => {
  // Left by a sign-in that was cut short: not this one's.
  mockJar.user = { value: "bob&old" };
  mockJar.reddit_session = { value: "reddit's" };
  const complete = jest.fn(async () => ACCOUNT);
  const { onSuccess } = await open(complete);
  const page = screen.getByTestId("hn-login-page");
  expect(page.props.source.uri).toBe(
    "https://news.ycombinator.com/login?goto=news",
  );
  // It keeps nothing of its own, so it always starts signed out.
  expect(page.props).toMatchObject({
    incognito: true,
    sharedCookiesEnabled: true,
  });
  await tick(3000);
  expect(complete).not.toHaveBeenCalled();

  await arrive();
  expect(complete).toHaveBeenCalledWith("alice&T0ken");
  expect(onSuccess).toHaveBeenCalledWith(ACCOUNT);
  expect(mockJar.user).toBeUndefined();
  // Reddit's session shares that jar.
  expect(mockJar.reddit_session).toBeTruthy();
  expect(CookieManager.clearAll).not.toHaveBeenCalled();
});

it("a lost connection is retried without typing the password again", async () => {
  const complete = jest
    .fn()
    .mockRejectedValueOnce(new NetworkError("Couldn't reach Hacker News."))
    .mockResolvedValueOnce(ACCOUNT);
  const { onSuccess } = await open(complete);
  await arrive();
  expect(screen.getByText("Couldn't reach Hacker News")).toBeTruthy();
  fireEvent.press(screen.getByTestId("hn-login-retry"));
  await tick(200);
  expect(complete).toHaveBeenLastCalledWith("alice&T0ken");
  expect(onSuccess).toHaveBeenCalled();
});

it("a session that's already over starts from the page again", async () => {
  const complete = jest.fn().mockRejectedValue(new NotAuthenticatedError());
  await open(complete);
  await arrive();
  fireEvent.press(screen.getByText("Sign in again"));
  await tick(0);
  expect(screen.getByTestId("hn-login-page")).toBeTruthy();
});

it("says so when the page itself doesn't load", async () => {
  await open(jest.fn().mockRejectedValue(new ParseError("?")));
  act(() => screen.getByTestId("hn-login-page").props.onError({}));
  expect(screen.getByText("Hacker News didn't load")).toBeTruthy();
  fireEvent.press(screen.getByText("Try again"));
  await tick(0);
  expect(screen.getByTestId("hn-login-page")).toBeTruthy();
});

import React from "react";
import { fireEvent, screen } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";

import { buildId } from "../../core/ids";
import type { GqlStatus } from "../../sources/reddit/gql/context";
import { GQL_CAPTURE_OPS } from "../../sources/reddit/gql/index";
import { testJwt } from "../../sources/reddit/gql/testing/jwt";
import { captureAndShare } from "../redditPageCapture";
import { AboutPage } from "../screens/settings/AboutPage";
import {
  makeAdapters,
  mockNavigation,
  renderWithAdapters,
  settle,
} from "./testUtils";

jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock("../redditPageCapture", () => ({
  captureAndShare: jest.fn(async () => ({ ok: 1, total: 1 })),
}));

const signedIn = {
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
};

const status: GqlStatus = {
  tokenKind: "user",
  tokenExpiresInSec: 3 * 3600,
  mintFailures: 0,
  // Whatever a status might hold, the row and the copy stay token-free.
  lastError: `refused ${testJwt({ sub: "t2_x" })}`,
  window: [{ host: "cf", limit: 600, remaining: 590, resetInSec: 500 }],
  deadOps: [],
  offOps: [],
};

const page = () => <AboutPage navigation={mockNavigation as never} />;

beforeEach(() => jest.clearAllMocks());

describe("Settings → About → Reddit app API", () => {
  it("reads Off where the build has no app API route", async () => {
    renderWithAdapters(page());
    await settle();
    expect(screen.getByText("Reddit app API")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
  });

  it("shows the token kind and window, and copies diagnostics without the token", async () => {
    const reddit = { account: signedIn, gqlStatus: () => status } as never;
    renderWithAdapters(page(), { adapters: makeAdapters({ reddit }) });
    await settle();
    expect(screen.getByText("Signed in")).toBeTruthy();
    expect(
      screen.getByText(
        "590 of 600 requests left · resets in 9 min · token in 3 h",
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByTestId("about-reddit-gql"));
    const copied = (Clipboard.setStringAsync as jest.Mock).mock.calls[0][0];
    expect(copied).toContain("token:user");
    expect(copied).not.toMatch(/eyJ/);
  });

  it("says the web pages are slowest signed in", async () => {
    renderWithAdapters(page());
    await settle();
    expect(
      screen.getByText(
        /Web pages read reddit\.com like a browser: signed in, the slowest/,
      ),
    ).toBeTruthy();
  });

  it("Retry all hosts also resets the app API", async () => {
    const resetGqlState = jest.fn();
    renderWithAdapters(page(), {
      adapters: makeAdapters({ reddit: { resetGqlState } as never }),
    });
    await settle();
    fireEvent.press(screen.getByTestId("about-reddit-routes-retry"));
    expect(resetGqlState).toHaveBeenCalledTimes(1);
  });

  it("captures the app API answers along with the pages, signed in", async () => {
    const fetchWebPageForDiagnostics = jest.fn(async () => "<html/>");
    const fetchGqlForDiagnostics = jest.fn(async () => "{}");
    const reddit = {
      account: signedIn,
      fetchWebPageForDiagnostics,
      fetchGqlForDiagnostics,
    } as never;
    renderWithAdapters(page(), { adapters: makeAdapters({ reddit }) });
    await settle();
    expect(screen.getByText("Capture Reddit pages and app data")).toBeTruthy();
    fireEvent.press(screen.getByTestId("about-reddit-capture"));
    const [, username, gql] = (captureAndShare as jest.Mock).mock.calls[0];
    expect(username).toBe("me");
    expect(gql.ops).toEqual(Object.keys(GQL_CAPTURE_OPS));
    void gql.fetch("GetAccount");
    expect(fetchGqlForDiagnostics).toHaveBeenCalledWith("GetAccount");
  });

  it("captures nothing signed out", async () => {
    const fetchWebPageForDiagnostics = jest.fn(async () => "<html/>");
    renderWithAdapters(page(), {
      adapters: makeAdapters({
        reddit: { fetchWebPageForDiagnostics } as never,
      }),
    });
    await settle();
    fireEvent.press(screen.getByTestId("about-reddit-capture"));
    expect(captureAndShare).not.toHaveBeenCalled();
  });
});

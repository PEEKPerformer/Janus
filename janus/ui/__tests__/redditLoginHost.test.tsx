/**
 * What the app does around the Reddit sign-in overlay (LoginHost); the
 * overlay itself is in RedditLoginModal.test.tsx.
 */
import React from "react";
import { act, render, screen } from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import type { AccountRef } from "../../core/adapter";
import { buildId } from "../../core/ids";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import type { RedditLoginModal } from "../components/RedditLoginModal";
import { ToastProvider } from "../components/Toast";
import { makeMockAdapter } from "./testUtils";

type LoginProps = React.ComponentProps<typeof RedditLoginModal>;
let mockLogin: LoginProps;
jest.mock("../components/RedditLoginModal", () => ({
  RedditLoginModal: (p: LoginProps) => {
    mockLogin = p;
    return null;
  },
}));
jest.mock("../../sources/reddit/RedditCookies", () => ({
  __esModule: true,
  default: {},
}));

// eslint-disable-next-line import/first
import { LoginHost } from "../JanusApp";

const user = (username: string): AccountRef => ({
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: username,
  }),
  source: "reddit",
  instance: "www.reddit.com",
  username,
  isGuest: false,
});

let ctx: ReturnType<typeof useAdapters>;
function Spy() {
  ctx = useAdapters();
  return null;
}

/** Sign bob in and close the login on its last step, ending up as `now`. */
async function closeLate(now: AccountRef) {
  const manager = AccountManager.fromAdapters({
    reddit: makeMockAdapter("reddit"),
    lemmy: makeMockAdapter("lemmy"),
  });
  jest.spyOn(manager, "prepareRedditLogin").mockResolvedValue();
  jest.spyOn(manager, "completeRedditLogin").mockResolvedValue(user("bob"));
  jest.spyOn(manager, "cancelRedditLogin").mockResolvedValue(now);
  render(
    <AdapterProvider manager={manager}>
      <ToastProvider>
        <Spy />
        <LoginHost />
      </ToastProvider>
    </AdapterProvider>,
  );
  act(() => ctx.requestLogin("reddit"));
  await act(async () => {
    await mockLogin.prepare!();
    await mockLogin.complete({ mode: "webview", capturedCookie: "c" });
    mockLogin.onClose();
  });
  expect(ctx.loginSource).toBeNull();
  expect(ctx.accountVersion).toBe(1);
}

it("a login closed too late to stop says who you browse as now", async () => {
  await closeLate(user("bob"));
  expect(screen.getByText("Now browsing as u/bob")).toBeTruthy();
});

it("closed and back to the account you were: nothing to say", async () => {
  await closeLate(user("alice"));
  expect(screen.queryByText(/Now browsing/)).toBeNull();
});

/**
 * The launch check of every stored session, as the screens hear about it.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { AccountManager, type SessionNews } from "../../app/AccountManager";
import type { AccountRef } from "../../core/adapter";
import { buildId } from "../../core/ids";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { makeMockAdapter } from "./testUtils";

jest.mock("../components/RedditLoginModal", () => ({
  RedditLoginModal: () => null,
}));
jest.mock("../../sources/reddit/RedditCookies", () => ({
  __esModule: true,
  default: {},
}));

// eslint-disable-next-line import/first
import { SessionCheck } from "../JanusApp";

const ref = (
  source: "reddit" | "lemmy",
  instance: string,
  username: string,
): AccountRef => ({
  id: buildId({ source, instance, kind: "user", nativeId: username }),
  source,
  instance,
  username,
  isGuest: false,
});
const ALICE = ref("reddit", "www.reddit.com", "alice");
const BOB = ref("lemmy", "lemmy.world", "bob");
const CAROL = ref("lemmy", "lemmy.zip", "carol");

let ctx: ReturnType<typeof useAdapters>;
function Spy() {
  ctx = useAdapters();
  return null;
}

/** The app with these accounts; `settle` is a server's answer about one. */
async function open(...accounts: AccountRef[]) {
  const adapters = accounts.map((account) =>
    makeMockAdapter(account.source, { instance: account.instance, account }),
  );
  const manager = AccountManager.fromAdapters({
    reddit:
      adapters.find((a) => a.source === "reddit") ?? makeMockAdapter("reddit"),
    lemmy: adapters.filter((a) => a.source === "lemmy"),
  });
  let onNews: (news: SessionNews, account: AccountRef) => void;
  jest.spyOn(manager, "confirmSessions").mockImplementation((tell) => {
    onNews = tell!;
    return new Promise(() => {}); // one server never answers
  });
  render(
    <AdapterProvider manager={manager}>
      <ToastProvider>
        <Spy />
        <SessionCheck />
      </ToastProvider>
    </AdapterProvider>,
  );
  await act(async () => {});
  /** Change what the adapter says about `account`, and report it. */
  const settle = (
    news: SessionNews,
    account: AccountRef,
    now: Partial<AccountRef>,
  ) => {
    const a = adapters.find((x) => x.account.id === account.id)!;
    (a as { account: AccountRef }).account = { ...account, ...now };
    act(() => onNews(news, account));
  };
  return { settle };
}

it("an ended session is told at once, whatever the other servers do", async () => {
  const { settle } = await open(ALICE, BOB);
  expect(ctx.accounts).toHaveLength(2);
  settle("ended", ALICE, { isGuest: true });
  expect(ctx.accounts.map((a) => a.username)).toEqual(["bob"]);
  expect(ctx.accountVersion).toBe(1);
  expect(screen.getByText("u/alice was signed out")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Sign in"));
  expect(ctx.loginSource).toBe("reddit");
});

it("a new picture shows without reloading what's being read", async () => {
  const { settle } = await open(BOB);
  settle("details", BOB, { avatarUrl: "https://lemmy.world/new.png" });
  expect(ctx.accounts[0].avatarUrl).toBe("https://lemmy.world/new.png");
  expect(ctx.accountVersion).toBe(0);
});

it("several ended sessions are all accounted for", async () => {
  const { settle } = await open(ALICE, BOB, CAROL);
  settle("ended", ALICE, { isGuest: true });
  settle("ended", BOB, { isGuest: true });
  expect(
    screen.getByText("u/alice and bob@lemmy.world were signed out"),
  ).toBeTruthy();
  settle("ended", CAROL, { isGuest: true });
  expect(screen.getByText("3 accounts were signed out")).toBeTruthy();
});

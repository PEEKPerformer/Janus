/**
 * Notifications with several Reddit accounts: only the ACTIVE one is checked
 * (foreground loop and background fetch alike). Checking another would need a
 * cookie-jar swap, which only ever happens at the user's request.
 */
import { AccountManager, type RedditSessionJar } from "../AccountManager";
import { accountId } from "../accountStore";
import { __resetPoller, pollInbox } from "../notify/poller";
import { getAccountLedger } from "../notify/ledger";
import { runBackgroundCheck } from "../notify/background";
import { setNotifyPrefs } from "../notify/prefs";
import {
  __resetNotifyRuntime,
  markNotifyReady,
  setNotifyManager,
  whenSignedIn,
} from "../notify/runtime";
import type {
  AccountRef,
  SecretBundle,
  SourceAdapter,
} from "../../core/adapter";
import { buildId } from "../../core/ids";

const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

const ref = (username: string): AccountRef => ({
  id: accountId("reddit", "www.reddit.com", username),
  source: "reddit",
  instance: "www.reddit.com",
  username,
  isGuest: false,
});

const guest = (source: "reddit" | "lemmy", instance: string): AccountRef => ({
  id: buildId({ source, instance, kind: "user", nativeId: "__guest__" }),
  source,
  instance,
  username: "guest",
  isGuest: true,
});

/** A Reddit adapter that signs in as whoever the stored secret names. */
function fakeReddit() {
  const polled: string[] = [];
  const a = {
    source: "reddit",
    instance: "www.reddit.com",
    account: guest("reddit", "www.reddit.com"),
    capabilities: {},
    async restore(secret: SecretBundle) {
      if (secret.source !== "reddit") throw new Error("wrong secret");
      a.account = ref(secret.sessionCookie);
      return a.account;
    },
    async logout() {
      a.account = guest("reddit", "www.reddit.com");
    },
    getUnreadCounts: jest.fn(async () => {
      polled.push(a.account.username);
      return { inbox: 0, messages: 0 };
    }),
    getInbox: jest.fn(async () => ({ items: [] })),
  };
  return { adapter: a as unknown as SourceAdapter, polled };
}

const lemmyGuest = (instance: string) =>
  ({
    source: "lemmy",
    instance,
    account: guest("lemmy", instance),
    capabilities: {},
    logout: async () => {},
  }) as unknown as SourceAdapter;

function jar(): RedditSessionJar & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    save: async (u) => (log.push(`save:${u}`), u),
    clear: async () => void log.push("clear"),
    install: async (u) => (log.push(`install:${u}`), true),
    forget: async (u) => void log.push(`forget:${u}`),
  };
}

beforeEach(() => {
  mockStore.clear();
  mockStore.set(
    "janus.accounts.v1",
    JSON.stringify(
      ["alice", "bob", "carol"].map((u, i) => ({
        ref: ref(u),
        secret: { source: "reddit", sessionCookie: u },
        addedAt: i,
      })),
    ),
  );
  mockStore.set("janus.redditActive.v1", JSON.stringify({ id: ref("bob").id }));
});
afterEach(() => {
  __resetPoller();
  __resetNotifyRuntime();
});

describe("notifications × several Reddit accounts", () => {
  it("the background check polls only the active Reddit account and never swaps sessions", async () => {
    const { adapter, polled } = fakeReddit();
    const j = jar();
    const manager = new AccountManager({
      factories: { createReddit: () => adapter, createLemmy: lemmyGuest },
      defaultLemmyInstance: "lemmy.ml",
      redditJar: j,
    });
    await manager.init();
    expect(manager.redditAccounts()).toHaveLength(3);
    setNotifyManager(manager);
    markNotifyReady();
    setNotifyPrefs({ enabled: true });
    j.log.length = 0;

    const signedIn = await whenSignedIn(1000);
    expect(signedIn?.map((a) => a.account.username)).toEqual(["bob"]);
    // The real path: the task reads the manager's signed-in adapters.
    await runBackgroundCheck({ post: async () => {}, badge: async () => {} });
    expect(polled).toEqual(["bob"]);
    expect(j.log).toEqual([]); // no cookie jar activity in the background
  });

  it("after a switch, the next pass checks the new active account only", async () => {
    const { adapter, polled } = fakeReddit();
    const manager = new AccountManager({
      factories: { createReddit: () => adapter, createLemmy: lemmyGuest },
      defaultLemmyInstance: "lemmy.ml",
      redditJar: jar(),
    });
    await manager.init();
    await pollInbox(manager.signedInAdapters());
    expect(await manager.switchReddit("carol")).toMatchObject({ ok: true });
    await pollInbox(manager.signedInAdapters());
    expect(polled).toEqual(["bob", "carol"]);
  });

  it("a switch mid-pass never writes the new account's inbox into the old ledger", async () => {
    const { adapter } = fakeReddit();
    const a = adapter as unknown as {
      account: AccountRef;
      getUnreadCounts: jest.Mock;
      getInbox: jest.Mock;
    };
    a.account = ref("bob");
    // The counts call answers for bob, but the app switches to carol before
    // the page read.
    a.getUnreadCounts.mockImplementation(async () => {
      a.account = ref("carol");
      return { inbox: 3, messages: 0 };
    });
    const result = await pollInbox([adapter], { force: true });
    expect(result.accounts[0]).toMatchObject({
      accountId: ref("bob").id,
      error: "auth",
    });
    expect(a.getInbox).not.toHaveBeenCalled();
    expect(getAccountLedger(ref("bob").id).seeded).toBeFalsy();
    expect(getAccountLedger(ref("carol").id).seeded).toBeFalsy();
  });
});

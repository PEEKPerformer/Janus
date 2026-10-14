/** Multi-account Reddit storage: shape, ordering and the one-time migration. */
import {
  accountId,
  loadAccounts,
  loadActiveRedditId,
  migrateRedditAccountsIfNeeded,
  redditAccountsOf,
  saveActiveRedditId,
  updateAccount,
  upsertAccount,
  type StoredAccount,
} from "../accountStore";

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

const reddit = (username: string, addedAt?: number): StoredAccount => ({
  ref: {
    id: accountId("reddit", "www.reddit.com", username),
    source: "reddit",
    instance: "www.reddit.com",
    username,
    isGuest: false,
  },
  secret: { source: "reddit", sessionCookie: `c-${username}` },
  ...(addedAt !== undefined ? { addedAt } : {}),
});

const lemmy = (username: string): StoredAccount => ({
  ref: {
    id: accountId("lemmy", "lemmy.world", username),
    source: "lemmy",
    instance: "lemmy.world",
    username,
    isGuest: false,
  },
  secret: { source: "lemmy", jwt: "j" },
});

beforeEach(() => mockStore.clear());

describe("multi-account Reddit storage", () => {
  it("migrates the single-account shape: that account becomes active, order is backfilled", async () => {
    mockStore.set(
      "janus.accounts.v1",
      JSON.stringify([reddit("alice"), lemmy("ann")]),
    );
    expect(await loadActiveRedditId()).toBeUndefined();
    const out = await migrateRedditAccountsIfNeeded();
    expect(out.activeId).toBe(reddit("alice").ref.id);
    expect(await loadActiveRedditId()).toBe(reddit("alice").ref.id);
    expect((await loadAccounts()).map((a) => a.addedAt)).toEqual([0, 1]);
  });

  it("is idempotent: once the active key exists it never re-picks", async () => {
    mockStore.set("janus.accounts.v1", JSON.stringify([reddit("alice")]));
    await migrateRedditAccountsIfNeeded();
    await saveActiveRedditId(null); // the user removed the active account
    await upsertAccount(reddit("bob"));
    expect((await migrateRedditAccountsIfNeeded()).activeId).toBeNull();
  });

  it("no Reddit account: records 'none active' so it runs once", async () => {
    mockStore.set("janus.accounts.v1", JSON.stringify([lemmy("ann")]));
    expect((await migrateRedditAccountsIfNeeded()).activeId).toBeNull();
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: null,
    });
  });

  it("upsert keeps an account's place and addedAt, and a fresh sign-in clears needs-sign-in", async () => {
    await upsertAccount(reddit("alice"), 100);
    await upsertAccount(reddit("bob"), 200);
    await updateAccount(reddit("alice").ref.id, { needsSignIn: true });
    expect((await loadAccounts())[0].needsSignIn).toBe(true);
    await upsertAccount(reddit("alice"), 300);
    const list = await loadAccounts();
    expect(list.map((a) => [a.ref.username, a.addedAt, a.needsSignIn])).toEqual(
      [
        ["alice", 100, undefined],
        ["bob", 200, undefined],
      ],
    );
  });

  it("orders the switcher by addedAt (stable for ties)", () => {
    const list = [
      reddit("carol", 3),
      lemmy("ann"),
      reddit("alice", 1),
      reddit("bob", 1),
    ];
    expect(redditAccountsOf(list).map((a) => a.ref.username)).toEqual([
      "alice",
      "bob",
      "carol",
    ]);
  });
});

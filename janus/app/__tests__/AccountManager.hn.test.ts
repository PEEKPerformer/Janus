/** The one Hacker News account: kept, launched, ended and replaced. */
import { AccountManager } from "../AccountManager";
import { loadAccounts } from "../accountStore";
import type { SourceAdapter } from "../../core/adapter";
import { createFakeHnSite } from "../../sources/demo/hnSite";
import { HnAdapter, hnId } from "../../sources/hn";
import { NetworkError } from "../../core/errors";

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

const guest = (source: "reddit" | "lemmy", instance: string) =>
  ({
    source,
    instance,
    account: {
      id: `${source}:g`,
      source,
      instance,
      username: "",
      isGuest: true,
    },
    capabilities: {},
    restore: async () => ({ isGuest: true }),
    logout: async () => {},
  }) as unknown as SourceAdapter;

const site = createFakeHnSite([{ id: 1, by: "pg", title: "One" }]);
let offline = false;

/** The app, started afresh over what's stored. */
async function launch() {
  const hn = new HnAdapter({
    fetchJson: async () => null,
    fetchSite: async (path, req) => {
      if (offline) throw new NetworkError("Couldn't reach Hacker News.");
      return site.fetchSite(path, req);
    },
  });
  const manager = new AccountManager({
    factories: {
      createReddit: () => guest("reddit", "www.reddit.com"),
      createLemmy: (i) => guest("lemmy", i),
      createHn: () => hn,
    },
    defaultLemmyInstance: "lemmy.world",
  });
  await manager.init();
  return { hn, manager };
}
const signIn = async (
  { hn, manager }: Awaited<ReturnType<typeof launch>>,
  name: string,
) => {
  const { account, secret } = await hn.completeLogin({
    mode: "webview",
    capturedCookie: site.cookieFor(name),
  });
  await manager.onLoginSuccess(account, secret);
};

beforeEach(() => {
  mockStore.clear();
  offline = false;
});

it("is there at the next launch, before the site has answered", async () => {
  const first = await launch();
  expect(first.manager.accounts()).toEqual([]);
  await signIn(first, "alice");
  expect(first.manager.accounts().map((a) => a.username)).toEqual(["alice"]);

  offline = true;
  const { hn, manager } = await launch();
  expect(hn.account).toMatchObject({ username: "alice", isGuest: false });
  // Not being able to ask ends nothing.
  expect(await manager.confirmSessions()).toEqual({
    changed: false,
    ended: [],
  });
  expect(hn.account.isGuest).toBe(false);
  offline = false;
  await hn.vote(hnId("post", 1), 1);
  expect(site.votes.get("alice")).toEqual(new Set([1]));
});

it("a session the site ended is remembered as that, until you forget it", async () => {
  await signIn(await launch(), "alice");
  const stored = JSON.parse(mockStore.get("janus.accounts.v1")!);
  stored[0].secret.cookie = "alice&ended";
  mockStore.set("janus.accounts.v1", JSON.stringify(stored));

  const { hn, manager } = await launch();
  const news: string[] = [];
  await manager.confirmSessions((n, a) => news.push(`${n} ${a.username}`));
  expect(news).toEqual(["ended alice"]);
  expect(hn.account.isGuest).toBe(true);
  expect(manager.lapsedOn(hn)?.username).toBe("alice");
  // Nothing to do with a Lemmy server's.
  expect(manager.lapsedLemmy("lemmy.world")).toBeUndefined();

  const again = await launch();
  expect(again.manager.lapsedOn(again.hn)?.username).toBe("alice");
  await again.manager.forgetLapsed(again.manager.lapsedOn(again.hn));
  expect(again.manager.lapsedOn(again.hn)).toBeUndefined();
  expect(await loadAccounts()).toEqual([]);
});

it("there's one: signing in as someone else takes its place", async () => {
  const app = await launch();
  await signIn(app, "alice");
  await app.hn.logout();
  await signIn(app, "bob");
  expect((await loadAccounts()).map((a) => a.ref.username)).toEqual(["bob"]);
  await app.manager.logout(app.hn.account);
  expect(app.hn.account.isGuest).toBe(true);
  expect(await loadAccounts()).toEqual([]);
});

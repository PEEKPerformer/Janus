import { AccountManager, adapterKey, keyForEntity } from "../AccountManager";
import {
  upsertAccount,
  accountId,
  loadAccounts,
  type StoredAccount,
} from "../accountStore";
import { registerAccountCache } from "../accountCaches";
import { cachedCommunity, rememberCommunity } from "../communityAbout";
import { NetworkError, NotAuthenticatedError } from "../../core/errors";
import { LemmyAdapter } from "../../sources/lemmy/lemmy-adapter";
import type {
  SourceAdapter,
  AccountRef,
  SecretBundle,
} from "../../core/adapter";
import { buildId, type SourceKind } from "../../core/ids";
import type { Community } from "../../core/model";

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

/**
 * Minimal fake adapter: only the surface AccountManager touches (source,
 * instance, account, restore, logout). `restoreBehavior` lets a test simulate a
 * good JWT, a stale one (returns guest), or a thrown error.
 */
function fakeAdapter(
  source: SourceKind,
  instance: string,
  restoreBehavior: Behavior = "ok",
): SourceAdapter {
  const guest: AccountRef = {
    id: buildId({ source, instance, kind: "user", nativeId: "__guest__" }),
    source,
    instance,
    username: "guest",
    isGuest: true,
  };
  const a: Partial<SourceAdapter> & { account: AccountRef } = {
    source,
    instance,
    capabilities: {} as SourceAdapter["capabilities"],
    account: guest,
    async restore(secret: SecretBundle) {
      if (restoreBehavior === "throw")
        throw new NetworkError("Couldn't reach the server.");
      if (restoreBehavior === "rejected") throw new NotAuthenticatedError();
      if (restoreBehavior === "stale") {
        a.account = guest;
        return guest;
      }
      a.account = {
        id: accountId(source, instance, "alice"),
        source,
        instance,
        username: "alice",
        isGuest: false,
      };
      void secret;
      return a.account;
    },
    async logout() {
      a.account = guest;
    },
    restoreOffline(_secret: SecretBundle, account: AccountRef) {
      a.account = account;
      return account;
    },
  };
  return a as SourceAdapter;
}

type Behavior = "ok" | "stale" | "throw" | "rejected";

function makeManager(restoreBehavior: Behavior = "ok") {
  const created: Record<string, SourceAdapter> = {};
  const factories = {
    createReddit: () => {
      const a = fakeAdapter("reddit", "www.reddit.com", restoreBehavior);
      created["reddit"] = a;
      return a;
    },
    createLemmy: (instance: string) => {
      const a = fakeAdapter("lemmy", instance, restoreBehavior);
      created[`lemmy:${instance}`] = a;
      return a;
    },
  };
  const mgr = new AccountManager({
    factories,
    defaultLemmyInstance: "lemmy.ml",
  });
  return { mgr, created };
}

const lemmyAccount = (instance: string): StoredAccount => ({
  ref: {
    id: accountId("lemmy", instance, "alice"),
    source: "lemmy",
    instance,
    username: "alice",
    isGuest: false,
  },
  secret: { source: "lemmy", jwt: `jwt-${instance}` },
});

/** A Lemmy adapter's own id for her: a number. */
const LEMMY_ALICE = buildId({
  source: "lemmy",
  instance: "hexbear.net",
  kind: "user",
  nativeId: "7",
});

beforeEach(() => mockStore.clear());

describe("adapterKey / keyForEntity", () => {
  it("keys by source:instance, lowercased", () => {
    expect(adapterKey("lemmy", "HexBear.net")).toBe("lemmy:hexbear.net");
    expect(keyForEntity({ source: "reddit", instance: "www.reddit.com" })).toBe(
      "reddit:www.reddit.com",
    );
  });
});

describe("AccountManager.init", () => {
  it("always registers Reddit + the default Lemmy instance", async () => {
    const { mgr } = makeManager();
    await mgr.init();
    expect(mgr.reddit().source).toBe("reddit");
    expect(mgr.get("lemmy:lemmy.ml")).toBeTruthy();
  });

  it("restores every stored account and signs them in", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    await upsertAccount(lemmyAccount("lemmy.ml"));
    const { mgr } = makeManager("ok");
    await mgr.init();
    const instances = mgr
      .accounts()
      .map((a) => a.instance)
      .sort();
    expect(instances).toEqual(["hexbear.net", "lemmy.ml"]);
    expect(mgr.signedInAdapters()).toHaveLength(2);
  });

  it("signs out accounts whose secret is stale on restore", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    const { mgr } = makeManager("stale");
    await mgr.init();
    const { ended } = await mgr.confirmSessions();
    expect(ended.map((a) => a.instance)).toEqual(["hexbear.net"]);
    expect(mgr.accounts()).toHaveLength(0);
    // the adapter still exists for guest browsing, just not signed in
    expect(mgr.get("lemmy:hexbear.net")).toBeTruthy();
  });

  it("signs out accounts the server rejects, and drops their caches", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    const sweep = jest.fn();
    const off = registerAccountCache({ removeForAccount: sweep });
    const { mgr } = makeManager("rejected");
    await mgr.init();
    await mgr.confirmSessions();
    off();
    expect(mgr.accounts()).toHaveLength(0);
    expect(await loadAccounts()).toMatchObject([{ needsSignIn: true }]);
    expect(sweep).toHaveBeenCalledWith(lemmyAccount("hexbear.net").ref.id);
  });

  it("an offline cold start keeps the account signed in and its caches intact", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    const sweep = jest.fn();
    const off = registerAccountCache({ removeForAccount: sweep });
    const { mgr } = makeManager("throw"); // the network is unreachable
    await mgr.init();
    expect(await mgr.confirmSessions()).toEqual({ changed: false, ended: [] });
    off();
    expect(mgr.accounts().map((a) => a.instance)).toEqual(["hexbear.net"]);
    expect(await loadAccounts()).toHaveLength(1);
    expect(sweep).not.toHaveBeenCalled();
  });

  it("a new avatar or name is stored, without starting the feeds over", async () => {
    // Builds up to 0.7.17 stored the avatar's plain address; the adapter now
    // asks for a small copy of it.
    const alice = lemmyAccount("hexbear.net");
    const avatar = "https://hexbear.net/pictrs/image/abc.png";
    await upsertAccount({
      ...alice,
      ref: { ...alice.ref, id: LEMMY_ALICE, avatarUrl: avatar },
    });
    const launch = async () => {
      const mgr = new AccountManager({
        factories: {
          createReddit: () => fakeAdapter("reddit", "www.reddit.com"),
          createLemmy: (instance) =>
            new LemmyAdapter({
              instance,
              fetchJson: async () => ({
                my_user: {
                  local_user_view: {
                    person: { id: 7, name: "alice", display_name: "A", avatar },
                  },
                },
              }),
            }),
        },
        defaultLemmyInstance: "hexbear.net",
      });
      await mgr.init();
      return { mgr, ...(await mgr.confirmSessions()) };
    };
    const first = await launch();
    expect(first).toMatchObject({ changed: false, ended: [] });
    const live = first.mgr.get("lemmy:hexbear.net")!.account;
    expect(live.avatarUrl).toMatch(/abc\.png\?/);
    expect(await loadAccounts()).toMatchObject([
      { ref: live, secret: alice.secret },
    ]);
    expect(live.displayName).toBe("A");
    expect((await launch()).changed).toBe(false);
  });

  it("an account an old build stored under another id settles in one launch", async () => {
    await upsertAccount({
      ...lemmyAccount("hexbear.net"),
      ref: { ...lemmyAccount("hexbear.net").ref, id: LEMMY_ALICE },
    });
    const changed = async () => {
      const { mgr } = makeManager("ok"); // the server's id for alice differs
      await mgr.init();
      return (await mgr.confirmSessions()).changed;
    };
    expect(await changed()).toBe(true);
    expect(await changed()).toBe(false);
    expect(await loadAccounts()).toHaveLength(1);
  });
});

describe("what the server knows about a Lemmy account that the store doesn't", () => {
  const AVATAR = "https://hexbear.net/pictrs/image/a.png";

  /** A launch with `ref` stored, on the real adapter. */
  async function launch() {
    const person = { id: 7, name: "alice", avatar: AVATAR };
    const adapter = new LemmyAdapter({
      instance: "hexbear.net",
      fetchJson: async () => ({ my_user: { local_user_view: { person } } }),
    });
    const mgr = new AccountManager({
      factories: {
        createReddit: () => fakeAdapter("reddit", "www.reddit.com"),
        createLemmy: () => adapter,
      },
      defaultLemmyInstance: "hexbear.net",
    });
    await mgr.init();
    const heard = jest.fn();
    const { changed } = await mgr.confirmSessions(heard);
    return { changed, news: heard.mock.calls.map(([n]) => n), adapter };
  }
  const id = (nativeId: string) =>
    buildId({
      source: "lemmy",
      instance: "hexbear.net",
      kind: "user",
      nativeId,
    });

  it("a picture is news once, and never a change of who is signed in", async () => {
    // As builds before 0.7.18 stored it: the full-size picture.
    const alice = lemmyAccount("hexbear.net");
    alice.ref = { ...alice.ref, id: id("7"), avatarUrl: AVATAR };
    await upsertAccount({ ...alice, addedAt: 3 });
    const first = await launch();
    expect(first).toMatchObject({ changed: false, news: ["details"] });
    expect(await loadAccounts()).toEqual([
      { ...alice, addedAt: 3, ref: first.adapter.account },
    ]);
    expect(first.adapter.account.avatarUrl).not.toBe(AVATAR);
    expect(await launch()).toMatchObject({ changed: false, news: [] });
  });

  it("its number replaces the name an old build went by", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    expect(await launch()).toMatchObject({ changed: true, news: ["changed"] });
    expect((await loadAccounts()).map((a) => a.ref.id)).toEqual([id("7")]);
    expect(await launch()).toMatchObject({ changed: false, news: [] });
  });
});

describe("a Lemmy session that's over", () => {
  /** A launch, with the server asked about every session. */
  const launch = async (server: Behavior) => {
    const { mgr } = makeManager(server);
    await mgr.init();
    const asked = await mgr.confirmSessions();
    return { mgr, ...asked, who: mgr.accounts().map((a) => a.instance) };
  };
  const stored = async () =>
    (await loadAccounts()).map(({ needsSignIn, sessionRefused }) =>
      sessionRefused ? "refused" : needsSignIn ? "lapsed" : "ok",
    );
  beforeEach(() => upsertAccount(lemmyAccount("hexbear.net")));

  it("says whose it was, and asks once more at the next launch", async () => {
    const first = await launch("rejected");
    expect(first.mgr.lapsedLemmy("Hexbear.net")?.username).toBe("alice");
    expect(await stored()).toEqual(["lapsed"]);

    // The server was having a bad day: nothing to sign in to again.
    const second = await launch("ok");
    expect(second).toMatchObject({ changed: true, ended: [] });
    expect(second.who).toEqual(["hexbear.net"]);
    expect(second.mgr.lapsedLemmy("hexbear.net")).toBeUndefined();
    expect(await stored()).toEqual(["ok"]);
  });

  it("a second no is final, and isn't announced again", async () => {
    await launch("rejected");
    const second = await launch("stale");
    expect(second).toMatchObject({ changed: false, ended: [], who: [] });
    expect(await stored()).toEqual(["refused"]);
    const third = await launch("ok"); // not asked
    expect(third.who).toEqual([]);
    expect(third.mgr.lapsedLemmy("hexbear.net")?.username).toBe("alice");
  });

  it("offline at that launch, it's asked at the one after", async () => {
    await launch("rejected");
    expect((await launch("throw")).who).toEqual([]);
    expect(await stored()).toEqual(["lapsed"]);
    expect((await launch("ok")).who).toEqual(["hexbear.net"]);
  });

  it("signing in again clears it", async () => {
    const { mgr } = await launch("rejected");
    const alice = lemmyAccount("hexbear.net");
    mgr.get("lemmy:hexbear.net")!.restoreOffline!(alice.secret, alice.ref);
    await mgr.onLoginSuccess(alice.ref, alice.secret);
    expect(mgr.lapsedLemmy("hexbear.net")).toBeUndefined();
    expect(await stored()).toEqual(["ok"]);
    await mgr.logout(alice.ref);
    expect(mgr.lapsedLemmy("hexbear.net")).toBeUndefined();
  });

  describe("signing in while the old session is still being asked about", () => {
    const TIMEOUT = new NetworkError("hexbear.net timed out.");
    const REFUSED = new NetworkError("Lemmy: not_logged_in", 400);

    /** Launch on a server that keeps the old token waiting; sign in as `me`. */
    async function signInMeanwhile(me: string, answer: Error) {
      let settle = () => {};
      const adapter = new LemmyAdapter({
        instance: "hexbear.net",
        fetchJson: async (url, init) => {
          if (url.includes("/user/login")) return { jwt: "NEW" };
          if (init?.headers?.Authorization !== "Bearer NEW")
            return new Promise((_, reject) => {
              settle = () => reject(answer);
            });
          const person = { id: me === "alice" ? 1 : 2, name: me };
          return { my_user: { local_user_view: { person } } };
        },
      });
      const mgr = new AccountManager({
        factories: {
          createReddit: () => fakeAdapter("reddit", "www.reddit.com"),
          createLemmy: (i) =>
            i === "hexbear.net" ? adapter : fakeAdapter("lemmy", i),
        },
        defaultLemmyInstance: "lemmy.ml",
      });
      await mgr.init();
      const asked = mgr.confirmSessions();
      const { account, secret } = await adapter.completeLogin({
        mode: "credentials",
        usernameOrEmail: me,
        password: "pw",
      });
      await mgr.onLoginSuccess(account, secret);
      settle();
      return { mgr, adapter, asked: await asked };
    }

    it.each([
      ["times out", "alice", TIMEOUT],
      ["is refused", "alice", REFUSED],
      ["times out, as someone else", "bob", TIMEOUT],
      ["is refused, as someone else", "bob", REFUSED],
    ])("the sign-in stands when that %s", async (_how, me, answer) => {
      await launch("rejected");
      const { mgr, adapter, asked } = await signInMeanwhile(me, answer);
      expect(adapter.account.username).toBe(me);
      expect(mgr.lapsedLemmy("hexbear.net")).toBeUndefined();
      expect(asked).toMatchObject({ ended: [] });
      expect(await stored()).not.toContain("refused");
    });

    it("so does one made before the launch check of a good session failed", async () => {
      const { adapter, asked } = await signInMeanwhile("bob", TIMEOUT);
      expect(adapter.account.username).toBe("bob");
      // The sign-in itself told the UI.
      expect(asked).toEqual({ changed: false, ended: [] });
    });
  });

  it("signing out during the launch check isn't a session that ended", async () => {
    let answer = () => {};
    const adapter = new LemmyAdapter({
      instance: "hexbear.net",
      fetchJson: () =>
        new Promise((_, reject) => {
          answer = () => reject(new NetworkError("not_logged_in", 400));
        }),
    });
    const mgr = new AccountManager({
      factories: {
        createReddit: () => fakeAdapter("reddit", "www.reddit.com"),
        createLemmy: () => adapter,
      },
      defaultLemmyInstance: "hexbear.net",
    });
    await mgr.init();
    const asked = mgr.confirmSessions();
    await mgr.logout(adapter.account);
    answer();
    expect(await asked).toEqual({ changed: false, ended: [] });
  });

  it("can be forgotten, and goes with its instance", async () => {
    await upsertAccount(lemmyAccount("lemmygrad.ml"));
    const { mgr } = await launch("rejected");
    await mgr.forgetLapsedLemmy("hexbear.net");
    expect(mgr.lapsedLemmy("hexbear.net")).toBeUndefined();
    await mgr.removeBrowseInstance("lemmygrad.ml");
    expect(await loadAccounts()).toEqual([]);
    const { mgr: next } = await launch("ok");
    expect(next.get("lemmy:lemmygrad.ml")).toBeUndefined();
  });

  it("is told at once, not when the slowest server has answered", async () => {
    await upsertAccount(lemmyAccount("lemmygrad.ml"));
    const { mgr } = makeManager("rejected");
    await mgr.init();
    mgr.get("lemmy:lemmygrad.ml")!.restore = () => new Promise(() => {});
    const heard = await new Promise((r) => {
      void mgr.confirmSessions((news, { instance }) => r([news, instance]));
    });
    expect(heard).toEqual(["ended", "hexbear.net"]);
  });

  it("several ending at once are all remembered", async () => {
    await upsertAccount(lemmyAccount("lemmygrad.ml"));
    await upsertAccount(lemmyAccount("lemmy.world"));
    await launch("rejected");
    expect(await stored()).toEqual(["lapsed", "lapsed", "lapsed"]);
  });
});

it("two accounts stored for one instance: the last one added signs in", async () => {
  const bob = lemmyAccount("hexbear.net");
  bob.ref = {
    ...bob.ref,
    id: accountId("lemmy", "hexbear.net", "bob"),
    username: "bob",
  };
  await upsertAccount({ ...bob, addedAt: 2 });
  await upsertAccount({ ...lemmyAccount("hexbear.net"), addedAt: 1 });
  await upsertAccount({ ...lemmyAccount("lemmy.world"), addedAt: 0 });
  const { mgr } = makeManager("throw"); // the stored names, unconfirmed
  await mgr.init();
  expect(mgr.accounts().map((a) => a.username + "@" + a.instance)).toEqual([
    "bob@hexbear.net",
    "alice@lemmy.world",
  ]);
  expect(await loadAccounts()).toHaveLength(2);
});

describe("adapterForEntity — routing by origin", () => {
  it("routes an action to the adapter that owns the entity's instance", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    await upsertAccount(lemmyAccount("lemmy.ml"));
    const { mgr } = makeManager("ok");
    await mgr.init();

    const hexPost = { source: "lemmy" as const, instance: "hexbear.net" };
    const mlPost = { source: "lemmy" as const, instance: "lemmy.ml" };
    expect(mgr.adapterForEntity(hexPost).instance).toBe("hexbear.net");
    expect(mgr.adapterForEntity(mlPost).instance).toBe("lemmy.ml");
    expect(mgr.adapterForEntity(hexPost)).not.toBe(
      mgr.adapterForEntity(mlPost),
    );
  });

  it("lazily creates a guest adapter for an unknown federated instance", async () => {
    const { mgr } = makeManager("ok");
    await mgr.init();
    const adapter = mgr.adapterForEntity({
      source: "lemmy",
      instance: "feddit.org",
    });
    expect(adapter.instance).toBe("feddit.org");
    expect(mgr.get("lemmy:feddit.org")).toBe(adapter);
  });

  it("routes Reddit entities to the single Reddit adapter", async () => {
    const { mgr } = makeManager("ok");
    await mgr.init();
    expect(
      mgr.adapterForEntity({ source: "reddit", instance: "www.reddit.com" }),
    ).toBe(mgr.reddit());
  });
});

describe("login / logout lifecycle", () => {
  it("persists a new account on login and exposes it", async () => {
    const { mgr } = makeManager("ok");
    await mgr.init();
    const account: AccountRef = {
      id: accountId("lemmy", "lemmygrad.ml", "comrade"),
      source: "lemmy",
      instance: "lemmygrad.ml",
      username: "comrade",
      isGuest: false,
    };
    await mgr.onLoginSuccess(account, { source: "lemmy", jwt: "fresh" });
    expect(mgr.get("lemmy:lemmygrad.ml")).toBeTruthy();
    // re-init from disk to prove it persisted
    const { mgr: mgr2 } = makeManager("ok");
    await mgr2.init();
    expect(mgr2.accounts().map((a) => a.instance)).toContain("lemmygrad.ml");
  });

  it("signing in drops the community copies read as a guest", async () => {
    const { mgr } = makeManager("ok");
    await mgr.init();
    const community = {
      id: "lemmy:lemmygrad.ml:community:7",
      subscription: "none",
    } as unknown as Community;
    rememberCommunity(community);
    expect(cachedCommunity(community.id)).toEqual(community);
    await mgr.onLoginSuccess(lemmyAccount("lemmygrad.ml").ref, {
      source: "lemmy",
      jwt: "fresh",
    });
    expect(cachedCommunity(community.id)).toBeNull();
  });

  it("a second account on an instance replaces the first, for good", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    await upsertAccount(lemmyAccount("lemmy.world"));
    const { mgr } = makeManager();
    await mgr.init();
    const bob: AccountRef = {
      id: accountId("lemmy", "hexbear.net", "bob"),
      source: "lemmy",
      instance: "hexbear.net",
      username: "bob",
      isGuest: false,
    };
    await mgr.onLoginSuccess(bob, { source: "lemmy", jwt: "bob" });
    // Both stored would both sign in at the next launch.
    expect(
      (await loadAccounts()).map((a) => a.ref.username + a.ref.instance),
    ).toEqual(["alicelemmy.world", "bobhexbear.net"]);
  });

  it("logging out reverts the adapter to guest and forgets the account", async () => {
    await upsertAccount(lemmyAccount("hexbear.net"));
    const { mgr } = makeManager("ok");
    await mgr.init();
    const account = mgr.accounts().find((a) => a.instance === "hexbear.net")!;
    await mgr.logout(account);
    expect(mgr.get("lemmy:hexbear.net")!.account.isGuest).toBe(true);
    const { mgr: mgr2 } = makeManager("ok");
    await mgr2.init();
    expect(mgr2.accounts()).toHaveLength(0);
  });
});

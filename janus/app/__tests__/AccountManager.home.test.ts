import {
  AccountManager,
  parseInstanceStats,
  probeLemmyInstance,
  validateLemmyInstance,
} from "../AccountManager";
import {
  accountId,
  addBrowseInstance,
  loadBrowseInstances,
  loadHomeInstance,
  upsertAccount,
} from "../accountStore";
import type { AccountRef, SourceAdapter } from "../../core/adapter";
import { buildId, type SourceKind } from "../../core/ids";
import { LEMMY_USER_AGENT } from "../../sources/lemmy/lemmy-adapter";

const mockStore = new Map<string, string>();
let mockFail = false;
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => {
    if (mockFail) throw new Error("keychain locked");
    return mockStore.get(k) ?? null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

function fakeAdapter(source: SourceKind, instance: string): SourceAdapter {
  const guest: AccountRef = {
    id: buildId({ source, instance, kind: "user", nativeId: "__guest__" }),
    source,
    instance,
    username: "guest",
    isGuest: true,
  };
  const a = {
    source,
    instance,
    account: guest,
    async restore() {
      a.account = {
        id: accountId(source, instance, "alice"),
        source,
        instance,
        username: "alice",
        isGuest: false,
      };
      return a.account;
    },
    async logout() {
      a.account = guest;
    },
  };
  return a as unknown as SourceAdapter;
}

const makeManager = () =>
  new AccountManager({
    factories: {
      createReddit: () => fakeAdapter("reddit", "www.reddit.com"),
      createLemmy: (i) => fakeAdapter("lemmy", i),
    },
    defaultLemmyInstance: "hexbear.net",
  });

const lemmyHosts = (m: AccountManager) =>
  m
    .lemmyAdapters()
    .map((a) => a.instance)
    .sort();

beforeEach(() => {
  mockStore.clear();
  mockFail = false;
});

describe("home instance on init", () => {
  it("a fresh install starts on the recommended home and persists it", async () => {
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("hexbear.net");
    expect(lemmyHosts(m)).toEqual(["hexbear.net"]);
    expect(await loadHomeInstance()).toBe("hexbear.net");
  });

  it("an existing install (accounts store present) migrates to lemmy.ml", async () => {
    mockStore.set("janus.accounts.v1", "[]");
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("lemmy.ml");
    expect(lemmyHosts(m)).toEqual(["lemmy.ml"]);
    expect(await loadHomeInstance()).toBe("lemmy.ml");
  });

  it("a pre-multi-account install (legacy keys) migrates to lemmy.ml", async () => {
    mockStore.set("lemmyInstance", "hexbear.net");
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("lemmy.ml");
    // The legacy instance still comes across as a browse instance.
    expect(lemmyHosts(m)).toEqual(["hexbear.net", "lemmy.ml"]);
  });

  it("a relaunch mid-onboarding keeps the fresh home (accounts store now exists)", async () => {
    await makeManager().init(); // first launch writes janus.accounts.v1
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("hexbear.net");
  });

  it("a stored home wins over everything", async () => {
    mockStore.set("janus.accounts.v1", "[]");
    mockStore.set("janus.lemmyHome.v1", "lemmy.zip");
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("lemmy.zip");
  });

  it("a Keychain error runs on lemmy.ml without persisting", async () => {
    mockFail = true;
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("lemmy.ml");
    mockFail = false;
    expect(await loadHomeInstance()).toBeNull();
  });
});

describe("setHomeInstance", () => {
  it("auto: drops a guest default that isn't in the browse list", async () => {
    const m = makeManager();
    await m.init();
    await m.setHomeInstance("Lemmy.World");
    expect(m.defaultLemmy).toBe("lemmy.world");
    expect(lemmyHosts(m)).toEqual(["lemmy.world"]);
    expect(await loadHomeInstance()).toBe("lemmy.world");
    // …and it sticks across launches.
    const m2 = makeManager();
    await m2.init();
    expect(lemmyHosts(m2)).toEqual(["lemmy.world"]);
  });

  it("auto: keeps the old home when it's in the browse list", async () => {
    const m = makeManager();
    await m.init();
    await m.addBrowseInstance("hexbear.net");
    await m.setHomeInstance("lemmy.world");
    expect(lemmyHosts(m)).toEqual(["hexbear.net", "lemmy.world"]);
  });

  it("drop: removes a guest old home even if it was listed", async () => {
    const m = makeManager();
    await m.init();
    await addBrowseInstance("hexbear.net");
    await m.setHomeInstance("lemmy.world", { previous: "drop" });
    expect(lemmyHosts(m)).toEqual(["lemmy.world"]);
    expect(await loadBrowseInstances()).not.toContain("hexbear.net");
  });

  it("never drops an old home with a signed-in account", async () => {
    await upsertAccount({
      ref: {
        id: accountId("lemmy", "hexbear.net", "alice"),
        source: "lemmy",
        instance: "hexbear.net",
        username: "alice",
        isGuest: false,
      },
      secret: { source: "lemmy", jwt: "jwt" },
    });
    const m = makeManager();
    await m.init();
    expect(m.defaultLemmy).toBe("lemmy.ml"); // accounts existed: migrated
    await m.setHomeInstance("lemmy.ml"); // no-op
    await m.setHomeInstance("lemmy.world", { previous: "drop" });
    expect(lemmyHosts(m)).toEqual(["hexbear.net", "lemmy.world"]);
  });

  it("keep: the old home stays as a browse instance (Settings → Make home)", async () => {
    const m = makeManager();
    await m.init();
    await m.setHomeInstance("lemmy.world", { previous: "keep" });
    expect(lemmyHosts(m)).toEqual(["hexbear.net", "lemmy.world"]);
    const m2 = makeManager();
    await m2.init();
    expect(lemmyHosts(m2)).toEqual(["hexbear.net", "lemmy.world"]);
  });

  it("removeBrowseInstance refuses the home", async () => {
    const m = makeManager();
    await m.init();
    await expect(m.removeBrowseInstance("hexbear.net")).rejects.toThrow(
      /home instance/,
    );
  });
});

describe("transient adapters stay out of the feed pool", () => {
  it("an instance reached only through federated content isn't in lemmyAdapters", async () => {
    const m = makeManager();
    await m.init();
    const remote = m.adapterForEntity({
      source: "lemmy",
      instance: "lemmy.dbzer0.com",
    });
    expect(remote.instance).toBe("lemmy.dbzer0.com");
    expect(m.get("lemmy:lemmy.dbzer0.com")).toBe(remote);
    expect(lemmyHosts(m)).toEqual(["hexbear.net"]);
    // Choosing it promotes it.
    m.ensureLemmyInstance("lemmy.dbzer0.com");
    expect(lemmyHosts(m)).toEqual(["hexbear.net", "lemmy.dbzer0.com"]);
  });
});

describe("instance stats", () => {
  const site = {
    site_view: {
      site: { name: "Hexbear" },
      counts: { users_active_month: 1305, users: 30450, communities: 141 },
      local_site: {
        registration_mode: "RequireApplication",
        enable_downvotes: false,
      },
    },
  };

  it("validateLemmyInstance returns stats from /api/v3/site", async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => site,
    }));
    const r = await validateLemmyInstance("hexbear.net", fetchImpl);
    expect(r).toEqual({
      ok: true,
      instance: "hexbear.net",
      name: "Hexbear",
      stats: {
        mau: 1305,
        users: 30450,
        communities: 141,
        registrationMode: "RequireApplication",
        downvotes: false,
      },
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://hexbear.net/api/v3/site",
      expect.objectContaining({
        headers: expect.objectContaining({ "User-Agent": LEMMY_USER_AGENT }),
      }),
    );
  });

  it("parseInstanceStats tolerates missing/odd fields", () => {
    expect(parseInstanceStats({ site_view: {} })).toBeUndefined();
    expect(parseInstanceStats(null)).toBeUndefined();
    expect(
      parseInstanceStats({
        site_view: { counts: { users_active_month: "x" } },
      }),
    ).toBeUndefined();
  });

  it("probeLemmyInstance reads NodeInfo with the Lemmy UA", async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        software: { name: "lemmy", version: "0.19.19" },
        usage: { users: { total: 30450, activeMonth: 1305 } },
        openRegistrations: true,
      }),
    }));
    const r = await probeLemmyInstance("hexbear.net", fetchImpl);
    expect(r).toEqual({
      ok: true,
      instance: "hexbear.net",
      software: "lemmy",
      stats: { mau: 1305, users: 30450 },
      openRegistrations: true,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://hexbear.net/nodeinfo/2.1",
      expect.objectContaining({
        headers: expect.objectContaining({ "User-Agent": LEMMY_USER_AGENT }),
      }),
    );
  });

  it("probeLemmyInstance: not Lemmy, unreachable, not a host", async () => {
    const piefed = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ software: { name: "piefed" } }),
    }));
    expect(await probeLemmyInstance("piefed.social", piefed)).toMatchObject({
      ok: false,
      reason: "notLemmy",
    });
    const down = jest.fn(async () => {
      throw new Error("offline");
    });
    expect(await probeLemmyInstance("lemmy.world", down)).toMatchObject({
      ok: false,
      reason: "network",
    });
    const never = jest.fn();
    expect(await probeLemmyInstance("hello world", never)).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    expect(never).not.toHaveBeenCalled();
  });

  it("probeLemmyInstance: a busy or shielded server is unreachable, not 'not Lemmy'", async () => {
    for (const status of [502, 503, 429, 403]) {
      const busy = jest.fn(async () => ({
        ok: false,
        status,
        json: async () => ({}),
      }));
      expect(await probeLemmyInstance("hexbear.net", busy)).toMatchObject({
        ok: false,
        reason: "network",
      });
    }
    const missing = jest.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    }));
    expect(await probeLemmyInstance("example.com", missing)).toMatchObject({
      ok: false,
      reason: "notLemmy",
    });
  });
});

describe("ephemeral (demo mode)", () => {
  it("runs on the default home only, ignoring the Keychain's home, browse list and accounts", async () => {
    // State left behind by a normal build (it outlives a reinstall on iOS).
    mockStore.clear();
    const { saveHomeInstance } = jest.requireActual("../accountStore");
    await saveHomeInstance("hexbear.net");
    await addBrowseInstance("lemmy.ml");
    await upsertAccount({
      ref: {
        id: accountId("lemmy", "feddit.org", "alice"),
        source: "lemmy",
        instance: "feddit.org",
        username: "alice",
        isGuest: false,
      },
      secret: { source: "lemmy", jwt: "jwt" },
    });
    const m = new AccountManager({
      factories: {
        createReddit: () => fakeAdapter("reddit", "www.reddit.com"),
        createLemmy: (i) => fakeAdapter("lemmy", i),
      },
      defaultLemmyInstance: "lemmy.world",
      ephemeral: true,
    });
    await m.init();
    expect(m.defaultLemmy).toBe("lemmy.world");
    expect(lemmyHosts(m)).toEqual(["lemmy.world"]);
    // …and nothing was written over the real home.
    expect(await loadHomeInstance()).toBe("hexbear.net");
  });
});

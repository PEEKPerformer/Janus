import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import {
  SITE_CACHE,
  SITE_INFO_TTL_MS,
  jwtFingerprint,
  readCachedIdentity,
  readSiteInfo,
  siteInfoFromResponse,
  writeCachedIdentity,
  writeSiteInfo,
} from "../siteCache";
import { readEmojiCache, writeEmojiCache } from "../emojiCache";
import { lid } from "../mappers";
import {
  NetworkError,
  NotFoundError,
  RateLimitError,
} from "../../../core/errors";
import type { AccountRef } from "../../../core/adapter";

const HOUR = 60 * 60_000;

function site(opts: { downvotes?: boolean; emoji?: string[]; me?: string }) {
  return {
    version: "0.19.5",
    site_view: {
      site: { name: "Hexbear", icon: "https://hexbear.net/icon.png" },
      local_site: {
        enable_downvotes: opts.downvotes ?? true,
        registration_mode: "RequireApplication",
      },
    },
    custom_emojis: (opts.emoji ?? []).map((shortcode) => ({
      custom_emoji: { shortcode, image_url: `https://e/${shortcode}.png` },
      keywords: [],
    })),
    my_user: opts.me
      ? { local_user_view: { person: { id: 42, name: opts.me } } }
      : undefined,
  };
}

/** An adapter whose fetchJson counts calls per path and serves `routes`. */
function adapterWith(
  routes: Record<string, (init?: any) => any>,
  instance = "hexbear.net",
) {
  const calls: { url: string; headers?: Record<string, string> }[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    calls.push({ url, headers: init?.headers });
    for (const [frag, fn] of Object.entries(routes)) {
      if (url.includes(frag)) return fn(init);
    }
    throw new Error(`unexpected url ${url}`);
  };
  const adapter = new LemmyAdapter({ instance, fetchJson });
  const count = (frag: string) =>
    calls.filter((c) => c.url.includes(frag)).length;
  return { adapter, calls, count };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Lemmy site info cache", () => {
  it("extracts the small facts from a /site response", () => {
    expect(siteInfoFromResponse(site({ downvotes: false }))).toEqual({
      downvotesEnabled: false,
      name: "Hexbear",
      icon: "https://hexbear.net/icon.png",
      version: "0.19.5",
      registrationMode: "RequireApplication",
    });
    expect(siteInfoFromResponse({}).downvotesEnabled).toBe(true);
  });

  it("downvotes + emoji share ONE /site fetch on a cold miss, then persist", async () => {
    const { adapter, count } = adapterWith({
      "/site": () => site({ downvotes: false, emoji: ["marx"] }),
    });
    const [down, emojis] = await Promise.all([
      adapter.getDownvotesEnabled(),
      adapter.getCustomEmojis(),
    ]);
    expect(down).toBe(false);
    expect(emojis.map((e) => e.shortcode)).toEqual(["marx"]);
    expect(count("/site")).toBe(1);
    expect(readSiteInfo("hexbear.net", Date.now())?.value).toMatchObject({
      downvotesEnabled: false,
      version: "0.19.5",
    });
    expect(readEmojiCache("hexbear.net", Date.now())).toHaveLength(1);
  });

  it("a cold start with a fresh cache doesn't fetch /site at all", async () => {
    const now = Date.now();
    writeSiteInfo("hexbear.net", { downvotesEnabled: false }, now - HOUR);
    writeEmojiCache(
      "hexbear.net",
      [{ shortcode: "x", url: "u", keywords: [], markdown: "m" }],
      now - HOUR,
    );
    const { adapter, count } = adapterWith({ "/site": () => site({}) });
    expect(await adapter.getDownvotesEnabled()).toBe(false);
    expect(await adapter.getCustomEmojis()).toHaveLength(1);
    await flush();
    expect(count("/site")).toBe(0);
  });

  it("serves a stale value instantly and refreshes once in the background", async () => {
    const now = Date.now();
    writeSiteInfo(
      "hexbear.net",
      { downvotesEnabled: true },
      now - SITE_INFO_TTL_MS - HOUR,
    );
    const { adapter, count } = adapterWith({
      "/site": () => site({ downvotes: false, emoji: ["a", "b"] }),
    });
    // Stale value served (no waiting on the network)…
    expect(
      await Promise.all([
        adapter.getDownvotesEnabled(),
        adapter.getDownvotesEnabled(),
      ]),
    ).toEqual([true, true]);
    await flush();
    // …one background refresh, which also rewrote the emoji cache.
    expect(count("/site")).toBe(1);
    expect(await adapter.getDownvotesEnabled()).toBe(false);
    expect(readSiteInfo("hexbear.net", Date.now())?.fresh).toBe(true);
    expect(readEmojiCache("hexbear.net", Date.now())).toHaveLength(2);
    // Emoji now come from memory — no second fetch.
    expect(await adapter.getCustomEmojis()).toHaveLength(2);
    expect(count("/site")).toBe(1);
  });

  it("refreshes at most once per TTL even when the refresh fails", async () => {
    writeSiteInfo(
      "hexbear.net",
      { downvotesEnabled: false },
      Date.now() - 2 * SITE_INFO_TTL_MS,
    );
    const { adapter, count } = adapterWith({
      "/site": () => {
        throw new NetworkError("offline");
      },
    });
    expect(await adapter.getDownvotesEnabled()).toBe(false);
    await flush();
    expect(await adapter.getDownvotesEnabled()).toBe(false);
    await flush();
    expect(count("/site")).toBe(1);
  });

  it("fails open on a cold miss and doesn't refetch every call", async () => {
    const { adapter, count } = adapterWith({
      "/site": () => {
        throw new NetworkError("offline");
      },
    });
    expect(await adapter.getDownvotesEnabled()).toBe(true);
    expect(await adapter.getDownvotesEnabled()).toBe(true);
    expect(count("/site")).toBe(1);
    expect(readSiteInfo("hexbear.net", Date.now())).toBeNull();
  });

  it("keys per instance, case-insensitively", () => {
    writeSiteInfo("Hexbear.NET", { downvotesEnabled: false }, Date.now());
    expect(
      readSiteInfo("hexbear.net", Date.now())?.value.downvotesEnabled,
    ).toBe(false);
    expect(readSiteInfo("lemmy.ml", Date.now())).toBeNull();
  });
});

describe("Lemmy identity cache (restore without /site)", () => {
  const account: AccountRef = {
    id: lid("hexbear.net", "user", 42),
    source: "lemmy",
    instance: "hexbear.net",
    username: "alice",
    isGuest: false,
  };

  it("login caches the identity under a JWT fingerprint, never the JWT", async () => {
    const { adapter } = adapterWith({
      "/user/login": () => ({ jwt: "SECRET.JWT.TOKEN" }),
      "/site": () => site({ me: "alice" }),
    });
    await adapter.completeLogin({
      mode: "credentials",
      usernameOrEmail: "alice",
      password: "pw",
    });
    const hit = readCachedIdentity(
      "hexbear.net",
      "SECRET.JWT.TOKEN",
      Date.now(),
    );
    expect(hit?.value.username).toBe("alice");
    expect(readCachedIdentity("hexbear.net", "OTHER", Date.now())).toBeNull();
    const raw = SITE_CACHE.read<unknown>(
      `me:hexbear.net:${jwtFingerprint("SECRET.JWT.TOKEN")}`,
      Date.now(),
      1,
    );
    expect(JSON.stringify(raw)).not.toContain("SECRET");
    // The login's /site also seeded the site facts.
    expect(readSiteInfo("hexbear.net", Date.now())).not.toBeNull();
  });

  it("restore with a fresh identity validates via /user/validate_auth only", async () => {
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now() - HOUR);
    const { adapter, count, calls } = adapterWith({
      "/user/validate_auth": () => ({ success: true }),
      "/site": () => site({ me: "bob" }),
    });
    const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.username).toBe("alice");
    expect(count("/site")).toBe(0);
    expect(calls[0].headers).toEqual({ Authorization: "Bearer JWT" });
  });

  it("restore drops to guest when validate_auth rejects the token", async () => {
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
    const { adapter } = adapterWith({
      "/user/validate_auth": () => {
        throw new NetworkError("Lemmy: not_logged_in", 400);
      },
    });
    const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.isGuest).toBe(true);
    expect(readCachedIdentity("hexbear.net", "JWT", Date.now())).toBeNull();
  });

  it.each(["site_ban", "deleted", "incorrect_login"])(
    "a refusal of the account itself ends the session (%s)",
    async (reason) => {
      writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
      const { adapter } = adapterWith({
        "/user/validate_auth": () => {
          throw new NetworkError(`Lemmy: ${reason}`, 400);
        },
      });
      const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
      expect(got.isGuest).toBe(true);
    },
  );

  it("restore keeps the cached identity when the instance is unreachable", async () => {
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
    const { adapter } = adapterWith({
      "/user/validate_auth": () => {
        throw new NetworkError("Couldn't reach hexbear.net.");
      },
    });
    const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.isGuest).toBe(false);
    expect(got.username).toBe("alice");
  });

  it("restore with NO cached identity rethrows an unreachable instance (never 'guest' — that signed users out offline)", async () => {
    const { adapter } = adapterWith({
      "/site": () => {
        throw new NetworkError("Couldn't reach hexbear.net.");
      },
    });
    await expect(
      adapter.restore({ source: "lemmy", jwt: "JWT" }),
    ).rejects.toBeInstanceOf(NetworkError);
    // The manager then signs in from the stored identity, with no I/O.
    expect(
      adapter.restoreOffline({ source: "lemmy", jwt: "JWT" }, account),
    ).toBe(account);
    expect(adapter.account.username).toBe("alice");
  });

  it("restore falls back to /site on servers without validate_auth", async () => {
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
    const { adapter, count } = adapterWith({
      "/user/validate_auth": () => {
        throw new NotFoundError();
      },
      "/site": () => site({ me: "alice2" }),
    });
    const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.username).toBe("alice2");
    expect(count("/site")).toBe(1);
  });

  it("a stale identity refetches /site (and refreshes the cache)", async () => {
    writeCachedIdentity(
      "hexbear.net",
      "JWT",
      account,
      Date.now() - SITE_INFO_TTL_MS - HOUR,
    );
    const { adapter, count } = adapterWith({
      "/site": () => site({ me: "renamed" }),
    });
    const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.username).toBe("renamed");
    expect(count("/site")).toBe(1);
    expect(count("/validate_auth")).toBe(0);
    expect(readCachedIdentity("hexbear.net", "JWT", Date.now())?.fresh).toBe(
      true,
    );
  });

  it("logout forgets the cached identity", async () => {
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
    const { adapter } = adapterWith({
      "/user/validate_auth": () => ({ success: true }),
    });
    await adapter.restore({ source: "lemmy", jwt: "JWT" });
    await adapter.logout();
    expect(readCachedIdentity("hexbear.net", "JWT", Date.now())).toBeNull();
  });

  it.each([
    ["a proxy's 400", new NetworkError("Lemmy HTTP 400", 400)],
    ["a server that's down", new NetworkError("Lemmy HTTP 502", 502)],
    ["a timeout", new NetworkError("hexbear.net timed out.")],
    ["being throttled", new RateLimitError()],
    ["a 400 about something else", new NetworkError("Lemmy: unknown", 400)],
  ])("restore isn't put off by %s", async (_what, failure) => {
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
    const { adapter } = adapterWith({
      "/user/validate_auth": () => {
        throw failure;
      },
    });
    const got = await adapter.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.username).toBe("alice");
  });

  it("restore takes an answer that isn't a site for no answer", async () => {
    const { adapter } = adapterWith({ "/site": () => ({}) });
    await expect(
      adapter.restore({ source: "lemmy", jwt: "JWT" }),
    ).rejects.toMatchObject({ code: "NETWORK" });
    // …while a site that doesn't know us is a refusal.
    const { adapter: other } = adapterWith({ "/site": () => site({}) });
    const got = await other.restore({ source: "lemmy", jwt: "JWT" });
    expect(got.isGuest).toBe(true);
  });

  it("signing in while the old session is checked: the new one stands", async () => {
    let refuse = () => {};
    const { adapter, calls } = adapterWith({
      "/user/validate_auth": () =>
        new Promise((_, reject) => {
          refuse = () => reject(new NetworkError("Lemmy: not_logged_in", 400));
        }),
      "/user/login": () => ({ jwt: "BOB" }),
      "/site": () => site({ me: "bob" }),
      "/user/unread_count": () => ({}),
    });
    writeCachedIdentity("hexbear.net", "JWT", account, Date.now());
    adapter.restoreOffline({ source: "lemmy", jwt: "JWT" }, account);
    const checking = adapter.restore({ source: "lemmy", jwt: "JWT" });
    await adapter.completeLogin({
      mode: "credentials",
      usernameOrEmail: "bob",
      password: "pw",
    });
    refuse();
    expect((await checking).username).toBe("bob");
    await adapter.getUnreadCounts();
    expect(calls[calls.length - 1].headers).toEqual({
      Authorization: "Bearer BOB",
    });
  });

  it("a login that can't find out who you are changes nothing", async () => {
    const { adapter, calls } = adapterWith({
      "/user/login": () => ({ jwt: "BOB" }),
      "/site": () => {
        throw new NetworkError("hexbear.net timed out.");
      },
      "/user/unread_count": () => ({}),
    });
    adapter.restoreOffline({ source: "lemmy", jwt: "JWT" }, account);
    await expect(
      adapter.completeLogin({
        mode: "credentials",
        usernameOrEmail: "bob",
        password: "pw",
      }),
    ).rejects.toThrow("timed out");
    // Still alice, by name and by token.
    expect(adapter.account.username).toBe("alice");
    await adapter.getUnreadCounts();
    expect(calls[calls.length - 1].headers).toEqual({
      Authorization: "Bearer JWT",
    });
  });
});

import * as SecureStore from "expo-secure-store";
import { AccountManager, validateLemmyInstance } from "../AccountManager";
import {
  addBrowseInstance,
  loadBrowseInstances,
  removeBrowseInstance,
} from "../accountStore";
import {
  __resetSeenPosts,
  clearSeenPosts,
  initSeenPosts,
  isSeen,
  markSeen,
  seenCount,
} from "../seenPosts";
import { hasSeenHint, markHintSeen, resetHints } from "../hints";
import type { SourceAdapter } from "../../core/adapter";

function adapter(
  source: "reddit" | "lemmy",
  instance: string,
  guest = true,
): SourceAdapter {
  return {
    source,
    instance,
    account: {
      id: `${source}:${instance}:user:${guest ? "__guest__" : "me"}`,
      source,
      instance,
      username: guest ? "Guest" : "me",
      isGuest: guest,
    },
    logout: jest.fn(async () => {}),
  } as unknown as SourceAdapter;
}

describe("removeBrowseInstance (S9)", () => {
  it("forgets a stored instance", async () => {
    await addBrowseInstance("a.example");
    await addBrowseInstance("b.example");
    expect(await removeBrowseInstance("A.example")).toEqual(["b.example"]);
    expect(await loadBrowseInstances()).toEqual(["b.example"]);
  });

  it("drops the adapter, refusing the default and signed-in instances", async () => {
    const mgr = AccountManager.fromAdapters({
      reddit: adapter("reddit", "www.reddit.com"),
      lemmy: [
        adapter("lemmy", "lemmy.ml"),
        adapter("lemmy", "beehaw.org"),
        adapter("lemmy", "hexbear.net", false),
      ],
    });
    await expect(mgr.removeBrowseInstance("lemmy.ml")).rejects.toThrow(
      /home instance/,
    );
    await expect(mgr.removeBrowseInstance("hexbear.net")).rejects.toThrow(
      /Log out/,
    );
    await mgr.removeBrowseInstance("Beehaw.org");
    expect(mgr.lemmyAdapters().map((a) => a.instance)).toEqual([
      "lemmy.ml",
      "hexbear.net",
    ]);
  });
});

describe("validateLemmyInstance (S9)", () => {
  const ok = (body: unknown, status = 200) =>
    jest.fn(async () => ({
      ok: status < 400,
      status,
      json: async () => body,
    }));

  it("rejects non-hosts without a request", async () => {
    const f = ok({});
    for (const bad of ["hello world", "localhost", "", "a..b"]) {
      const r = await validateLemmyInstance(bad, f);
      expect(r.ok).toBe(false);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("accepts a Lemmy site and sends the Lemmy User-Agent", async () => {
    const f = ok({ site_view: { site: { name: "Lemmy.World" } } });
    const r = await validateLemmyInstance("lemmy.world", f);
    expect(r).toEqual({
      ok: true,
      instance: "lemmy.world",
      name: "Lemmy.World",
    });
    const [url, init] = f.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string> },
    ];
    expect(url).toBe("https://lemmy.world/api/v3/site");
    expect(init.headers["User-Agent"]).toMatch(/^Janus\//);
    expect(init.headers["User-Agent"]).not.toMatch(/CFNetwork/);
  });

  it("explains HTTP errors, non-Lemmy servers and network failures", async () => {
    expect(await validateLemmyInstance("x.example", ok({}, 404))).toMatchObject(
      {
        ok: false,
        error: expect.stringMatching(/HTTP 404/),
      },
    );
    expect(
      await validateLemmyInstance("x.example", ok({ hi: 1 })),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/doesn't look like a Lemmy server/),
    });
    const boom = jest.fn(async () => {
      throw new Error("offline");
    });
    expect(await validateLemmyInstance("x.example", boom)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Couldn't reach/),
    });
  });
});

describe("clearSeenPosts (S23)", () => {
  beforeEach(() => __resetSeenPosts());

  it("forgets every seen post, in memory and on disk", async () => {
    await initSeenPosts();
    markSeen("a");
    markSeen("b");
    expect(seenCount()).toBe(2);
    await clearSeenPosts();
    expect(isSeen("a")).toBe(false);
    __resetSeenPosts(); // a relaunch reads the disk again
    expect(seenCount()).toBe(0);
    expect(await SecureStore.getItemAsync("janus.seenPosts.v1")).toBeNull();
  });
});

describe("resetHints (S23)", () => {
  it("makes one-time hints eligible again", () => {
    markHintSeen("feed.longPress");
    expect(hasSeenHint("feed.longPress")).toBe(true);
    resetHints();
    expect(hasSeenHint("feed.longPress")).toBe(false);
  });
});

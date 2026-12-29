import { serverFailedAfterSend, sendMayHaveLanded } from "../../../app/outbox";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  ParseError,
  RateLimitError,
} from "../../../core/errors";
import { Vote } from "../../../core/vote";
import { createFakeHnSite, type SiteItem } from "../../demo/hnSite";
import { HnAdapter } from "../hn-adapter";
import { hnId } from "../ids";
import { HnSite, nameInCookie, type FetchSite } from "../site";

const ITEMS = (): SiteItem[] => [
  { id: 100, by: "poster", title: "A story" },
  { id: 101, by: "reader", parent: 100, html: "First." },
  { id: 102, by: "me", parent: 101, html: "Mine." },
  { id: 90, by: "poster", title: "An old one", old: true },
];

/** `me`, signed in to a stand-in for the site. */
function setup(wrap: (f: FetchSite) => FetchSite = (f) => f) {
  const site = createFakeHnSite(ITEMS());
  const client = new HnSite(wrap(site.fetchSite));
  client.signIn(site.cookieFor("me"), "me");
  const mine = () => site.votes.get("me") ?? new Set<number>();
  return { site, client, mine };
}

describe("HnSite: who you are", () => {
  it("goes by the site, not by the cookie alone", async () => {
    const { site, client } = setup();
    site.votes.set("me", new Set([100, 101]));
    await expect(client.whoIs(site.cookieFor("me"))).resolves.toEqual({
      name: "me",
      upvoted: [100],
    });
    await expect(client.whoIs("me&made-up")).rejects.toThrow(
      NotAuthenticatedError,
    );
    await expect(client.whoIs("")).rejects.toThrow(NotAuthenticatedError);
  });

  it("reads the name in a cookie, however it's written", () => {
    expect(nameInCookie("some-one_1&AbC123")).toBe("some-one_1");
    expect(nameInCookie("some-one_1%26AbC123")).toBe("some-one_1");
    for (const bad of ["", "nobody", "&x", "a b&c", "<b>&c"])
      expect(nameInCookie(bad)).toBeUndefined();
  });

  it("an answer that isn't about anyone signs nobody out", async () => {
    const { client } = setup(() => async () => ({
      url: "",
      body: "<html><body>Sorry, back in a moment.</body></html>",
    }));
    await expect(client.whoIs("me&token")).rejects.toThrow(ParseError);
  });
});

describe("HnSite: votes", () => {
  it("makes sure of the first one, then takes the site's word", async () => {
    const { site, client, mine } = setup();
    await client.vote(100, Vote.Up);
    expect(mine()).toEqual(new Set([100]));
    expect(site.log.map((l) => l.replace(/&.*/, ""))).toEqual([
      "GET item?id=100",
      "GET vote?id=100",
      "GET item?id=100",
    ]);
    site.log.length = 0;
    // The thread's page signed this one already.
    await client.vote(101, Vote.Up);
    expect(mine()).toEqual(new Set([100, 101]));
    expect(site.log).toHaveLength(1);
    expect(client.voteOn(101)).toBe(Vote.Up);
  });

  it("takes one back, looking first whether it still can", async () => {
    const { site, client, mine } = setup();
    await client.vote(101, Vote.Up);
    await client.vote(101, Vote.None);
    expect(mine().size).toBe(0);
    expect(client.voteOn(101)).toBe(Vote.None);

    await client.vote(101, Vote.Up);
    site.undo = false;
    await expect(client.vote(101, Vote.None)).rejects.toThrow(/too late/);
    expect(mine()).toEqual(new Set([101]));
  });

  it("one already cast on the website isn't sent again", async () => {
    const { site, client } = setup();
    site.votes.set("me", new Set([101]));
    await client.vote(101, Vote.Up);
    expect(site.log).toEqual(["GET item?id=101"]);
  });

  it("is refused on your own comment, and in the site's words", async () => {
    const { site, client } = setup();
    await expect(client.vote(102, Vote.Up)).rejects.toThrow(ForbiddenError);
    site.refuse = "Can't make that vote.";
    await expect(client.vote(101, Vote.Up)).rejects.toMatchObject({
      message: "Can't make that vote.",
      advice: { detail: "Can't make that vote." },
    });
  });

  it("signs again when the page it was read from has gone stale", async () => {
    const { client, mine } = setup();
    await client.readItem(100);
    // Known from the thread, but no longer good.
    (client as unknown as { votes: Map<number, { auth: string }> }).votes.get(
      101,
    )!.auth = "stale";
    await client.vote(101, Vote.Up);
    expect(mine()).toEqual(new Set([101]));
  });

  it("isn't undone by a page asked for before it", async () => {
    let release: () => void = () => {};
    const { site, client } = setup((f) => async (path, init) => {
      const answer = await f(path, init);
      if (path === "item?id=100") await new Promise<void>((r) => (release = r));
      return answer;
    });
    const slow = client.readItem(100);
    await client.vote(101, Vote.Up);
    release();
    await slow;
    expect(site.votes.get("me")).toEqual(new Set([101]));
    expect(client.voteOn(101)).toBe(Vote.Up);
  });

  it("says so when the session is over", async () => {
    const { client } = setup();
    client.signIn("me&ended", "me");
    await expect(client.vote(100, Vote.Up)).rejects.toThrow(
      NotAuthenticatedError,
    );
  });
});

describe("HnSite: replies", () => {
  it("comes back with the comment the site made", async () => {
    const { site, client } = setup();
    const made = await client.reply(
      100,
      "I'd say *yes*.\n\nSee https://a.example/b",
    );
    expect(made).toMatchObject({ by: "me" });
    expect(made.id).toBeGreaterThan(102);
    expect(made.html).toContain("<i>yes</i>");
    expect(site.items.at(-1)).toMatchObject({ parent: 100, by: "me" });
    expect(site.log).toEqual(["GET item?id=100", "POST comment"]);
  });

  it("confirms when it's asked to", async () => {
    const { site, client } = setup();
    site.confirm = true;
    await client.reply(101, "Yes, mine.");
    expect(site.items.filter((i) => i.html === "Yes, mine.")).toHaveLength(1);
    expect(site.log.filter((l) => l === "POST comment")).toHaveLength(2);
  });

  it("finds one that only its author can see", async () => {
    const { client } = setup((f) => async (path, init) => {
      const answer = await f(path, init);
      // The guest's page after the redirect is without it.
      return init.form ? { ...answer, body: "<html></html>" } : answer;
    });
    await expect(client.reply(100, "Hello?")).resolves.toMatchObject({
      by: "me",
      html: "Hello?",
    });
  });

  it("passes on what the site says no with", async () => {
    const { site, client } = setup();
    site.refuse = "You're posting too fast. Please slow down. Thanks.";
    await expect(client.reply(100, "Hi")).rejects.toThrow(
      "You're posting too fast. Please slow down. Thanks.",
    );
    await expect(client.reply(90, "Hi")).rejects.toThrow(/two weeks/);
    expect(site.items).toHaveLength(ITEMS().length);
  });

  it("never lets one that may be up be sent again", async () => {
    const failing = (e: unknown) =>
      setup((f) => async (path, init) => {
        if (init.form) throw e;
        return f(path, init);
      }).client.reply(100, "Hi");
    const lost = await failing(new NetworkError("Couldn't reach it.")).catch(
      (e: unknown) => e,
    );
    expect(sendMayHaveLanded(lost)).toBe(true);
    // Taken, but nowhere to be seen.
    const { client } = setup((f) => async (path, init) => {
      const answer = await f(path, init);
      return init.form || path.startsWith("threads")
        ? { ...answer, body: "" }
        : answer;
    });
    const unseen = await client.reply(100, "Hi").catch((e: unknown) => e);
    expect(serverFailedAfterSend(unseen)).toBe(true);
  });

  it("before anything was sent, a lost connection is only that", async () => {
    const { client } = setup(() => async () => {
      throw new NetworkError("Couldn't reach Hacker News.");
    });
    const e = await client.reply(100, "Hi").catch((x: unknown) => x);
    expect(sendMayHaveLanded(e)).toBe(false);
  });
});

describe("HnAdapter: signed in", () => {
  const signedInAdapter = () => {
    const site = createFakeHnSite(ITEMS());
    const writes: string[] = [];
    const hn = new HnAdapter({
      fetchJson: async (url) => {
        if (/items\/100$/.test(url))
          return {
            id: 100,
            author: "poster",
            children: [
              {
                id: 101,
                type: "comment",
                author: "reader",
                text: "First.",
                parent_id: 100,
              },
            ],
          };
        if (/item\/100\.json$/.test(url))
          return {
            id: 100,
            type: "story",
            by: "poster",
            title: "A story",
            kids: [101],
          };
        throw new NetworkError("no", 500);
      },
      fetchSite: site.fetchSite,
      onWrite: (op, code) => writes.push(code ? `${op}:${code}` : op),
    });
    return { site, hn, writes };
  };

  it("signs in with the cookie the login page left", async () => {
    const { site, hn } = signedInAdapter();
    expect(await hn.beginLogin()).toMatchObject({
      mode: "webview",
      successCookieName: "user",
    });
    const cookie = site.cookieFor("me");
    const { account, secret } = await hn.completeLogin({
      mode: "webview",
      capturedCookie: cookie,
    });
    expect(account).toMatchObject({
      id: hnId("user", "me"),
      username: "me",
      isGuest: false,
    });
    expect(secret).toEqual({ source: "hn", cookie });
    expect(hn.account).toBe(account);

    await hn.logout();
    expect(hn.account.isGuest).toBe(true);
    // The site is told nothing: that would sign out every browser too.
    expect(site.log.some((l) => l.includes("logout"))).toBe(false);
  });

  it("starts from what's stored, and is asked about later", async () => {
    const { site, hn } = signedInAdapter();
    const cookie = site.cookieFor("me");
    const stored = { ...hn.account, id: hnId("user", "me"), username: "me" };
    const now = hn.restoreOffline({ source: "hn", cookie }, stored);
    expect(now).toMatchObject({ username: "me", isGuest: false });
    expect(site.log).toEqual([]);
    // No news is the same object: nothing on screen has to be read again.
    expect(await hn.restore({ source: "hn", cookie })).toBe(now);
    await expect(
      hn.restore({ source: "hn", cookie: "me&ended" }),
    ).rejects.toThrow(NotAuthenticatedError);
  });

  it("shows your votes in a thread, and on a post you upvoted", async () => {
    const { site, hn } = signedInAdapter();
    site.votes.set("me", new Set([100, 101]));
    await hn.restore({ source: "hn", cookie: site.cookieFor("me") });
    const post = await hn.getPost(hnId("post", 100));
    expect(post.userVote).toBe(Vote.Up);
    const { items } = await hn.getComments(post.id, {});
    expect(items.map((c) => c.userVote)).toEqual([Vote.Up]);
    const read = site.log.length;
    // Following it live doesn't ask the site every time.
    await hn.getComments(post.id, {});
    expect(site.log).toHaveLength(read);
  });

  it("a guest, and a background caller, ask the site for nothing", async () => {
    const { site, hn } = signedInAdapter();
    await hn.getComments(hnId("post", 100), {});
    expect(site.log).toEqual([]);
    hn.restoreOffline(
      { source: "hn", cookie: site.cookieFor("me") },
      { ...hn.account, username: "me" },
    );
    await hn.withPriority("background").getComments(hnId("post", 100), {});
    expect(site.log).toEqual([]);
  });

  it("a slow or busy site doesn't hold up the thread", async () => {
    const { hn } = signedInAdapter();
    const busy = new HnAdapter({
      fetchJson: (hn as unknown as { fetchJson: never }).fetchJson,
      fetchSite: async () => {
        throw new RateLimitError();
      },
    });
    busy.restoreOffline(
      { source: "hn", cookie: "me&token" },
      { ...busy.account, username: "me" },
    );
    const { items } = await busy.getComments(hnId("post", 100), {});
    expect(items).toHaveLength(1);
  });

  it("posts a reply in the site's own marks, and hands back the comment", async () => {
    const { site, hn, writes } = signedInAdapter();
    await hn.restore({ source: "hn", cookie: site.cookieFor("me") });
    const postId = hnId("post", 100);
    const made = await hn.submitComment({
      postId,
      parentId: hnId("comment", 101),
      markdown: "**Really**, see [this](https://a.example/b)",
    });
    expect(made).toMatchObject({
      postId,
      parentId: hnId("comment", 101),
      author: { id: hn.account.id },
      body: { text: "*Really*, see this (https://a.example/b)" },
    });
    const top = await hn.submitComment({
      postId,
      parentId: postId,
      markdown: "Top",
    });
    expect(top.parentId).toBeUndefined();
    await hn.vote(hnId("comment", 101), Vote.Up);
    await hn.vote(made.id, Vote.Up).catch(() => {});
    expect(writes).toEqual(["reply", "reply", "vote", "vote:ForbiddenError"]);
  });
});

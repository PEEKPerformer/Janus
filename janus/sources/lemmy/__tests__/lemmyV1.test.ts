/**
 * An instance that has moved to Lemmy 1.0 (hexbear.net and lemmy.ml are on
 * 0.19). It still answers /api/v3, but not all of it: checked against
 * voyager.lemmy.ml, a 1.0 nightly. Janus doesn't speak /api/v4 yet, so what
 * is missing has to say so, and what is half there must not mislead.
 */
import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import { lid } from "../mappers";
import { lemmyListFixture } from "../__fixtures__/lemmySamples";
import { readEmojiCache, writeEmojiCache } from "../emojiCache";
import { NotFoundError } from "../../../core/errors";
import { writeErrorMessage } from "../../../ui/writeErrors";

const HOST = "lemmy.world";
const community = (id: number) => ({
  community: { id, name: `c${id}`, actor_id: `https://${HOST}/c/c${id}` },
  subscribed: "Subscribed",
});
const site = (version: string) => ({
  version,
  site_view: { site: { name: "x" }, local_site: {} },
  custom_emojis: [],
});

/** A server on `version`; the routes 1.0 dropped answer 404 on it. */
async function on(version: string) {
  const v1 = version.startsWith("1");
  const urls: string[] = [];
  const fetchJson: FetchJson = async (url) => {
    urls.push(url);
    const path = url.split("/api/v3")[1].split("?")[0];
    if (path === "/site") return site(version);
    if (v1 && /^\/(user\/(replies|mention)|private_message)/.test(path))
      throw new NotFoundError();
    if (path === "/post" || path === "/comment") throw new NotFoundError();
    // Neither takes any notice of `page` on 1.0.
    const page = v1 ? 1 : Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1);
    if (path === "/community/list")
      return {
        communities: Array.from({ length: page < 3 ? 50 : 7 }, (_, i) =>
          community(page * 100 + i),
        ),
      };
    if (path === "/user" || path === "/search") return lemmyListFixture;
    throw new Error(`unexpected ${path}`);
  };
  const adapter = new LemmyAdapter({
    instance: HOST,
    fetchJson,
    jwt: "JWT",
    uploadFetch: async () => ({ status: 404, json: async () => ({}) }),
  });
  await adapter.getSiteInfo();
  return { adapter, urls };
}

const me = lid(HOST, "user", 7);
const saying = (e: unknown) => (e as NotFoundError).advice;

describe("on Lemmy 1.0", () => {
  it("the inbox and messages say it's not in Janus yet, and where it is", async () => {
    const { adapter } = await on("1.0.0-beta.3");
    for (const ask of [
      () => adapter.getInbox("replies", {}),
      () => adapter.getConversations({}),
      () => adapter.withPriority("visible").getInbox("mentions", {}),
      () => adapter.getUserContent(me, "saved", {}),
      () => adapter.uploadImage({ uri: "x", name: "x", mimeType: "image/png" }),
    ]) {
      const e = await ask().catch((x: unknown) => x);
      expect(saying(e)).toMatchObject({
        title: "Not in Janus yet",
        link: { url: `https://${HOST}` },
      });
    }
  });

  it("a message that can't be sent there isn't 'deleted'", async () => {
    const { adapter } = await on("1.0.0");
    const e = await adapter
      .sendMessage({ to: me, markdown: "hi" })
      .catch((x: unknown) => x);
    expect(writeErrorMessage(e, { action: "message", source: "lemmy" })).toBe(
      `Not supported on ${HOST} yet.`,
    );
  });

  it("a post that's gone is still just gone", async () => {
    const { adapter } = await on("1.0.0");
    const e = await adapter
      .getPost(lid(HOST, "post", 1))
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(saying(e)).toBeUndefined();
  });

  it("lists that ignore the page number end instead of repeating", async () => {
    const { adapter, urls } = await on("1.0.0");
    const subs = await adapter.getSubscriptions();
    expect(subs).toHaveLength(50);
    expect(urls.filter((u) => u.includes("/community/list"))).toHaveLength(2);
    const posts = await adapter.getUserContent(me, "posts", {});
    expect(posts.items.length).toBeGreaterThan(0);
    expect(posts.nextCursor).toBeUndefined();
    expect((await adapter.search("x", "posts", {})).nextCursor).toBeUndefined();
  });

  it("the emoji it had stay in the picker", async () => {
    const blob = { shortcode: "blob" } as never;
    writeEmojiCache(HOST, [blob], Date.now());
    await on("1.0.0"); // its /site always says there are none
    expect(readEmojiCache(HOST, Date.now())).toEqual([blob]);
  });
});

describe("on 0.19, nothing changes", () => {
  it("lists go on, and a 404 is a 404", async () => {
    const { adapter } = await on("0.19.22-8-g1bb0e7e6c");
    expect(await adapter.getSubscriptions()).toHaveLength(107);
    expect((await adapter.getUserContent(me, "posts", {})).nextCursor).toBe(2);
    expect((await adapter.search("x", "posts", {})).nextCursor).toBe(2);
    expect(
      (await adapter.getUserContent(me, "saved", {})).items.length,
    ).toBeGreaterThan(0);
    const e = await adapter
      .getPost(lid(HOST, "post", 1))
      .catch((x: unknown) => x);
    expect(saying(e)).toBeUndefined();
  });
});

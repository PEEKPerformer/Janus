import { browsingCacheStats, clearBrowsingCache } from "../browsingCache";
import {
  discussableUrl,
  findHnDiscussion,
  knownHnDiscussion,
} from "../hnDiscussion";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { storyOfHit, toPost } from "../../sources/hn/mappers";
import type { SourceAdapter } from "../../core/adapter";
import type { Post } from "../../core/model";

const HOUR = 3_600_000;
let n = 0;
/** A Lemmy post about `url`; every test asks about its own address. */
const about = (url: string | undefined, over: Partial<Post> = {}): Post => ({
  ...mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world"),
  media: [],
  externalLink: url,
  ...over,
});
const fresh = () => `https://example.com/story-${++n}`;

const story = (id: number, url: string, comments: number): Post =>
  toPost(
    storyOfHit({
      objectID: String(id),
      author: "ada",
      created_at_i: 1,
      title: `Story ${id}`,
      url,
      points: 10,
      num_comments: comments,
    })!,
  );
const hnWith = (findByUrl: SourceAdapter["findByUrl"]) =>
  ({
    source: "hn",
    findByUrl: jest.fn(findByUrl),
  }) as unknown as SourceAdapter & {
    findByUrl: jest.Mock;
  };

describe("findHnDiscussion", () => {
  it("picks the most-discussed story about the same address", async () => {
    const url = fresh();
    const hn = hnWith(async () => [
      story(1, `${url}/part-two`, 900), // near, not the same
      story(2, url, 4),
      // Tracking, a slash and "www." don't make it another page.
      story(3, `${url.replace("://", "://www.")}/?utm_source=x#top`, 63),
      story(4, url, 0),
    ]);
    const hit = await findHnDiscussion(hn, about(url));
    expect(hit?.title).toBe("Story 3");
    expect(hit?.commentCount).toBe(63);
  });

  it("asks for the address alone, as others may have posted it", async () => {
    // Every word asked for has to match, down to "https" and "utm_source".
    const page = fresh().replace("https://", "");
    const hn = hnWith(async () => [story(1, `http://${page}/a?id=7`, 5)]);
    const links = {
      [`https://${page}/a?utm_source=reddit&id=7&utm_medium=social`]: "/a?id=7",
      [`https://www.${page}/b/#readme`]: "/b",
      [`http://${page}/c?ref=share`]: "/c",
      // Long, but only for its tracking.
      [`https://${page}/d?utm_content=${"x".repeat(500)}`]: "/d",
    };
    const found: (string | undefined)[] = [];
    for (const link of Object.keys(links))
      found.push((await findHnDiscussion(hn, about(link)))?.title);
    expect(hn.findByUrl.mock.calls).toEqual(
      Object.values(links).map((path) => [page + path]),
    );
    expect(found).toEqual(["Story 1", undefined, undefined, undefined]);
  });

  it("asks once per link: for two posts at once, and on reopening", async () => {
    const url = fresh();
    const hn = hnWith(async () => [story(1, url, 5)]);
    const [a, b] = await Promise.all([
      findHnDiscussion(hn, about(url)),
      findHnDiscussion(hn, about(`${url}?utm_medium=social`)),
    ]);
    expect(a).toEqual(b);
    expect((await findHnDiscussion(hn, about(url)))?.title).toBe("Story 1");
    expect(hn.findByUrl).toHaveBeenCalledTimes(1);
  });

  it("remembers there was none, but not for as long", async () => {
    const url = fresh();
    const hn = hnWith(async () => []);
    const t0 = Date.now();
    const ask = (after: number) =>
      findHnDiscussion(hn, about(url), { now: () => t0 + after });
    expect(await ask(0)).toBeNull();
    expect(await ask(1 * HOUR)).toBeNull();
    expect(hn.findByUrl).toHaveBeenCalledTimes(1);
    await ask(3 * HOUR);
    expect(hn.findByUrl).toHaveBeenCalledTimes(2);
  });

  it("a failed look-up shows nothing and isn't remembered", async () => {
    const url = fresh();
    let down = true;
    const hn = hnWith(async () => {
      if (down) throw new Error("down");
      return [story(1, url, 5)];
    });
    expect(await findHnDiscussion(hn, about(url))).toBeNull();
    down = false;
    expect((await findHnDiscussion(hn, about(url)))?.title).toBe("Story 1");
  });

  it("goes with the cached browsing data: it lists links you opened", async () => {
    clearBrowsingCache();
    const none = browsingCacheStats().bytes;
    const [found, missed] = [about(fresh()), about(fresh())];
    const hn = hnWith(async () => [story(1, found.externalLink!, 5)]);
    await findHnDiscussion(hn, found);
    await findHnDiscussion(hn, missed);
    expect(knownHnDiscussion(found)?.title).toBe("Story 1");
    expect(knownHnDiscussion(missed)).toBeNull();
    expect(browsingCacheStats().bytes).toBeGreaterThan(none);

    clearBrowsingCache();
    // Undefined: it would have to be asked.
    expect(knownHnDiscussion(found)).toBeUndefined();
    expect(knownHnDiscussion(missed)).toBeUndefined();
    expect(browsingCacheStats().bytes).toBe(none);
  });

  it("offline, says what it knows and asks nothing", async () => {
    const url = fresh();
    const hn = hnWith(async () => [story(1, url, 5)]);
    expect(
      await findHnDiscussion(hn, about(url), { offline: true }),
    ).toBeNull();
    expect(hn.findByUrl).not.toHaveBeenCalled();
    await findHnDiscussion(hn, about(url));
    expect(
      (await findHnDiscussion(hn, about(url), { offline: true }))?.title,
    ).toBe("Story 1");
  });
});

it("only a link out has a discussion to look for", () => {
  expect(discussableUrl(about("https://example.com/a"))).toBe(
    "https://example.com/a",
  );
  // A link post whose address is only in its media.
  expect(
    discussableUrl(
      about(undefined, {
        media: [{ kind: "link", url: "https://example.com/b", isNSFW: false }],
      }),
    ),
  ).toBe("https://example.com/b");
  for (const url of [
    undefined,
    "https://i.redd.it/abc.jpg",
    "https://v.redd.it/abc",
    "https://i.imgur.com/abc",
    "https://lemmy.world/pictrs/image/x.webp?format=jpg",
    "https://www.reddit.com/r/pics/comments/abc/",
    "https://lemmy.ml/post/12",
    `https://example.com/${"x".repeat(500)}`,
  ])
    expect(discussableUrl(about(url))).toBeNull();
  expect(discussableUrl(story(1, "https://example.com/a", 3))).toBeNull();
  // What you open there is not for a search engine to hear about.
  expect(
    discussableUrl(about("https://example.com/a", { isNSFW: true })),
  ).toBeNull();
});

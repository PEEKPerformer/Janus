import {
  normalizeContentUrl,
  contentKey,
  collapseCrossposts,
  foldEchoes,
} from "../crosspostCollapse";
import { dedupKey } from "../../core/ids";
import { lid } from "../../sources/lemmy/mappers";
import type { Post, MediaItem } from "../../core/model";

function mkPost(over: {
  id: string;
  community: string;
  source?: "reddit" | "lemmy";
  link?: string;
  media?: MediaItem[];
  comments?: number;
}): Post {
  return {
    id: over.id,
    community: {
      id: over.community,
      name: over.community,
      handle: over.community,
    },
    source: over.source ?? "reddit",
    instance: over.source === "lemmy" ? "lemmy.world" : "www.reddit.com",
    commentCount: over.comments ?? 0,
    externalLink: over.link,
    media: over.media ?? [],
  } as unknown as Post;
}

const img = (url: string): MediaItem => ({
  kind: "image",
  url,
  isNSFW: false,
});

describe("normalizeContentUrl", () => {
  it("strips protocol, www, trailing slash", () => {
    expect(normalizeContentUrl("https://www.Example.com/a/b/")).toBe(
      "example.com/a/b",
    );
  });
  it("drops tracking params but keeps meaningful ones (sorted)", () => {
    expect(
      normalizeContentUrl("https://x.com/p?utm_source=reddit&v=5&id=2"),
    ).toBe("x.com/p?id=2&v=5");
  });
  it("drops the query entirely for media CDNs (signing tokens)", () => {
    expect(normalizeContentUrl("https://i.redd.it/abc.jpg?s=token")).toBe(
      "i.redd.it/abc.jpg",
    );
  });
});

describe("a picture behind an instance's image proxy", () => {
  const inner = "https://hexbear.net/pictrs/image/4e76aab2.png";
  it.each([
    `https://lemmy.ml/api/v3/image_proxy?url=${encodeURIComponent(inner)}`,
    `https://voyager.lemmy.ml/api/v4/image/proxy?url=${encodeURIComponent(inner)}`,
  ])("is the picture itself: %s", (proxied) => {
    expect(normalizeContentUrl(proxied)).toBe(normalizeContentUrl(inner));
  });

  it("a proxy address that names nothing is left as it is", () => {
    const odd = "https://lemmy.ml/api/v3/image_proxy?url=%E0%A4%A";
    expect(normalizeContentUrl(odd)).toContain("lemmy.ml/api/v3/image_proxy");
  });
});

describe("foldEchoes: one post, read through several instances", () => {
  let n = 0;
  /** `home` wrote it; `via` is who we read it from. */
  const copy = (name: string, via: string, home = "lemmy.world") =>
    ({
      ...mkPost({ id: "", community: "", source: "lemmy" }),
      id: lid(via, "post", ++n),
      instance: via,
      title: name,
      dedupKey: dedupKey(`https://${home}/post/${name}`),
      ext: { source: "lemmy", apId: "", local: via === home },
    }) as Post;
  const reddit = mkPost({ id: "r", community: "pics" });
  const both = ["hexbear.net", "lemmy.ml"];
  const show = (posts: Post[]) =>
    posts.map((p) => (p.source === "lemmy" ? `${p.title}@${p.instance}` : "r"));

  it("shows it once, where it first stood", () => {
    const list = [
      copy("a", "hexbear.net"),
      reddit,
      copy("b", "lemmy.ml"),
      copy("a", "lemmy.ml"),
    ];
    expect(show(foldEchoes(list, both, new Map()))).toEqual([
      "a@hexbear.net",
      "r",
      "b@lemmy.ml",
    ]);
  });

  it("keeps the copy you can vote on, then the one from its home", () => {
    const pick = (accounts: string[], ...copies: Post[]) =>
      show(foldEchoes(copies, accounts, new Map()))[0];
    const [guest, mine] = [copy("a", "lemmy.zip"), copy("a", "lemmy.ml")];
    expect(pick(["lemmy.ml"], guest, mine)).toBe("a@lemmy.ml");
    // Even over its home instance, when you're only a guest there.
    expect(pick(["lemmy.ml"], copy("a", "lemmy.world"), mine)).toBe(
      "a@lemmy.ml",
    );
    const [away, home] = [
      copy("b", "hexbear.net", "lemmy.ml"),
      copy("b", "lemmy.ml", "lemmy.ml"),
    ];
    expect(pick(both, away, home)).toBe("b@lemmy.ml");
    expect(pick([], away, home)).toBe("b@lemmy.ml");
    // Neither is its home: the same one whichever came first.
    const [h, m] = [copy("c", "hexbear.net"), copy("c", "lemmy.ml")];
    expect(pick(both, h, m)).toBe("c@hexbear.net");
    expect(pick(both, m, h)).toBe("c@hexbear.net");
  });

  it("two posts of one instance are never one", () => {
    const list = [copy("a", "lemmy.ml"), copy("a", "lemmy.ml")];
    expect(foldEchoes(list, both, new Map())).toBe(list);
  });

  it("a better copy on a later page doesn't swap the row in place", () => {
    const shown = new Map<string, string>();
    const page1 = [copy("a", "lemmy.zip"), copy("b", "lemmy.ml")];
    expect(foldEchoes(page1, ["lemmy.ml"], shown)).toBe(page1);
    const page2 = [...page1, copy("a", "lemmy.ml"), copy("c", "lemmy.ml")];
    expect(show(foldEchoes(page2, ["lemmy.ml"], shown))).toEqual([
      "a@lemmy.zip",
      "b@lemmy.ml",
      "c@lemmy.ml",
    ]);
  });
});

describe("contentKey", () => {
  it("keys link posts and image posts, but not text posts", () => {
    expect(
      contentKey(
        mkPost({ id: "1", community: "news", link: "https://e.com/x" }),
      ),
    ).toBe("e.com/x");
    expect(
      contentKey(
        mkPost({
          id: "2",
          community: "pics",
          media: [img("https://i.redd.it/p.jpg")],
        }),
      ),
    ).toBe("i.redd.it/p.jpg");
    expect(contentKey(mkPost({ id: "3", community: "ask" }))).toBeNull();
  });
});

describe("collapseCrossposts", () => {
  it("folds the same link across communities + networks into companions", () => {
    const posts = [
      mkPost({
        id: "a",
        community: "news",
        link: "https://e.com/story",
        comments: 10,
      }),
      mkPost({
        id: "b",
        community: "worldnews",
        source: "lemmy",
        link: "https://e.com/story",
        comments: 40,
      }),
      mkPost({
        id: "c",
        community: "tech",
        link: "https://e.com/story",
        comments: 5,
      }),
      mkPost({ id: "d", community: "ask" }), // text — untouched
    ];
    const entries = collapseCrossposts(posts);
    expect(entries.map((e) => e.post.id)).toEqual(["a", "d"]);
    const lead = entries[0];
    // companions sorted most-discussed first
    expect(lead.companions.map((c) => c.id)).toEqual(["b", "c"]);
  });

  it("de-dupes exact same-community reposts without listing them as companions", () => {
    const posts = [
      mkPost({ id: "a", community: "news", link: "https://e.com/x" }),
      mkPost({ id: "a2", community: "news", link: "https://e.com/x" }),
    ];
    const entries = collapseCrossposts(posts);
    expect(entries).toHaveLength(1);
    expect(entries[0].companions).toHaveLength(0);
  });

  it("leaves unrelated posts as singletons", () => {
    const posts = [
      mkPost({ id: "a", community: "news", link: "https://e.com/1" }),
      mkPost({ id: "b", community: "news", link: "https://e.com/2" }),
    ];
    expect(collapseCrossposts(posts).map((e) => e.companions.length)).toEqual([
      0, 0,
    ]);
  });
});

it("the same community through another instance isn't another community", () => {
  const link = "https://e.com/x";
  const posted = (via: string, n: number, handle: string) =>
    ({
      ...mkPost({
        id: lid(via, "post", n),
        community: lid(via, "community", n),
        source: "lemmy",
        link,
      }),
      community: { id: lid(via, "community", n), name: "news", handle },
    }) as Post;
  // !news@lemmy.world twice (posted there twice), and !news@beehaw.org.
  const [entry] = collapseCrossposts([
    posted("lemmy.world", 1, "news"),
    posted("lemmy.ml", 2, "news@lemmy.world"),
    posted("lemmy.ml", 3, "news@beehaw.org"),
  ]);
  expect(entry.companions.map((p) => p.community.handle)).toEqual([
    "news@beehaw.org",
  ]);
});

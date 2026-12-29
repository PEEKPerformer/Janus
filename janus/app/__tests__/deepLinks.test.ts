import { absoluteLinkUrl, parseShareUrl } from "../deepLinks";

describe("parseShareUrl — Reddit", () => {
  it("parses a subreddit URL", () => {
    expect(parseShareUrl("https://www.reddit.com/r/privacy")).toEqual({
      kind: "community",
      source: "reddit",
      name: "privacy",
    });
  });

  it("parses a post URL with community", () => {
    expect(
      parseShareUrl("https://reddit.com/r/aww/comments/abc123/a_cute_cat/"),
    ).toEqual({
      kind: "post",
      source: "reddit",
      postId: "abc123",
      community: "aww",
    });
  });

  it("parses a user URL (u/ and user/)", () => {
    expect(parseShareUrl("https://old.reddit.com/u/spez")).toEqual({
      kind: "user",
      source: "reddit",
      name: "spez",
    });
    expect(parseShareUrl("https://www.reddit.com/user/spez")).toMatchObject({
      kind: "user",
      name: "spez",
    });
  });

  it("keeps the comment a permalink points at", () => {
    const target = {
      kind: "post",
      source: "reddit",
      postId: "abc123",
      community: "aww",
      commentId: "k9z",
    };
    for (const url of [
      "https://www.reddit.com/r/aww/comments/abc123/a_cute_cat/k9z/?context=3",
      "https://www.reddit.com/r/aww/comments/abc123/comment/k9z/",
    ])
      expect(parseShareUrl(url)).toEqual(target);
  });

  it("tells a share link and a wiki page from the community's feed", () => {
    expect(
      parseShareUrl("https://www.reddit.com/r/aww/s/Ab12Cd?utm=x"),
    ).toEqual({
      kind: "share",
      source: "reddit",
      url: "https://www.reddit.com/r/aww/s/Ab12Cd",
    });
    expect(parseShareUrl("https://www.reddit.com/r/aww/wiki/faq/cats")).toEqual(
      {
        kind: "wiki",
        source: "reddit",
        community: "aww",
        page: "faq/cats",
      },
    );
    expect(parseShareUrl("https://www.reddit.com/r/aww/wiki")).toEqual({
      kind: "wiki",
      source: "reddit",
      community: "aww",
    });
    expect(
      parseShareUrl(
        "https://www.reddit.com/r/aww/search?q=flair%3Acats&restrict_sr=1",
      ),
    ).toEqual({
      kind: "search",
      source: "reddit",
      community: "aww",
      query: "flair:cats",
    });
    expect(
      parseShareUrl("https://www.reddit.com/r/aww/about/rules"),
    ).toMatchObject({ kind: "community", name: "aww", about: true });
    // A sorted feed is still the community.
    expect(parseShareUrl("https://www.reddit.com/r/aww/top/?t=all")).toEqual({
      kind: "community",
      source: "reddit",
      name: "aww",
    });
  });

  it("finds the post in every address Reddit gives one", () => {
    for (const url of [
      "https://redd.it/abc123",
      "https://www.reddit.com/comments/abc123",
      "https://www.reddit.com/gallery/abc123",
      "https://www.reddit.com/user/spez/comments/abc123/hello/",
    ])
      expect(parseShareUrl(url)).toEqual({
        kind: "post",
        source: "reddit",
        postId: "abc123",
      });
  });

  it("follows the other addresses that only stand for a post", () => {
    for (const [url, share] of [
      ["https://www.reddit.com/u/spez/s/Ab12Cd?utm=x", "u/spez/s/Ab12Cd"],
      ["https://www.reddit.com/user/spez/s/Ab12Cd", "u/spez/s/Ab12Cd"],
      [
        "https://old.reddit.com/r/nba/about/sticky?num=1",
        "r/nba/about/sticky?num=1",
      ],
      ["https://www.reddit.com/r/nba/about/sticky", "r/nba/about/sticky"],
    ])
      expect(parseShareUrl(url)).toEqual({
        kind: "share",
        source: "reddit",
        url: `https://www.reddit.com/${share}`,
      });
  });

  it("only the rules and the sidebar are the About screen", () => {
    const about = (path: string) =>
      parseShareUrl(`https://www.reddit.com/r/nba/${path}`);
    for (const path of ["about", "about/", "about/rules/", "about/sidebar"])
      expect(about(path)).toMatchObject({ name: "nba", about: true });
    expect(about("about/moderators")).toEqual({
      kind: "community",
      source: "reddit",
      name: "nba",
    });
  });

  it("a list of comments, with no post in it, is whose it is", () => {
    for (const url of [
      "https://www.reddit.com/user/spez/comments/",
      "https://www.reddit.com/user/spez/comments/?sort=top",
      "https://www.reddit.com/r/u_spez/comments/",
    ])
      expect(parseShareUrl(url)).toEqual({
        kind: "user",
        source: "reddit",
        name: "spez",
      });
    expect(parseShareUrl("https://www.reddit.com/r/pics/comments/")).toEqual({
      kind: "community",
      source: "reddit",
      name: "pics",
    });
  });

  it("reads a u_ community as the person's profile", () => {
    expect(parseShareUrl("https://www.reddit.com/r/u_spez")).toEqual({
      kind: "user",
      source: "reddit",
      name: "spez",
    });
  });
});

describe("parseShareUrl — Lemmy", () => {
  it("parses a local community URL", () => {
    expect(parseShareUrl("https://lemmy.world/c/technology")).toEqual({
      kind: "community",
      source: "lemmy",
      instance: "lemmy.world",
      name: "technology",
      handle: "technology",
    });
  });

  it("parses a qualified (remote) community URL", () => {
    expect(parseShareUrl("https://lemmy.world/c/asklemmy@lemmy.ml")).toEqual({
      kind: "community",
      source: "lemmy",
      instance: "lemmy.ml",
      name: "asklemmy",
      handle: "asklemmy@lemmy.ml",
    });
  });

  it("parses a post URL", () => {
    expect(parseShareUrl("https://hexbear.net/post/98765")).toEqual({
      kind: "post",
      source: "lemmy",
      instance: "hexbear.net",
      postId: "98765",
    });
  });

  it("parses a comment URL", () => {
    const target = {
      kind: "comment",
      source: "lemmy",
      instance: "hexbear.net",
      commentId: "55",
    };
    expect(parseShareUrl("https://hexbear.net/comment/55")).toEqual(target);
    expect(parseShareUrl("https://hexbear.net/post/1/comment/55")).toEqual(
      target,
    );
    // What lemmy.ml's own site has in the address bar for one.
    expect(parseShareUrl("https://hexbear.net/post/1/55#comments")).toEqual(
      target,
    );
  });

  it("leaves other sites' lookalike addresses to the browser", () => {
    for (const url of [
      "https://www.youtube.com/c/SomeChannel",
      "https://www.patreon.com/c/someone",
      "https://forum.example.com/c/support/12",
      "https://example.com/post/a-blog-entry",
    ])
      expect(parseShareUrl(url)).toBeNull();
  });
});

describe("parseShareUrl — junk", () => {
  it("returns null for non-URLs and unknown paths", () => {
    expect(parseShareUrl("not a url")).toBeNull();
    expect(parseShareUrl("https://reddit.com/")).toBeNull();
    expect(parseShareUrl("https://example.com/about")).toBeNull();
  });
});

describe("absoluteLinkUrl", () => {
  it.each([
    ["/r/pics/wiki/index", "https://www.reddit.com/r/pics/wiki/index"],
    ["r/pics", "https://www.reddit.com/r/pics"],
    ["/u/spez", "https://www.reddit.com/u/spez"],
    ["/message/compose?to=x", "https://www.reddit.com/message/compose?to=x"],
    ["/c/memes@lemmy.ml", "https://lemmy.ml/c/memes"],
    ["/u/ann@Hexbear.net", "https://hexbear.net/u/ann"],
    ["www.example.com/a", "https://www.example.com/a"],
    ["example.com", "https://example.com"],
    ["//example.com/a", "https://example.com/a"],
    [" https://a.b/c ", "https://a.b/c"],
    ["mailto:a@b.c", "mailto:a@b.c"],
  ])("%s", (raw, url) => {
    expect(absoluteLinkUrl(raw)).toBe(url);
  });

  it("leaves what it can't place alone", () => {
    for (const raw of ["/c/memes", "/post/5", "giphy|abc", "javascript:x()"])
      expect(absoluteLinkUrl(raw)).toBe(raw);
  });
});

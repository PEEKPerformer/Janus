import {
  jumpLabel,
  parseJump,
  redditJump,
  type JumpTarget,
} from "../jumpTarget";

const label = (raw: string) => {
  const t = parseJump(raw, "lemmy.world");
  return t ? jumpLabel(t) : null;
};

describe("parseJump", () => {
  it.each([
    ["r/pics", "Go to r/pics"],
    ["/r/pics", "Go to r/pics"],
    ["u/spez", "Go to u/spez"],
    ["/user/some-one_2", "Go to u/some-one_2"],
    ["!linux@lemmy.ml", "Go to linux@lemmy.ml"],
    ["linux@Lemmy.ml", "Go to linux@lemmy.ml"],
    ["c/technology", "Go to technology@lemmy.world"],
    ["@alice@lemmy.ml", "Go to @alice@lemmy.ml"],
    ["u/alice@lemmy.ml", "Go to @alice@lemmy.ml"],
    ["https://www.reddit.com/r/pics/", "Go to r/pics"],
    ["old.reddit.com/r/pics", "Go to r/pics"],
    ["https://reddit.com/user/spez", "Go to u/spez"],
    ["https://www.reddit.com/r/pics/comments/abc/x/", "Open this post"],
    ["https://lemmy.ml/post/12", "Open this post"],
    ["https://www.reddit.com/r/pics/s/AbC", "Open this post"],
    ["https://lemmy.ml/comment/12", "Open this post"],
    ["https://example.com/story", "Open this link"],
    ["news.ycombinator.com/item?id=501", "Open this post"],
    ["https://news.ycombinator.com/user?id=ada", "Open this link"],
  ])("%s", (raw, want) => expect(label(raw)).toBe(want));

  it.each([
    "",
    "linux",
    "r/",
    "r/a",
    "r/two words",
    "best r/pics posts",
    "@alice",
    "me@localhost",
    "and/or",
  ])("%j is a search", (raw) => expect(label(raw)).toBeNull());

  it("keeps the link it was given", () => {
    expect(parseJump("redd.it/abc")).toEqual<JumpTarget>({
      kind: "link",
      url: "https://redd.it/abc",
      post: true,
    });
  });
});

describe("redditJump", () => {
  it("reads a plain word as either kind of name, if it could be one", () => {
    expect(redditJump("linux", "community")).toEqual({
      kind: "community",
      source: "reddit",
      name: "linux",
    });
    expect(redditJump("some-one", "user")).toMatchObject({ kind: "user" });
    expect(redditJump("some-one", "community")).toBeNull();
    expect(redditJump("two words", "community")).toBeNull();
  });
});

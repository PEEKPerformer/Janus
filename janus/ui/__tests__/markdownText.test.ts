import {
  flattenForPreview,
  markdownLinks,
  markdownSpoilers,
  markdownToCopyText,
  markdownToPlainText,
} from "../markdownText";

describe("spoilers are hidden everywhere the text is read out", () => {
  const src = [
    "Watch it. >!Snape dies!<",
    "",
    "::: spoiler The end",
    "He [did it](https://a.com/why)",
    ":::",
    "",
    "> >!also this!<",
  ].join("\n");

  it("spoken", () => {
    expect(markdownToPlainText(src)).toBe(
      "Watch it. spoiler. spoiler: The end. spoiler",
    );
    expect(markdownToPlainText(">!Snape dies!<")).toBe("spoiler");
  });
  it("previewed", () => {
    expect(flattenForPreview(src)).toBe(
      "Watch it. >!Snape dies!< Spoiler: The end >!also this!<",
    );
    expect(flattenForPreview(">!Snape dies!<")).toBe(">!Snape dies!<");
  });
  it("a preview cut short never leaves half a spoiler showing", () => {
    const long = `${"word ".repeat(398)}>!the butler did it!<`;
    expect(flattenForPreview(long)).not.toContain("butler");
  });
  it("the links inside aren't offered as actions", () => {
    expect(markdownLinks(src)).toEqual([]);
  });
  it("nor are they said in the name of a link around them", () => {
    const names = (md: string) => markdownLinks(md).map((l) => l.text);
    expect(names("[>!He dies!<](https://a.com)")).toEqual(["spoiler"]);
    expect(names("**[so >!he *dies*!< then](https://a.com)**")).toEqual([
      "so spoiler then",
    ]);
  });
  it("and all of them can be asked for", () => {
    expect(markdownSpoilers(src)).toEqual([
      "Snape dies",
      "The end. He did it",
      "also this",
    ]);
  });
});

describe("markdownToPlainText", () => {
  it("reads nested formatting, lists and quotes as their words", () => {
    expect(
      markdownToPlainText(
        "**See [the *docs*](https://a.com)**\n\n> quoted\n> > deeper\n\n1. one\n   - sub\n2. two",
      ),
    ).toBe("See the docs. quoted. deeper. one. sub, two");
  });
  it("doesn't double a full stop between paragraphs", () => {
    expect(markdownToPlainText("First point.\n\nSecond point!\n\nThird")).toBe(
      "First point. Second point! Third",
    );
  });
});

describe("markdownLinks", () => {
  it("finds links nested in emphasis, quotes and list items", () => {
    expect(
      markdownLinks(
        "**[a](https://a.com)**\n\n> [b](https://b.com)\n\n- x\n  - r/pics",
      ),
    ).toEqual([
      { kind: "link", text: "a", url: "https://a.com" },
      { kind: "link", text: "b", url: "https://b.com" },
      { kind: "link", text: "r/pics", url: "https://www.reddit.com/r/pics" },
    ]);
  });
  it("a bare picture URL is an image", () => {
    expect(markdownLinks("https://i.redd.it/a.png")).toEqual([
      { kind: "image", text: "", url: "https://i.redd.it/a.png" },
    ]);
  });
});

describe("markdownToCopyText", () => {
  it.each([
    ["First point.\n\nSecond point.", "First point.\n\nSecond point."],
    ["It was >!Bruce!< all along", "It was Bruce all along"],
    ["[docs](https://a.com/x) here", "docs (https://a.com/x) here"],
    ["see https://a.com/x", "see https://a.com/x"],
    ["ask r/pics or !memes@lemmy.ml", "ask r/pics or !memes@lemmy.ml"],
    ["- one\n- **two**", "- one\n- two"],
    ["3. a\n   - b\n4. c", "3. a\n   - b\n4. c"],
    ["> a\n>\n> b\n\nc", "> a\n>\n> b\n\nc"],
    [
      "Run:\n\n```\nbrew update\n  brew install foo\n```",
      "Run:\n\nbrew update\n  brew install foo",
    ],
    ["a  \nb\nc", "a\nb c"],
    ["::: spoiler T\nhidden\n:::", "T\nhidden"],
    ["https://i.redd.it/a.png", "https://i.redd.it/a.png"],
    ["![cat](https://a.com/c.png)", "cat (https://a.com/c.png)"],
    ["![img](abc123)", "[image]"],
    ["| a | b |\n|---|---|\n| 1 | 2 |", "a | b\n1 | 2"],
    ["# Title\n\n---\n\nbody", "Title\n\n---\n\nbody"],
  ])("%j", (src, out) => {
    expect(markdownToCopyText(src)).toBe(out);
  });
});

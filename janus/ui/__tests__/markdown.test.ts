import {
  tokenizeInline,
  parseBlocks,
  markdownToPlainText,
} from "../components/Markdown";

describe("tokenizeInline", () => {
  it("returns a single text token for plain text", () => {
    expect(tokenizeInline("just words")).toEqual([
      { type: "text", content: "just words" },
    ]);
  });
  it("parses bold, italic, and code", () => {
    expect(tokenizeInline("**b**")).toEqual([{ type: "bold", content: "b" }]);
    expect(tokenizeInline("a *i* b")).toEqual([
      { type: "text", content: "a " },
      { type: "italic", content: "i" },
      { type: "text", content: " b" },
    ]);
    expect(tokenizeInline("`x`")).toEqual([{ type: "code", content: "x" }]);
  });
  it("parses Lemmy custom emoji as inline emoji tokens", () => {
    expect(
      tokenizeInline(
        '![phoenix-bashful](https://hexbear.net/pictrs/image/abc.png "emoji phoenix-bashful")',
      ),
    ).toEqual([
      {
        type: "emoji",
        content: "phoenix-bashful",
        url: "https://hexbear.net/pictrs/image/abc.png",
      },
    ]);
  });
  it("parses a non-emoji image (no emoji title) as an image token", () => {
    expect(
      tokenizeInline("![](https://hexbear.net/pictrs/image/x.jpeg)"),
    ).toEqual([
      {
        type: "image",
        content: "",
        url: "https://hexbear.net/pictrs/image/x.jpeg",
      },
    ]);
  });
  it("renders emoji inline amid surrounding text", () => {
    expect(tokenizeInline('hi ![w](https://e/w.png "emoji w") there')).toEqual([
      { type: "text", content: "hi " },
      { type: "emoji", content: "w", url: "https://e/w.png" },
      { type: "text", content: " there" },
    ]);
  });
  it("parses explicit and bare links", () => {
    expect(tokenizeInline("[lbl](https://e.com)")).toEqual([
      { type: "link", content: "lbl", url: "https://e.com" },
    ]);
    expect(tokenizeInline("see https://z.com end")).toEqual([
      { type: "text", content: "see " },
      { type: "link", content: "https://z.com", url: "https://z.com" },
      { type: "text", content: " end" },
    ]);
  });
});

describe("parseBlocks", () => {
  it("splits headings, quotes, lists, code, hr, paragraphs", () => {
    const md = [
      "# Title",
      "",
      "A paragraph line one",
      "line two",
      "",
      "> a quote",
      "",
      "- one",
      "- two",
      "",
      "```",
      "code();",
      "```",
      "",
      "---",
    ].join("\n");
    const blocks = parseBlocks(md);
    expect(blocks[0]).toEqual({ type: "heading", level: 1, text: "Title" });
    expect(blocks[1]).toEqual({
      type: "paragraph",
      text: "A paragraph line one line two",
    });
    expect(blocks[2]).toEqual({
      type: "quote",
      blocks: [{ type: "paragraph", text: "a quote" }],
    });
    expect(blocks[3]).toEqual({
      type: "list",
      items: [
        [{ type: "paragraph", text: "one" }],
        [{ type: "paragraph", text: "two" }],
      ],
      ordered: false,
    });
    expect(blocks[4]).toEqual({ type: "code", text: "code();" });
    expect(blocks[5]).toEqual({ type: "hr" });
  });

  it("detects ordered lists", () => {
    const blocks = parseBlocks("1. first\n2. second");
    expect(blocks[0]).toEqual({
      type: "list",
      items: [
        [{ type: "paragraph", text: "first" }],
        [{ type: "paragraph", text: "second" }],
      ],
      ordered: true,
    });
  });

  it("parses a GFM pipe table with alignment", () => {
    const md = [
      "| Card | AF | Notes |",
      "|:-----|---:|:-----:|",
      "| CSP | $95 | keep |",
      "| Gold | $250 | downgrade |",
    ].join("\n");
    const blocks = parseBlocks(md);
    expect(blocks[0]).toEqual({
      type: "table",
      header: ["Card", "AF", "Notes"],
      align: ["left", "right", "center"],
      rows: [
        ["CSP", "$95", "keep"],
        ["Gold", "$250", "downgrade"],
      ],
    });
  });

  it("does not treat a lone --- as a table", () => {
    expect(parseBlocks("a | b\n---").map((b) => b.type)).not.toContain("table");
  });
});

describe("tokenizeInline — strikethrough, spoiler, superscript", () => {
  it("parses ~~strikethrough~~", () => {
    expect(tokenizeInline("~~gone~~")).toEqual([
      { type: "strike", content: "gone" },
    ]);
  });

  it("parses a Reddit >!spoiler!<", () => {
    expect(tokenizeInline("the answer is >!42!< ok")).toEqual([
      { type: "text", content: "the answer is " },
      { type: "spoiler", content: "42" },
      { type: "text", content: " ok" },
    ]);
  });

  it("parses superscript ^(text) and ^word", () => {
    expect(tokenizeInline("E=mc^2")).toEqual([
      { type: "text", content: "E=mc" },
      { type: "superscript", content: "2" },
    ]);
    expect(tokenizeInline("^(small print)")).toEqual([
      { type: "superscript", content: "small print" },
    ]);
  });
});

describe("markdownToPlainText (VoiceOver labels)", () => {
  it("drops formatting and reads links as their text", () => {
    expect(
      markdownToPlainText("**Bold** and [a link](https://x.y) with `code`"),
    ).toBe("Bold and a link with code");
  });
  it("never reads a spoiler's content", () => {
    expect(markdownToPlainText("the killer is >!the butler!<")).toBe(
      "the killer is spoiler",
    );
  });
  it("names images and separates blocks", () => {
    expect(
      markdownToPlainText(
        "# Title\n\n![a cat](https://x.y/c.png)\n\n- one\n- two",
      ),
    ).toBe("Title. image: a cat. one, two");
  });
  it("is empty for blank input", () => {
    expect(markdownToPlainText("   ")).toBe("");
  });
});

describe("VoiceOver helpers (A7/A8/A36)", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const md =
    require("../components/Markdown") as typeof import("../components/Markdown");
  /* eslint-enable @typescript-eslint/no-require-imports */

  it("markdownLinks finds links and images in reading order, deduped", () => {
    const links = md.markdownLinks(
      "# [Head](https://h.example)\n\nsee [docs](https://d.example) and https://d.example\n\n" +
        "- ![cat](https://i.example/c.png)\n\n| a | b |\n|---|---|\n| [x](https://x.example) | y |\n\n" +
        '![:blob:](https://e.example/blob.png "emoji blob")',
    );
    expect(links).toEqual([
      { kind: "link", text: "Head", url: "https://h.example" },
      { kind: "link", text: "docs", url: "https://d.example" },
      { kind: "image", text: "cat", url: "https://i.example/c.png" },
      { kind: "link", text: "x", url: "https://x.example" },
    ]);
    expect(md.markdownLinks("")).toEqual([]);
  });

  it("linkSpokenName prefers text, falls back to the host", () => {
    expect(
      md.linkSpokenName({ kind: "link", text: "docs", url: "https://a.b" }),
    ).toBe("docs");
    expect(
      md.linkSpokenName({
        kind: "link",
        text: "https://www.rust-lang.org/learn",
        url: "https://www.rust-lang.org/learn",
      }),
    ).toBe("rust-lang.org");
  });

  it("markdownSpoilers lists spoiler texts", () => {
    expect(md.markdownSpoilers("a >!one!< b\n\n- >!two!<")).toEqual([
      "one",
      "two",
    ]);
  });

  it("spoilerBar never contains the hidden text", () => {
    const bar = md.spoilerBar("Bruce Willis was dead all along");
    expect(bar).not.toMatch(/\S/);
    expect(bar.length).toBeGreaterThan(2);
  });

  it("labels table rows with their headers", () => {
    const [table] = md.parseBlocks(
      "| Name | Age |\n|---|---|\n| **Ann** | 30 |\n| Bob | |",
    );
    if (table.type !== "table") throw new Error("not a table");
    expect(md.tableA11yHeader(table)).toBe(
      "Table, 2 columns, 2 rows. Name, Age",
    );
    expect(md.tableA11yRow(table, 0)).toBe("Row 1. Name: Ann, Age: 30");
    expect(md.tableA11yRow(table, 1)).toBe("Row 2. Name: Bob, Age: empty");
  });
});

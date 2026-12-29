import {
  applyFormat,
  insertQuote,
  linkifyPaste,
  quoteBlock,
} from "../markdownEditor";
import { parseBlocks, tokenizeInline } from "../markdownParser";
import { markdownToPlainText } from "../markdownText";

const sel = (start: number, end: number) => ({ start, end });

describe("applyFormat — inline wraps", () => {
  it("bolds the selection and keeps the inner text selected", () => {
    const r = applyFormat("bold", "hello world", sel(6, 11));
    expect(r.text).toBe("hello **world**");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe("world");
  });

  it("inserts a placeholder when nothing is selected", () => {
    const r = applyFormat("italic", "", sel(0, 0));
    expect(r.text).toBe("_italic_");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe("italic");
  });

  it("strikethrough + inline code wrap correctly", () => {
    expect(applyFormat("strikethrough", "x", sel(0, 1)).text).toBe("~~x~~");
    expect(applyFormat("code", "x", sel(0, 1)).text).toBe("`x`");
  });
});

describe("applyFormat — what a button writes, the renderer reads", () => {
  const typeOf = (text: string) => tokenizeInline(text)[0].type;
  it.each([
    ["bold", "bold"],
    ["italic", "italic"],
    ["strikethrough", "strike"],
    ["code", "code"],
    ["spoiler", "spoiler"],
  ] as const)("%s", (action, type) => {
    expect(typeOf(applyFormat(action, "word", sel(0, 4)).text)).toBe(type);
  });

  it("puts the marks against the words, not the spaces around them", () => {
    const r = applyFormat("bold", "so very good", sel(2, 8)); // " very "
    expect(r.text).toBe("so **very** good");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe("very");
    expect(applyFormat("bold", "a  b", sel(1, 3)).text).toBe("a  **bold**b");
  });

  it("italicises part of a word with *, which works there", () => {
    expect(applyFormat("italic", "unbelievable", sel(2, 8)).text).toBe(
      "un*believ*able",
    );
  });

  it("wraps each line of a longer selection, after its list marker", () => {
    const src = "one\n\n- two\n- three";
    const r = applyFormat("spoiler", src, sel(0, src.length));
    expect(r.text).toBe(">!one!<\n\n- >!two!<\n- >!three!<");
    expect(markdownToPlainText(r.text)).toBe("spoiler. spoiler, spoiler");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe(r.text);
  });

  it("starts a block on its own line in the middle of a sentence", () => {
    const r = applyFormat("spoiler", "see this now", sel(4, 8), {
      source: "lemmy",
    });
    expect(r.text).toBe("see \n::: spoiler Spoiler\nthis\n:::\n now");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe("this");
    expect(parseBlocks(r.text).map((b) => b.type)).toEqual([
      "paragraph",
      "spoiler",
      "paragraph",
    ]);
    expect(applyFormat("codeblock", "run x", sel(4, 5)).text).toBe(
      "run \n```\nx\n```",
    );
  });

  it("a URL with parentheses can't end the link early", () => {
    const url = "https://en.wikipedia.org/wiki/Foo_(bar)";
    expect(applyFormat("link", "x", sel(0, 1), { url }).text).toBe(
      "[x](https://en.wikipedia.org/wiki/Foo_%28bar%29)",
    );
  });
});

describe("applyFormat — link", () => {
  it("wraps the selection as a link label and selects the url placeholder", () => {
    const r = applyFormat("link", "see docs", sel(4, 8));
    expect(r.text).toBe("see [docs](url)");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe("url");
  });
});

describe("applyFormat — line prefixes", () => {
  it("quotes every selected line and toggles back off", () => {
    const quoted = applyFormat("quote", "a\nb", sel(0, 3));
    expect(quoted.text).toBe("> a\n> b");
    const unquoted = applyFormat(
      "quote",
      quoted.text,
      sel(0, quoted.text.length),
    );
    expect(unquoted.text).toBe("a\nb");
  });

  it("numbers a list sequentially", () => {
    const r = applyFormat("numbered", "one\ntwo\nthree", sel(0, 13));
    expect(r.text).toBe("1. one\n2. two\n3. three");
  });

  it("bullets and headings", () => {
    expect(applyFormat("bullet", "x", sel(0, 1)).text).toBe("- x");
    expect(applyFormat("heading", "Title", sel(0, 5)).text).toBe("# Title");
  });

  it("only prefixes the lines the selection touches", () => {
    const r = applyFormat("quote", "a\nb\nc", sel(2, 3)); // line "b"
    expect(r.text).toBe("a\n> b\nc");
  });
});

describe("applyFormat — code block + spoiler", () => {
  it("fences a code block around the selection", () => {
    const r = applyFormat("codeblock", "x = 1", sel(0, 5));
    expect(r.text).toBe("```\nx = 1\n```");
  });

  it("uses Reddit spoiler syntax by default", () => {
    expect(applyFormat("spoiler", "boo", sel(0, 3)).text).toBe(">!boo!<");
  });

  it("uses Lemmy spoiler block when source is lemmy", () => {
    const r = applyFormat("spoiler", "boo", sel(0, 3), { source: "lemmy" });
    expect(r.text).toBe("::: spoiler Spoiler\nboo\n:::");
  });
});

describe("quote insert (W7)", () => {
  it("quotes every line, keeping blank lines inside the block", () => {
    expect(quoteBlock("one\n\ntwo\n")).toBe("> one\n>\n> two");
  });

  it("inserts into an empty composer with the caret on a fresh line", () => {
    const r = insertQuote("", sel(0, 0), "hello there");
    expect(r.text).toBe("> hello there\n\n");
    expect(r.selection).toEqual(sel(r.text.length, r.text.length));
  });

  it("puts the quote on its own paragraph mid-text", () => {
    const r = insertQuote("before after", sel(6, 6), "q");
    expect(r.text).toBe("before\n\n> q\n\n after");
    expect(r.text.slice(0, r.selection.start)).toBe("before\n\n> q\n\n");
  });

  it("replaces a selection", () => {
    const r = insertQuote("a XX b", sel(2, 4), "q");
    expect(r.text).toBe("a \n\n> q\n\n b");
  });
});

describe("link with a known URL (W28)", () => {
  it("uses the clipboard URL and selects the label placeholder", () => {
    const r = applyFormat("link", "", sel(0, 0), { url: "https://x.y/z" });
    expect(r.text).toBe("[text](https://x.y/z)");
    expect(r.text.slice(r.selection.start, r.selection.end)).toBe("text");
  });

  it("wraps selected text and puts the caret after the link", () => {
    const r = applyFormat("link", "see docs", sel(4, 8), {
      url: "https://d.io",
    });
    expect(r.text).toBe("see [docs](https://d.io)");
    expect(r.selection).toEqual(sel(r.text.length, r.text.length));
  });
});

describe("linkifyPaste (W28)", () => {
  it("wraps a URL pasted over a selection", () => {
    const prev = "read the docs now";
    const next = "read the https://d.io now";
    const r = linkifyPaste(prev, next, sel(9, 13));
    expect(r?.text).toBe("read the [docs](https://d.io) now");
  });

  it("ignores ordinary typing and pastes without a selection", () => {
    expect(linkifyPaste("abc", "abcd", sel(3, 3))).toBeNull();
    expect(linkifyPaste("a b", "a hello b", sel(2, 2))).toBeNull();
    expect(linkifyPaste("a word b", "a text b", sel(2, 6))).toBeNull();
  });
});

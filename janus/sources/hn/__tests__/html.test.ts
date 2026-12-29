import { hnHtmlToMarkdown } from "../html";
import { parseBlocks, tokenizeInline } from "../../../ui/markdownParser";
import { FIREBASE_FRESH } from "../__fixtures__/hnSamples";

/** What the app's own parser makes of a converted body, as plain text. */
const shown = (html: string) =>
  parseBlocks(hnHtmlToMarkdown(html)).map((b) =>
    b.type === "paragraph"
      ? tokenizeInline(b.text)
          .map((t) => t.content)
          .join("")
      : b.type,
  );

describe("hnHtmlToMarkdown", () => {
  it("keeps paragraphs, italics and links", () => {
    expect(
      hnHtmlToMarkdown(
        "I&#x27;ve <i>tried</i> both.<p>See " +
          '<a href="https:&#x2F;&#x2F;example.com&#x2F;a?b=1&amp;c=2" rel="nofollow">https:&#x2F;&#x2F;example.com&#x2F;a?b=1&amp;c=2</a>',
      ),
    ).toBe("I've *tried* both.\n\nSee https://example.com/a?b=1&c=2");
  });

  it("keeps a long address as short as the site shows it", () => {
    const md = hnHtmlToMarkdown(
      '<a href="https:&#x2F;&#x2F;example.com&#x2F;a_very_(long)&#x2F;path">https:&#x2F;&#x2F;example.com&#x2F;a_very_...</a>',
    );
    expect(tokenizeInline(md)).toEqual([
      {
        type: "link",
        content: "https://example.com/a_very_...",
        url: "https://example.com/a_very_(long)/path",
      },
    ]);
  });

  it("completes the site's own relative links", () => {
    expect(hnHtmlToMarkdown('<a href="item?id=12">this one</a>')).toBe(
      "[this one](<https://news.ycombinator.com/item?id=12>)",
    );
  });

  it("shows what someone typed, not what markdown would make of it", () => {
    const typed = [
      "f(**kwargs) and __init__ and snake_case_name",
      "2^8 is ^ not a superscript",
      "a[0](b) and [1]: https://example.com/ref",
      "#1 on the list",
      "# not a heading",
      "~~not struck~~ and ~100",
      "C:\\new\\_dir and \\* too",
      "&amp; stays an entity",
      "4 * 5 * 6",
    ];
    for (const line of typed) {
      const html = line.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      expect(shown(html)).toEqual([line]);
    }
  });

  it("reads `> `, bullets and backticks the way people there mean them", () => {
    expect(
      hnHtmlToMarkdown("&gt; one<p>&gt;two<p>No, `a_b * c` is fine."),
    ).toBe("> one\n>\n>two\n\nNo, `a_b * c` is fine.");
    expect(parseBlocks(hnHtmlToMarkdown("- a<p>- b_c"))).toEqual([
      expect.objectContaining({ type: "list", ordered: false }),
    ]);
    expect(shown("* a<p>* b")).toEqual(["list"]);
    // A quote in italics is still a quote.
    expect(hnHtmlToMarkdown("<i>&gt; said so</i><p>Did I?")).toBe(
      "> *said so*\n\nDid I?",
    );
  });

  it("doesn't take `>!` for a spoiler", () => {
    expect(parseBlocks(hnHtmlToMarkdown("&gt;!important!&lt; stuff"))).toEqual([
      {
        type: "quote",
        blocks: [expect.objectContaining({ type: "paragraph" })],
      },
    ]);
  });

  it("fences code, without the indent that made it code", () => {
    expect(
      hnHtmlToMarkdown(
        "Try:<p><pre><code>  if (a &lt; b) {\n    go();\n  }\n</code></pre>\nor not.",
      ),
    ).toBe("Try:\n\n```\nif (a < b) {\n  go();\n}\n```\n\nor not.");
  });

  it("a lone ``` doesn't swallow the rest of the comment", () => {
    expect(shown("```<p>code?<p>```<p>after")).toEqual([
      "```",
      "code?",
      "```",
      "after",
    ]);
  });

  it("keeps spaces outside the emphasis, and drops empty paragraphs", () => {
    expect(hnHtmlToMarkdown("a <i>b </i>c<p> <p>d")).toBe("a *b* c\n\nd");
  });

  it("leaves plain text alone", () => {
    expect(hnHtmlToMarkdown(FIREBASE_FRESH.text!)).toBe("Just posted.");
    expect(hnHtmlToMarkdown("")).toBe("");
  });
});

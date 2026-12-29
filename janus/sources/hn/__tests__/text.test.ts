import { hnHtmlToMarkdown } from "../html";
import { gist } from "../page";
import { toHnText } from "../text";

describe("toHnText", () => {
  it.each([
    ["plain words", "plain words"],
    ["one\n\n\ntwo", "one\n\ntwo"],
    ["**bold** and *italic*", "*bold* and *italic*"],
    ["***both*** ~~gone~~", "*both* gone"],
    // What only looks like a mark stays as it was typed.
    ["snake_case_name and __init__.py", "snake_case_name and __init__.py"],
    ["5 \\* 3 is \\_fine\\_", "5 \\* 3 is _fine_"],
    [
      "[the docs](https://a.example/x_y_z)",
      "the docs (https://a.example/x_y_z)",
    ],
    [
      "[https://a.example/lon…](<https://a.example/long_(x)>)",
      "https://a.example/long_(x)",
    ],
    ["![](https://a.example/p.png)", "https://a.example/p.png"],
    ["see https://a.example/a*b*c_d_ ok", "see https://a.example/a*b*c_d_ ok"],
    ["run `a * b * c` now", "run `a \\* b \\* c` now"],
    ["## Title\ntext", "Title\ntext"],
    ["- one\n- two\n* three", "- one\n\n- two\n\n- three"],
    ["1. one\n2. two", "1. one\n\n2. two"],
    ["> quoted\n> on\nmine", "> quoted on\n\nmine"],
    ["> a\n>\n> b\n\nmine", "> a\n\n> b\n\nmine"],
    [
      "```js\nlet a = 1;\n\n  b();\n```\nafter",
      "  let a = 1;\n\n    b();\n\nafter",
    ],
    ["a\n\n    code\n      more\n\nb", "a\n\n  code\n    more\n\nb"],
    // Typed the site's own way, it's left that way.
    ["a\n\n  code\n    more\n\nb", "a\n\n  code\n    more\n\nb"],
    ["", ""],
  ])("%j", (markdown, text) => {
    expect(toHnText(markdown)).toBe(text);
    // A quote is put in these words before it's edited, and sent through again.
    expect(toHnText(text)).toBe(text);
  });

  it("undoes the escapes a comment is drawn with", () => {
    const html =
      'I&#x27;d use *args, 2^8 and [this]<p>See <i>also</i> <a href="https:&#x2F;&#x2F;a.example&#x2F;b_c" rel="nofollow">https:&#x2F;&#x2F;a.example&#x2F;b_c</a>';
    expect(toHnText(hnHtmlToMarkdown(html))).toBe(
      "I'd use \\*args, 2^8 and [this]\n\nSee *also* https://a.example/b_c",
    );
  });
});

describe("gist", () => {
  it("knows a reply again in what the site made of it", () => {
    const long = `https://a.example/${"path/".repeat(20)}`;
    const sent = `I'd say *yes*.\n\nSee ${long} & "that"`;
    const shown = `I&#x27;d say <i>yes</i>.<p>See <a href="${long.replace(/\//g, "&#x2F;")}" rel="nofollow">https:&#x2F;&#x2F;a.example&#x2F;path&#x2F;path...</a> &amp; &quot;that&quot;`;
    expect(gist(shown, true)).toBe(gist(sent));
    expect(gist(shown, true)).not.toBe(gist("I'd say no."));
  });
});

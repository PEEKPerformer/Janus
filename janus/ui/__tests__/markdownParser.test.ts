import {
  parseBlocks,
  tokenizeInline,
  type Block,
  type InlineToken,
} from "../markdownParser";

/**
 * Tokens as one readable line: `b(…)` bold, `i(…)` italic, `s(…)` strike,
 * `^(…)` superscript, `??(…)` spoiler, `` `…` `` code, `[text→url]` link,
 * `{alt→url}` image, `:name→url:` emoji.
 */
function show(tokens: InlineToken[]): string {
  return tokens
    .map((t) => {
      const inner = "children" in t && t.children ? show(t.children) : null;
      switch (t.type) {
        case "bold":
          return `b(${inner ?? t.content})`;
        case "italic":
          return `i(${inner ?? t.content})`;
        case "strike":
          return `s(${inner ?? t.content})`;
        case "superscript":
          return `^(${inner ?? t.content})`;
        case "spoiler":
          return `??(${inner ?? t.content})`;
        case "code":
          return `\`${t.content}\``;
        case "link":
          return `[${inner ?? t.content}→${t.url}]`;
        case "image":
          return `{${t.content}→${t.url}}`;
        case "emoji":
          return `:${t.content}→${t.url}:`;
        default:
          return t.content;
      }
    })
    .join("");
}
const inline = (src: string) => show(tokenizeInline(src));

/** Blocks as indented lines, for comparing structure at a glance. */
function outline(blocks: Block[], pad = ""): string[] {
  return blocks.flatMap((b): string[] => {
    switch (b.type) {
      case "paragraph":
        return [`${pad}p ${b.text.replace(/\n/g, "⏎")}`];
      case "heading":
        return [`${pad}h${b.level} ${b.text}`];
      case "code":
        return [`${pad}code ${b.text.replace(/\n/g, "⏎")}`];
      case "hr":
        return [`${pad}hr`];
      case "quote":
        return [`${pad}quote`, ...outline(b.blocks, `${pad}  `)];
      case "spoiler":
        return [`${pad}spoiler ${b.title}`, ...outline(b.blocks, `${pad}  `)];
      case "table":
        return [`${pad}table ${b.header.join("/")} ×${b.rows.length}`];
      case "list":
        return [
          `${pad}${b.ordered ? `ol ${b.start ?? 1}` : "ul"}`,
          ...b.items.flatMap((it) => [`${pad} -`, ...outline(it, `${pad}  `)]),
        ];
    }
  });
}
const blocks = (...lines: string[]) =>
  outline(parseBlocks(lines.join("\n"))).join("\n");
const lines = (...ls: string[]) => ls.join("\n");

describe("inline: emphasis nests", () => {
  it.each([
    ["**bold** *it* _it_ __bold__", "b(bold) i(it) i(it) b(bold)"],
    ["***both***", "i(b(both))"],
    ["**a *b* c**", "b(a i(b) c)"],
    ["*a **b** c*", "i(a b(b) c)"],
    ["~~old **price**~~", "s(old b(price))"],
    ["**[Link](https://a.com)**", "b([Link→https://a.com])"],
    ["[**bold** link](https://a.com)", "[b(bold) link→https://a.com]"],
    ["[`fn()`](https://a.com)", "[`fn()`→https://a.com]"],
    ["`**not bold**`", "`**not bold**`"],
    ["``a `tick` b``", "`a `tick` b`"],
    ["(*yes*), “_yes_”", "(i(yes)), “i(yes)”"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });

  // CommonMark leaves the stars showing in these. Reddit doesn't, and people
  // write them all the time.
  it.each([
    ["**Edit:**thanks all", "b(Edit:)thanks all"],
    ["**Q:**What is **it**? **A:**This", "b(Q:)What is b(it)? b(A:)This"],
    ["**Rule 1.**No spam, **ever**", "b(Rule 1.)No spam, b(ever)"],
    ['**"Quoted"**text', 'b("Quoted")text'],
    ["*Note:*x", "i(Note:)x"],
    ["***Now.***Go", "i(b(Now.))Go"],
    ["~~$20.~~now $15", "s($20.)now $15"],
    ["word**(a)** b", "wordb((a)) b"],
    ["~~see **this:**ok~~", "s(see b(this:)ok)"],
    ["**see [a](https://a.com).**Then", "b(see [a→https://a.com].)Then"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });

  it.each([
    "snake_case_name and __dunder",
    "2 * 3 * 4",
    "a ** b and c ** d",
    "4*(1+2)*3",
    "2*(3+4) and 5*(6)",
    "from $5*, free shipping*",
    "*.js and *.ts",
    "_Edit:_thanks",
    "a ~ b ~~ c",
    "*unclosed and **more",
    "[not a link] (really)",
    "x > y !< z",
    "`unclosed",
    "¯\\\\_(ツ)",
    ":^) ^_^",
  ])("leaves %s as typed", (src) => {
    expect(inline(src)).toBe(src.replace("\\\\", "\\"));
  });
});

describe("inline: escapes and entities", () => {
  it.each([
    ["a\\_b \\#1 \\*x\\*", "a_b #1 *x*"],
    ["\\>!not hidden!<", ">!not hidden!<"],
    ["C:\\dir", "C:\\dir"],
    ["a &amp; b &lt;c&gt; &#39;d&#39;", "a & b <c> 'd'"],
    ["one&#x200B;two&nbsp;three", "onetwo\u00a0three"],
    // An entity is text: it never becomes markup.
    ["&#42;x&#42;", "*x*"],
    ["`&amp;`", "`&amp;`"],
    ["AT&T &nope;", "AT&T &nope;"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });
});

describe("inline: links", () => {
  const wiki = "https://en.wikipedia.org/wiki/Foo_(bar)";
  it.each([
    [`[w](${wiki}) end`, `[w→${wiki}] end`],
    [`see ${wiki}.`, `see [${wiki}→${wiki}].`],
    [`(${wiki})`, `([${wiki}→${wiki}])`],
    ['[x](https://a.com "A title")', "[x→https://a.com]"],
    ["[x](<https://a.com/b c>)", "[x→https://a.com/b%20c]"],
    ["[x](https://a.com/b c)", "[x→https://a.com/b%20c]"],
    ["<https://a.com/x>", "[https://a.com/x→https://a.com/x]"],
    ["**https://a.com**", "b([https://a.com→https://a.com])"],
    ["https://a.com/b\\_c", "[https://a.com/b_c→https://a.com/b_c]"],
    ["www.a.com/x, ok", "[www.a.com/x→https://www.a.com/x], ok"],
    ["[a [b] c](https://a.com)", "[a [b] c→https://a.com]"],
    // A URL as the text of a link is not a second link.
    ["[https://a.com](https://b.com)", "[https://a.com→https://b.com]"],
    ["[rules](/r/pics/wiki)", "[rules→https://www.reddit.com/r/pics/wiki]"],
    ["[x](a.com/b)", "[x→https://a.com/b]"],
    ["[](https://a.com)", "[https://a.com→https://a.com]"],
    // Stylesheet hooks: nothing to open, nothing to show.
    ["hi [](#face) there", "hi  there"],
    ["[top](#top)", "top"],
    ["note[^1]", "note^(1)"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });
});

describe("inline: mentions", () => {
  const r = "https://www.reddit.com";
  it.each([
    ["see r/pics, ok", `see [r/pics→${r}/r/pics], ok`],
    ["/r/pics/wiki/faq", `[/r/pics/wiki/faq→${r}/r/pics/wiki/faq]`],
    ["thanks u/some-one!", `thanks [u/some-one→${r}/u/some-one]!`],
    ["ask /user/ann_b.", `ask [/user/ann_b→${r}/user/ann_b].`],
    ["!memes@lemmy.ml.", "[!memes@lemmy.ml→https://lemmy.ml/c/memes]."],
    ["@ann@hexbear.net", "[@ann@hexbear.net→https://hexbear.net/u/ann]"],
    ["/c/memes@lemmy.ml", "[/c/memes@lemmy.ml→https://lemmy.ml/c/memes]"],
    ["**r/pics**", `b([r/pics→${r}/r/pics])`],
    // Inside a link's text, the link wins.
    ["[r/pics](https://a.com)", "[r/pics→https://a.com]"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });

  it.each([
    "and/or/u/name",
    "w/r/t this",
    "mail me@example.com",
    "over/under",
    "c/memes",
    "`r/pics`",
    "clone user/repo",
    "the user/password pair",
    "User/Admin roles",
    "a new user/trying to post",
  ])("%s is not one", (src) => {
    expect(tokenizeInline(src).some((t) => t.type === "link")).toBe(false);
  });
});

describe("inline: superscript", () => {
  it.each([
    ["E=mc^2 ok", "E=mc^(2) ok"],
    ["^(a (b) c) d", "^(a (b) c) d"],
    ["^^tiny ^text", "^(tiny) ^(text)"],
    ["(x^2)", "(x^(2))"],
    ["x^2^ + y", "x^(2) + y"],
    ["*see ^this*", "i(see ^(this))"],
    [
      "^(I am a bot. [FAQ](https://a.com/x))",
      "^(I am a bot. [FAQ→https://a.com/x])",
    ],
    ["^[FAQ](https://a.com) ^| x", "^([FAQ→https://a.com]) ^| x"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });
});

describe("inline: spoilers", () => {
  it.each([
    [">!Snape!< did", "??(Snape) did"],
    ["a >! padded !< b", "a ??(padded) b"],
    ["it was >!**him** `x`!<", "it was ??(b(him) `x`)"],
    // The older subreddit-stylesheet kind.
    ['[Show](/s "he dies")', "Show ??(he dies)"],
    ["[he dies](#spoiler)", "??(he dies)"],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });

  it("keeps the hidden text flat in content", () => {
    const [tok] = tokenizeInline(">!it was **him**!<");
    expect(tok.content).toBe("it was him");
  });
});

describe("inline: pictures, GIFs and emotes", () => {
  it.each([
    ["![gif](https://i.giphy.com/a.webp)", "{gif→https://i.giphy.com/a.webp}"],
    ["![gif](giphy|abc|downsized)", "{gif→https://i.giphy.com/abc.webp}"],
    [
      "![gif](https://giphy.com/gifs/abc)",
      "{gif→https://i.giphy.com/abc.webp}",
    ],
    [
      "nice ![emote](https://a.com/x/sob.gif?s=1)",
      "nice :sob→https://a.com/x/sob.gif?s=1:",
    ],
    ["![img](emote|free_emotes_pack|sob)", ":sob:"],
    ["![img](emote|t5_2th52|4271)", ":emote:"],
    ['![img](https://a.com/x "my cat")', "{my cat→https://a.com/x}"],
    ["![img](https://a.com/x)", "{→https://a.com/x}"],
    ["![img](abc123)", "{→abc123}"],
    ["![Uploading image 1…]()", "{Uploading image 1…→}"],
    ["![a [b]](https://a.com/x)", "{a [b]→https://a.com/x}"],
    [
      "[![cat](https://a.com/s.png)](https://a.com/l.png)",
      "[{cat→https://a.com/s.png}→https://a.com/l.png]",
    ],
  ])("%s", (src, out) => {
    expect(inline(src)).toBe(out);
  });
});

describe("blocks: spoilers never show", () => {
  it("a line starting with >! is a spoiler, not a quote", () => {
    const [b] = parseBlocks(">!Snape kills Dumbledore!<");
    expect(b).toEqual({
      type: "paragraph",
      text: ">!Snape kills Dumbledore!<",
    });
    expect(blocks("> quoted", ">!hidden!< text")).toBe(
      lines("quote", "  p quoted", "p >!hidden!< text"),
    );
    expect(blocks("> >!hidden!<")).toBe(lines("quote", "  p >!hidden!<"));
  });

  it("a Lemmy ::: block keeps its title and hides the rest", () => {
    expect(
      blocks("before", "::: spoiler The end", "- secret", "", "more", ":::"),
    ).toBe(
      lines(
        "p before",
        "spoiler The end",
        "  ul",
        "   -",
        "    p secret",
        "  p more",
      ),
    );
  });

  it("nested and unclosed ::: blocks stay hidden", () => {
    expect(
      blocks(
        "::::  spoiler Outer",
        "::: spoiler Inner",
        "a",
        ":::",
        "b",
        "::::",
        "after",
      ),
    ).toBe(
      lines("spoiler Outer", "  spoiler Inner", "    p a", "  p b", "p after"),
    );
    expect(blocks("::: spoiler T", "a", "", "b")).toBe(
      lines("spoiler T", "  p a", "  p b"),
    );
  });

  it("a >! passage over several lines or paragraphs is hidden whole", () => {
    expect(blocks(">! one", ">! two")).toBe(lines("spoiler ", "  p one two"));
    expect(blocks(">!one", "", "two!< then this")).toBe(
      lines("spoiler ", "  p one", "  p two", "p then this"),
    );
    // Never closed: its own paragraph, and no more than that.
    expect(blocks(">!one", "", "two and >!three!<")).toBe(
      lines("spoiler ", "  p one", "p two and >!three!<"),
    );
  });

  it("a soft-wrapped inline spoiler stays inline", () => {
    expect(blocks(">!one", "two!< three")).toBe("p >!one two!< three");
  });

  it("quoting a Lemmy community mention is a quote", () => {
    expect(blocks(">!memes@lemmy.ml")).toBe(
      lines("quote", "  p !memes@lemmy.ml"),
    );
  });
});

describe("blocks: paragraphs", () => {
  it("joins wrapped lines, and keeps hard breaks", () => {
    expect(blocks("a", "b  ", "c\\", "d")).toBe("p a b⏎c⏎d");
  });

  it("drops the invisible lines Reddit's editor pads with", () => {
    expect(blocks("a", "", "&#x200B;", "", "b")).toBe(lines("p a", "p b"));
  });

  it("resolves [text][id] references and hides their definitions", () => {
    expect(
      blocks(
        "see [the docs][1] or [Docs]",
        "",
        "[1]: https://a.com/x",
        '[docs]: https://b.com "B"',
      ),
    ).toBe("p see [the docs](<https://a.com/x>) or [Docs](<https://b.com>)");
    // Not a definition.
    expect(blocks("[Edit]: typo")).toBe("p [Edit]: typo");
  });

  it("reads underlined titles, but a rule under a long line as a rule", () => {
    expect(blocks("Title", "===", "Sub", "---")).toBe(
      lines("h1 Title", "h2 Sub"),
    );
    expect(blocks("one", "two", "---")).toBe(lines("p one two", "hr"));
  });
});

describe("blocks: headings", () => {
  it("need no space on Reddit, but a hashtag isn't one", () => {
    expect(
      blocks("## Two ##", "###1. Be kind", "#Subreddit Rules", "# One"),
    ).toBe(lines("h2 Two", "h3 1. Be kind", "h1 Subreddit Rules", "h1 One"));
    for (const src of [
      "#photography",
      "#Art #Photography today",
      "#1 reason",
      "#BlackLivesMatter is",
    ])
      expect(blocks(src)).toBe(`p ${src}`);
  });
});

describe("blocks: pictures", () => {
  const png = "https://preview.redd.it/x.png?width=640&s=a_b";
  it("a line that is only a picture's URL becomes the picture", () => {
    expect(blocks("look", png, "nice")).toBe(`p look ![](<${png}>) nice`);
    expect(tokenizeInline(`![](<${png}>)`)).toEqual([
      { type: "image", content: "", url: png },
    ]);
    expect(blocks("> https://i.imgur.com/a.gif")).toBe(
      lines("quote", "  p ![](<https://i.imgur.com/a.gif>)"),
    );
  });

  it("Reddit's captioned upload keeps its caption", () => {
    expect(blocks(`[My cat](${png})`)).toBe(`p ![My cat](<${png}>)`);
  });

  it("the same URL inside a sentence, or a page, stays a link", () => {
    expect(blocks(`look ${png} nice`)).toBe(`p look ${png} nice`);
    expect(blocks("https://a.com/story")).toBe("p https://a.com/story");
    expect(blocks("[shot](https://i.imgur.com/a.png)")).toBe(
      "p [shot](https://i.imgur.com/a.png)",
    );
  });
});

describe("blocks: lists", () => {
  it("nests by indentation", () => {
    expect(blocks("- a", "  - b", "    - c", "- d")).toBe(
      lines(
        "ul",
        " -",
        "  p a",
        "  ul",
        "   -",
        "    p b",
        "    ul",
        "     -",
        "      p c",
        " -",
        "  p d",
      ),
    );
    expect(blocks("1. a", "   * b", "2. c")).toBe(
      lines("ol 1", " -", "  p a", "  ul", "   -", "    p b", " -", "  p c"),
    );
  });

  it("is one list across blank lines, so it counts 1, 2, 3", () => {
    expect(blocks("1. a", "", "2. b", "", "", "3. c")).toBe(
      lines("ol 1", " -", "  p a", " -", "  p b", " -", "  p c"),
    );
  });

  it("keeps the number it starts from", () => {
    expect(parseBlocks("3. a\n4. b")[0]).toMatchObject({ start: 3 });
    expect(blocks("1. a", "", "aside", "", "2. b")).toBe(
      lines("ol 1", " -", "  p a", "p aside", "ol 2", " -", "  p b"),
    );
  });

  it("an item owns its indented lines and paragraphs", () => {
    expect(blocks("- a", "  more", "", "  second", "", "out")).toBe(
      lines("ul", " -", "  p a more", "  p second", "p out"),
    );
    expect(blocks("1. run", "   ```", "   npm i", "   ```")).toBe(
      lines("ol 1", " -", "  p run", "  code npm i"),
    );
  });

  it("isn't fooled by a rule, a lone dash or a year", () => {
    expect(blocks("* * *")).toBe("hr");
    expect(blocks("-", "a")).toBe("p - a");
    expect(blocks("it was", "1984. Then")).toBe("p it was 1984. Then");
  });
});

describe("blocks: quotes", () => {
  it("keep paragraphs, lists and quotes inside them", () => {
    expect(blocks("> a", ">", "> - b", ">", "> > c")).toBe(
      lines("quote", "  p a", "  ul", "   -", "    p b", "  quote", "    p c"),
    );
  });

  it("nested past any sense don't recurse forever", () => {
    const deep = `${">".repeat(500)} hi`;
    expect(blocks(deep)).toMatch(/p hi$/);
  });
});

describe("blocks: code", () => {
  it("fences of either kind, any length, keep their content", () => {
    expect(blocks("```js", "a", "", "  b", "```", "c")).toBe(
      lines("code a⏎⏎  b", "p c"),
    );
    expect(blocks("~~~", "a", "~~~")).toBe("code a");
    expect(blocks("````", "```", "````")).toBe("code ```");
    expect(blocks("```", "never closed")).toBe("code never closed");
    expect(blocks("```inline``` code")).toBe("p ```inline``` code");
  });

  it("four spaces in, where a paragraph could start", () => {
    expect(blocks("a", "", "    x = 1", "", "      y", "", "b")).toBe(
      lines("p a", "code x = 1⏎⏎  y", "p b"),
    );
    // An indented line of prose is still prose.
    expect(blocks("a", "    b")).toBe("p a b");
    expect(blocks("- a", "", "      b")).toBe(
      lines("ul", " -", "  p a", "  p b"),
    );
  });
});

describe("blocks: tables", () => {
  it("an escaped pipe belongs to its cell", () => {
    expect(parseBlocks("a\\|b | c\n---|---\n1 | 2")[0]).toMatchObject({
      header: ["a|b", "c"],
      rows: [["1", "2"]],
    });
  });
});

describe("parsing stays quick on hostile input", () => {
  it.each([
    ["stars", "*a ".repeat(4000)],
    ["closers", "a* ".repeat(4000)],
    ["glued stars", "a*(b ".repeat(4000) + "a.*b ".repeat(4000)],
    ["brackets", "[".repeat(8000)],
    ["backticks", "` `` ".repeat(3000)],
    ["carets", "^(".repeat(4000)],
    ["spoilers", ">!a\n\n".repeat(2000)],
    ["quotes", "> ".repeat(4000)],
  ])("%s", (_name, src) => {
    const t0 = Date.now();
    for (const b of parseBlocks(src))
      if (b.type === "paragraph") tokenizeInline(b.text);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

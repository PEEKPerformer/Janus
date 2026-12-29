import { spokenExcerpt, spokenHome, spokenSource } from "../spokenExcerpt";

describe("spokenExcerpt", () => {
  it("strips markdown punctuation and collapses whitespace", () => {
    expect(spokenExcerpt("**Hi** there\n\n> quoted `code`")).toBe(
      "Hi there quoted code",
    );
    expect(spokenExcerpt("see [the docs](https://x.y/z) or https://a.b")).toBe(
      "see the docs or link",
    );
    expect(spokenExcerpt(undefined)).toBe("");
  });
  it("never speaks what a spoiler hides", () => {
    expect(spokenExcerpt("so >!Snape dies!< then")).toBe("so spoiler then");
    expect(spokenExcerpt("::: spoiler The end\nhe dies\n:::\nok")).toBe(
      "Spoiler: The end ok",
    );
  });
  it("leaves words with underscores whole", () => {
    expect(spokenExcerpt("set _my_var_name_ now")).toBe("set my_var_name now");
  });
  it("truncates on a word boundary", () => {
    const out = spokenExcerpt("alpha beta gamma delta epsilon", 20);
    expect(out).toBe("alpha beta gamma…");
  });
  it("names the source", () => {
    expect(spokenSource("reddit", "www.reddit.com")).toBe("Reddit");
    expect(spokenSource("lemmy", "lemmy.world")).toBe("lemmy.world");
    expect(spokenSource("lemmy")).toBe("Lemmy");
    expect(spokenHome("r/pics", "reddit")).toBe("r/pics, Reddit");
    // Not "Hacker News, Hacker News".
    expect(spokenHome("Hacker News", "hn")).toBe("Hacker News");
  });
});

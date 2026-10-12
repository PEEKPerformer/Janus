import { spokenExcerpt, spokenSource } from "../spokenExcerpt";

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
  it("truncates on a word boundary", () => {
    const out = spokenExcerpt("alpha beta gamma delta epsilon", 20);
    expect(out).toBe("alpha beta gamma…");
  });
  it("names the source", () => {
    expect(spokenSource("reddit", "www.reddit.com")).toBe("Reddit");
    expect(spokenSource("lemmy", "lemmy.world")).toBe("lemmy.world");
    expect(spokenSource("lemmy")).toBe("Lemmy");
  });
});

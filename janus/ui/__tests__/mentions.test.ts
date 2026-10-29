/**
 * W30 mention autocomplete — token detection at the caret, per-source
 * insertion + caret placement, and the adapter search.
 */
import {
  communitySuggestion,
  detectMentionToken,
  insertMention,
  searchMentions,
  userSuggestion,
} from "../mentions";
import { makeMockAdapter } from "./testUtils";
import type { Community, User } from "../../core/model";

const at = (text: string, caret = text.length) => ({
  start: caret,
  end: caret,
});

function lemmy(text: string, caret = text.length) {
  return detectMentionToken(text, at(text, caret), "lemmy");
}
function reddit(text: string, caret = text.length) {
  return detectMentionToken(text, at(text, caret), "reddit");
}

describe("detectMentionToken", () => {
  it("finds a Lemmy @user at the start of the text", () => {
    expect(lemmy("@bob")).toMatchObject({
      kind: "user",
      prefix: "@",
      query: "bob",
      start: 0,
      end: 4,
    });
  });

  it("finds a token at the start of a later line", () => {
    const text = "first line\n!lin";
    expect(lemmy(text)).toMatchObject({
      kind: "community",
      query: "lin",
      start: 11,
    });
  });

  it("finds tokens after whitespace and opening punctuation", () => {
    expect(lemmy("hi @bo")?.start).toBe(3);
    expect(lemmy("(@bo")?.start).toBe(1);
    expect(lemmy("see [!tech")?.query).toBe("tech");
    expect(lemmy("ok,@bo")?.query).toBe("bo");
    expect(lemmy('"@bo')?.query).toBe("bo");
  });

  it("splits a Lemmy instance off the name", () => {
    expect(lemmy("@bob@lemmy.m")).toMatchObject({
      query: "bob",
      host: "lemmy.m",
    });
    expect(lemmy("!linux@")).toMatchObject({ query: "linux", host: "" });
  });

  it("accepts /u/ and /c/ on Lemmy", () => {
    expect(lemmy("/u/bob")).toMatchObject({ kind: "user", prefix: "/u/" });
    expect(lemmy("/c/tech")).toMatchObject({
      kind: "community",
      prefix: "/c/",
    });
  });

  it("accepts u/, /u/, r/, /r/ and @ on Reddit", () => {
    expect(reddit("u/spez")).toMatchObject({ kind: "user", query: "spez" });
    expect(reddit("hey /u/sp")).toMatchObject({ kind: "user", start: 4 });
    expect(reddit("r/pics")).toMatchObject({ kind: "community" });
    expect(reddit("/r/AskRe")).toMatchObject({
      kind: "community",
      query: "AskRe",
    });
    expect(reddit("@some-one")).toMatchObject({
      kind: "user",
      query: "some-one",
    });
    // Lemmy syntax means nothing on Reddit.
    expect(reddit("!pics")).toBeNull();
  });

  it("ignores emails and mid-word prefixes", () => {
    expect(lemmy("me@bob")).toBeNull();
    expect(lemmy("hello!world")).toBeNull();
    expect(reddit("faqu/bob")).toBeNull();
  });

  it("ignores URLs and markdown link targets", () => {
    expect(lemmy("https://mastodon.social/@bob")).toBeNull();
    expect(reddit("https://www.reddit.com/r/pics")).toBeNull();
    expect(reddit("www.reddit.com/u/bob")).toBeNull();
    expect(lemmy("[me](@bob")).toBeNull();
  });

  it("ignores inline code and fenced code blocks", () => {
    expect(lemmy("run `npm @bo")).toBeNull();
    expect(lemmy("`x` and @bo")?.query).toBe("bo");
    expect(lemmy("```\n@bob")).toBeNull();
    expect(lemmy("```\ncode\n```\n@bob")?.query).toBe("bob");
  });

  it("needs a collapsed selection", () => {
    expect(
      detectMentionToken("@bob", { start: 1, end: 4 }, "lemmy"),
    ).toBeNull();
  });

  it("extends the token over the rest of the word after the caret", () => {
    // caret after "@bo" in "@bob@lemmy.ml rest"
    const tok = lemmy("@bob@lemmy.ml rest", 3);
    expect(tok).toMatchObject({ query: "bo", start: 0, end: 13 });
    expect(reddit("u/spez now", 4)).toMatchObject({ query: "sp", end: 6 });
  });

  it("returns null without a source", () => {
    expect(detectMentionToken("@bob", at("@bob"), undefined)).toBeNull();
  });
});

const lemmyUser = (over: Partial<User> = {}): User =>
  ({
    id: "lemmy:lemmy.world:user:9",
    source: "lemmy",
    instance: "lemmy.world",
    username: "bob",
    handle: "bob@lemmy.ml",
    createdAt: 0,
    isBot: false,
    isAdmin: false,
    ext: { source: "lemmy", apId: "https://lemmy.ml/u/bob", local: false },
    ...over,
  }) as unknown as User;

const lemmyCommunity = (over: Partial<Community> = {}): Community =>
  ({
    id: "lemmy:lemmy.world:community:3",
    source: "lemmy",
    instance: "lemmy.world",
    name: "linux",
    handle: "linux@lemmy.ml",
    title: "Linux",
    subscriberCount: 12345,
    ext: { source: "lemmy", apId: "https://lemmy.ml/c/linux", local: false },
    ...over,
  }) as unknown as Community;

describe("suggestions + insertion syntax", () => {
  it("Lemmy users insert as a link with the full handle", () => {
    const s = userSuggestion(lemmyUser(), "lemmy", "lemmy.world");
    expect(s.label).toBe("bob@lemmy.ml");
    expect(s.insert).toBe("[@bob@lemmy.ml](https://lemmy.ml/u/bob)");
  });

  it("local Lemmy actors are qualified with the adapter's instance", () => {
    const s = userSuggestion(
      lemmyUser({
        handle: "amy",
        username: "amy",
        ext: { source: "lemmy" } as any,
      }),
      "lemmy",
      "lemmy.world",
    );
    expect(s.insert).toBe("[@amy@lemmy.world](https://lemmy.world/u/amy)");
  });

  it("Lemmy communities insert as !name@instance with a member count", () => {
    const s = communitySuggestion(lemmyCommunity(), "lemmy", "lemmy.world");
    expect(s.insert).toBe("!linux@lemmy.ml");
    expect(s.detail).toBe("12k members");
    expect(s.accessibilityLabel).toContain("12k members");
  });

  it("Reddit inserts u/name and r/name, with karma", () => {
    const u = userSuggestion(
      {
        ...lemmyUser(),
        source: "reddit",
        username: "spez",
        handle: "u/spez",
        postScore: 1000,
        commentScore: 500,
      } as User,
      "reddit",
      "www.reddit.com",
    );
    expect(u.insert).toBe("u/spez");
    expect(u.detail).toBe("1.5k karma");
    const c = communitySuggestion(
      { ...lemmyCommunity(), name: "pics", handle: "r/pics" } as Community,
      "reddit",
      "www.reddit.com",
    );
    expect(c.insert).toBe("r/pics");
  });

  it("Reddit karma counts what the route gave (the app API: one total)", () => {
    const u = userSuggestion(
      {
        ...lemmyUser(),
        source: "reddit",
        username: "spez",
        handle: "u/spez",
        postScore: 1000,
        commentScore: undefined,
      } as User,
      "reddit",
      "www.reddit.com",
    );
    expect(u.detail).toBe("1k karma");
  });

  it("replaces the whole token and puts the caret after a trailing space", () => {
    const text = "hi @bo";
    const tok = lemmy(text)!;
    const r = insertMention(
      text,
      tok,
      "[@bob@lemmy.ml](https://lemmy.ml/u/bob)",
    );
    expect(r.text).toBe("hi [@bob@lemmy.ml](https://lemmy.ml/u/bob) ");
    expect(r.selection.start).toBe(r.text.length);
  });

  it("reuses an existing space and lands after it", () => {
    const text = "ask r/pi about it";
    const tok = reddit(text, 8)!;
    const r = insertMention(text, tok, "r/pics");
    expect(r.text).toBe("ask r/pics about it");
    expect(r.selection).toEqual({ start: 11, end: 11 });
  });

  it("a mid-word pick replaces the rest of the handle too", () => {
    const text = "@bo@lemmy.ml!";
    const tok = lemmy(text, 3)!;
    const r = insertMention(text, tok, "!x@y");
    expect(r.text).toBe("!x@y !");
  });
});

describe("searchMentions", () => {
  it("searches communities on the owning adapter and filters by typed host", async () => {
    const searchCommunities = jest.fn(async () => ({
      items: [
        lemmyCommunity(),
        lemmyCommunity({
          id: "c2",
          handle: "linux@programming.dev",
          ext: { source: "lemmy", apId: "https://programming.dev/c/linux" },
        } as any),
      ],
    }));
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    const tok = lemmy("!linux@lemmy")!;
    const out = await searchMentions(adapter, tok);
    expect(searchCommunities).toHaveBeenCalledWith(
      "linux",
      expect.objectContaining({ limit: 8 }),
    );
    expect(out.map((s) => s.insert)).toEqual(["!linux@lemmy.ml"]);
  });

  it("searches users and drops non-user results and duplicates", async () => {
    const search = jest.fn(async () => ({
      items: [lemmyUser(), lemmyUser(), { title: "a post" }],
    }));
    const adapter = makeMockAdapter("lemmy", { search } as any);
    const ctrl = new AbortController();
    const out = await searchMentions(adapter, lemmy("@bo")!, ctrl.signal);
    expect(search).toHaveBeenCalledWith(
      "bo",
      "users",
      expect.objectContaining({ signal: ctrl.signal }),
    );
    expect(out).toHaveLength(1);
  });
});

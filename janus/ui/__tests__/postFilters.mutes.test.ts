import {
  containsWord,
  describeMute,
  federatedAddress,
  isFiltered,
} from "../postFilters";
import type { Post } from "../../core/model";
import type { JanusId } from "../../core/ids";
import type { PostFilters } from "../../app/settingsStore";

function post(over: {
  title?: string;
  community?: { id: string; handle: string };
  author?: { id: string; handle: string };
}): Post {
  return {
    id: "p",
    title: over.title ?? "hello",
    body: {},
    community: over.community ?? {
      id: "lemmy:lemmy.world:community:1",
      handle: "foo",
    },
    author: over.author ?? { id: "lemmy:lemmy.world:user:1", handle: "bob" },
    isNSFW: false,
  } as unknown as Post;
}

const base: PostFilters = {
  keywords: [],
  mutedCommunities: [],
  mutedUsers: [],
};

describe("whole-word keywords (S18)", () => {
  it("matches only at word edges, including multi-word and accented text", () => {
    expect(containsWord("a party tonight", "art")).toBe(false);
    expect(containsWord("modern art, again", "art")).toBe(true);
    expect(containsWord("art", "art")).toBe(true);
    expect(containsWord("café art", "café")).toBe(true);
    expect(containsWord("cafés", "café")).toBe(false);
    expect(containsWord("elon musk said", "elon musk")).toBe(true);
  });

  it("treats smart punctuation (’ “ ” — … 、) as a word boundary", () => {
    expect(containsWord("the art—really", "art")).toBe(true);
    expect(containsWord("“art” show", "art")).toBe(true);
    expect(containsWord("art… nice", "art")).toBe(true);
    expect(containsWord("art’s great", "art")).toBe(true);
    expect(containsWord("‘art’", "art")).toBe(true);
    expect(containsWord("猫、art。", "art")).toBe(true);
    // Letters in any script (and astral ones) still join a word.
    expect(containsWord("ärt art", "ärt")).toBe(true);
    expect(containsWord("partα", "part")).toBe(false);
    expect(containsWord("日本art", "art")).toBe(false);
    expect(containsWord("𝒜art", "art")).toBe(false);
    expect(containsWord("art😀", "art")).toBe(true);
  });

  it("is opt-in: substring matching stays the default", () => {
    const p = post({ title: "Let's party" });
    expect(
      isFiltered(p, {
        filters: { ...base, keywords: ["art"] },
        hideNsfw: false,
      }),
    ).toBe(true);
    expect(
      isFiltered(p, {
        filters: { ...base, keywords: ["art"], wholeWords: true },
        hideNsfw: false,
      }),
    ).toBe(false);
  });
});

describe("federated mutes (S29)", () => {
  it("normalizes local and remote handles to one address", () => {
    expect(
      federatedAddress("lemmy:lemmy.ml:community:9", "asklemmy", "community"),
    ).toBe("lemmy:community:asklemmy@lemmy.ml");
    expect(
      federatedAddress(
        "lemmy:lemmy.world:community:4521",
        "asklemmy@lemmy.ml",
        "community",
      ),
    ).toBe("lemmy:community:asklemmy@lemmy.ml");
    expect(
      federatedAddress(
        "reddit:www.reddit.com:community:x",
        "r/Privacy",
        "community",
      ),
    ).toBe("reddit:community:privacy");
    expect(federatedAddress("garbage", "x", "community")).toBeNull();
    expect(
      federatedAddress("lemmy:a:community:1", undefined, "community"),
    ).toBeNull();
  });

  it("hides a community muted on one instance when read through another", () => {
    const filters: PostFilters = {
      ...base,
      mutedCommunities: ["lemmy:lemmy.world:community:4521" as JanusId],
      mutedLabels: { "lemmy:lemmy.world:community:4521": "asklemmy@lemmy.ml" },
    };
    // Same community, fetched via lemmy.ml where it's local (bare handle).
    const viaHome = post({
      community: { id: "lemmy:lemmy.ml:community:9", handle: "asklemmy" },
    });
    expect(isFiltered(viaHome, { filters, hideNsfw: false })).toBe(true);
    const other = post({
      community: { id: "lemmy:lemmy.ml:community:10", handle: "linux" },
    });
    expect(isFiltered(other, { filters, hideNsfw: false })).toBe(false);
  });

  it("hides a muted user across instances", () => {
    const filters: PostFilters = {
      ...base,
      mutedUsers: ["lemmy:lemmy.world:user:77" as JanusId],
      mutedLabels: { "lemmy:lemmy.world:user:77": "troll@hexbear.net" },
    };
    const p = post({
      author: { id: "lemmy:hexbear.net:user:5", handle: "troll" },
    });
    expect(isFiltered(p, { filters, hideNsfw: false })).toBe(true);
  });
});

describe("describeMute (S2)", () => {
  it("names mutes from labels, Reddit ids, or a readable fallback", () => {
    expect(
      describeMute(
        "lemmy:lemmy.world:community:4521",
        "asklemmy@lemmy.ml",
        "community",
      ).title,
    ).toBe("asklemmy@lemmy.ml");
    expect(
      describeMute("lemmy:lemmy.world:community:4521", "asklemmy", "community")
        .title,
    ).toBe("asklemmy@lemmy.world");
    expect(
      describeMute(
        "reddit:www.reddit.com:community:privacy",
        undefined,
        "community",
      ),
    ).toMatchObject({ title: "r/privacy", source: "reddit" });
    expect(
      describeMute("reddit:www.reddit.com:user:spez", undefined, "user").title,
    ).toBe("u/spez");
    expect(
      describeMute("lemmy:lemmy.world:user:99", undefined, "user"),
    ).toMatchObject({ title: "User on lemmy.world", source: "lemmy" });
  });
});

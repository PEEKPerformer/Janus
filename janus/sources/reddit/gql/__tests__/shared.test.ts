import { Vote } from "../../../../core/vote";
import {
  asFullname,
  gqlCount,
  gqlDistinguished,
  gqlIcon,
  gqlVote,
  isGqlPost,
  parseGqlTimeMs,
  postIdFromPermalink,
  subFromPermalink,
} from "../mappers/shared";

describe("parseGqlTimeMs", () => {
  it("reads gql-fed's microsecond timestamps as epoch ms", () => {
    expect(parseGqlTimeMs("2026-10-28T05:46:24.861000+0000")).toBe(
      1793166384861,
    );
    expect(parseGqlTimeMs("2005-06-06T04:00:00.000000+0000")).toBe(
      Date.UTC(2005, 5, 6, 4),
    );
    expect(parseGqlTimeMs("2026-10-28T05:46:24.861000-0500")).toBe(
      1793166384861 + 5 * 3600_000,
    );
  });

  it("is undefined for nothing or garbage", () => {
    expect(parseGqlTimeMs(undefined)).toBeUndefined();
    expect(parseGqlTimeMs(null)).toBeUndefined();
    expect(parseGqlTimeMs("")).toBeUndefined();
    expect(parseGqlTimeMs("yesterday")).toBeUndefined();
  });
});

describe("enums", () => {
  it("maps vote states", () => {
    expect(gqlVote("UP")).toBe(Vote.Up);
    expect(gqlVote("DOWN")).toBe(Vote.Down);
    expect(gqlVote("NONE")).toBe(Vote.None);
    expect(gqlVote(null)).toBe(Vote.None);
  });

  it("maps distinguished, admins included", () => {
    expect(gqlDistinguished("MODERATOR")).toBe("moderator");
    expect(gqlDistinguished("ADMIN")).toBe("admin");
    expect(gqlDistinguished("SPECIAL")).toBeNull();
    expect(gqlDistinguished(undefined)).toBeNull();
  });
});

describe("gqlIcon", () => {
  it("takes the icon, else the legacy one, without the signing query", () => {
    expect(
      gqlIcon({
        icon: "https://styles.redditmedia.com/t5_3k30p/styles/profileIcon.png?width=64&s=abc",
        legacyIcon: { url: "https://b.thumbs.redditmedia.com/old.png" },
      }),
    ).toBe("https://styles.redditmedia.com/t5_3k30p/styles/profileIcon.png");
    expect(
      gqlIcon({
        icon: null,
        legacyIcon: { url: "https://b.thumbs.redditmedia.com/old.png?s=1" },
      }),
    ).toBe("https://b.thumbs.redditmedia.com/old.png");
    expect(gqlIcon({ icon: null, legacyIcon: null })).toBeUndefined();
    expect(gqlIcon(undefined)).toBeUndefined();
  });
});

describe("permalinks", () => {
  it.each([
    ["/r/AskReddit/comments/1xh2sk9/slug/19rr19znbxl5v/", "AskReddit"],
    ["/user/spez/comments/1vgbkge/slug/p1wosm9/", "u_spez"],
    ["/u/spez/comments/1vgbkge/slug/", "u_spez"],
    ["https://www.reddit.com/r/pics/comments/abc/x/", "pics"],
    ["/comments/abc/_/def/", undefined],
    [undefined, undefined],
  ])("%s is in %s", (permalink, sub) => {
    expect(subFromPermalink(permalink)).toBe(sub);
  });

  it("reads the post's fullname", () => {
    expect(postIdFromPermalink("/r/pics/comments/1xhkoze/a_title/")).toBe(
      "t3_1xhkoze",
    );
    expect(postIdFromPermalink("/user/spez/comments/1vgbkge/x/p1wosm9/")).toBe(
      "t3_1vgbkge",
    );
    expect(postIdFromPermalink("/r/pics/")).toBeUndefined();
    expect(postIdFromPermalink(undefined)).toBeUndefined();
  });
});

describe("small helpers", () => {
  it("adds a fullname prefix only when missing", () => {
    expect(asFullname("t3_", "abc")).toBe("t3_abc");
    expect(asFullname("t3_", "t3_abc")).toBe("t3_abc");
    expect(asFullname("t5_", "2qh0u")).toBe("t5_2qh0u");
  });

  it("knows which nodes are posts", () => {
    for (const t of ["SubredditPost", "ProfilePost", "DeletedSubredditPost"])
      expect(isGqlPost({ __typename: t })).toBe(true);
    for (const n of [
      { __typename: "UnavailablePost" },
      { __typename: "AdPost" },
      null,
      undefined,
      "SubredditPost",
    ])
      expect(isGqlPost(n)).toBe(false);
  });

  it("rounds counts and zeroes junk", () => {
    expect(gqlCount(33573398.0)).toBe(33573398);
    expect(gqlCount(12.6)).toBe(13);
    expect(gqlCount("41")).toBe(41);
    expect(gqlCount(null)).toBe(0);
    expect(gqlCount("n/a")).toBe(0);
  });
});

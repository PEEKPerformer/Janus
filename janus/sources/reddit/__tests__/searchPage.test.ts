import { readFileSync } from "fs";
import { join } from "path";

import { parseSearchPartial, searchPartialUrl } from "../searchPage";

// A slice of a real /svc/shreddit/search/?q=killshot+2&type=posts page
// (Oct 2026): three results and the lazy next-page partial.
const html = readFileSync(
  join(__dirname, "../__fixtures__/searchPartial.html"),
  "utf8",
);

describe("parseSearchPartial (Reddit's own search page)", () => {
  it("reads each result into a partial post", () => {
    const { items } = parseSearchPartial(html);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: "reddit:www.reddit.com:post:t3_8el5zu",
      source: "reddit",
      title: "Best Killshot 2 “alternatives” yet...",
      author: { username: "Stylewhizzle" },
      community: { handle: "r/frugalmalefashion" },
      score: 2339,
      commentCount: 157,
      createdAt: Date.parse("2018-04-24T15:14:45.287Z"),
      isNSFW: false,
      permalinkRoute: {
        params: {
          permalink:
            "/r/frugalmalefashion/comments/8el5zu/best_killshot_2_alternatives_yet/",
        },
      },
      ext: { source: "reddit", partial: true },
    });
    expect(items[0].community.icon).toMatch(/^https:\/\/styles\.redditmedia/);
    expect(items[0].media[0]).toMatchObject({ kind: "image" });
    expect(items[0].media[0].url).toMatch(
      /^https:\/\/external-preview\.redd\.it/,
    );
    expect(new Set(items.map((p) => p.id)).size).toBe(3);
  });

  it("finds the next page's cursor", () => {
    expect(parseSearchPartial(html).cursor).toMatch(/^eyJ/);
  });

  it("an unrecognised page is empty, not a crash", () => {
    expect(parseSearchPartial("<html>nothing here</html>")).toEqual({
      items: [],
      cursor: undefined,
    });
  });

  it("builds the global and in-community URLs", () => {
    expect(
      searchPartialUrl({ q: "killshot 2", sort: "top", timeWindow: "week" }),
    ).toBe(
      "https://www.reddit.com/svc/shreddit/search/?q=killshot+2&type=posts&sort=top&t=week",
    );
    expect(
      searchPartialUrl({ q: "x", subreddit: "Sneakers", cursor: "c1" }),
    ).toBe(
      "https://www.reddit.com/svc/shreddit/r/Sneakers/search/?q=x&type=posts&cursor=c1",
    );
  });
});

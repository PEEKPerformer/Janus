import { ForbiddenError } from "../../../core/errors";
import { rid } from "../mappers/shared";
import { oldListingUrl, parseOldListing } from "../oldRedditPage";
import {
  __resetRoutesForTests,
  isRouteCooling,
  setReadPreference,
} from "../routes";
import { gqlAdapter, postsByIdsFor } from "../testing/gqlHarness";

// Rows as old Reddit writes them: attributes on one tag, ads among them.
const thing = (id: string, over = "") =>
  `<div class=" thing id-t3_${id} odd  link " id="thing_t3_${id}" onclick="click_thing(this)" data-fullname="t3_${id}" data-type="link" data-promoted="${over ? "true" : "false"}"><p class="title"><a class="title">x</a></p></div>`;
const listing = (more = true) =>
  `<html><div id="siteTable">${thing("aaa")}<div class="clearleft"></div>${thing("ad1", "ad")}${thing("bbb")}` +
  `<div class="nav-buttons">${more ? '<span class="nextprev">view more:&#32;<span class="next-button"><a href="https://old.reddit.com/r/all/?count=25&amp;after=t3_bbb">next ›</a></span></span>' : ""}</div></div></html>`;

describe("parseOldListing", () => {
  it("reads the post ids in order, without ads, and whether there's more", () => {
    expect(parseOldListing(listing())).toEqual({
      ids: ["t3_aaa", "t3_bbb"],
      more: true,
    });
    expect(parseOldListing(listing(false)).more).toBe(false);
    expect(parseOldListing("<html>log in</html>")).toEqual({
      ids: [],
      more: false,
    });
  });

  it("addresses a listing by the JSON's path", () => {
    expect(oldListingUrl("/r/all/hot")).toBe(
      "https://old.reddit.com/r/all/hot/",
    );
    expect(
      oldListingUrl("/r/all/top", { timeWindow: "day", after: "t3_bbb" }),
    ).toBe("https://old.reddit.com/r/all/top/?t=day&count=25&after=t3_bbb");
  });
});

describe("r/all through the app API route", () => {
  beforeEach(() => {
    __resetRoutesForTests();
    setReadPreference("gql");
  });
  const all = rid("community", "all");

  it("takes the ids from old Reddit and the posts from the app API", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostsByIds: postsByIdsFor },
      page: () => listing(),
    });
    const page = await r.adapter.getFeed(
      { communityId: all, sort: "rising" },
      {},
    );
    expect(r.calls.filter((c) => c.url.includes("old.reddit"))).toHaveLength(1);
    expect(r.gqlCalls()[0].vars.ids).toEqual(["t3_aaa", "t3_bbb"]);
    expect(page.items.map((p) => p.dedupKey)).toEqual(["t3_aaa", "t3_bbb"]);
    expect(page.nextCursor).toBe("t3_bbb");

    await r.adapter.getFeed(
      { communityId: all, sort: "rising" },
      { cursor: page.nextCursor },
    );
    expect(r.calls.map((c) => c.url)).toContain(
      "https://old.reddit.com/r/all/rising/?count=25&after=t3_bbb",
    );
  });

  it("old Reddit refusing or logged out moves on, and isn't held against the app API", async () => {
    const answers = [new ForbiddenError(), "<html>log in</html>"];
    for (const page of answers) {
      const r = gqlAdapter({
        account: "me",
        page: () => page,
        json: () => ({ data: { children: [], after: null } }),
      });
      for (let i = 0; i < 3; i++)
        expect(await r.adapter.getFeed({ communityId: all }, {})).toMatchObject(
          { items: [] },
        );
      expect(r.jsonCalls()).toHaveLength(3);
      expect(isRouteCooling(r.adapter.account.id, "listing", "gql")).toBe(
        false,
      );
    }
  });
});

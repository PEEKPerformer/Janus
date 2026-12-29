import { NetworkError, NotFoundError } from "../../../../core/errors";
import { isUpstream } from "../../routeMarks";
import { GqlSchemaError } from "../errors";
import { sduiElements, sduiPostIds } from "../sdui";
import { loadGqlFixture } from "../testing/fixtures";

const post = (id: string, extra: object = {}) => ({
  node: { __typename: "CellGroup", adPayload: null, groupId: id, ...extra },
});

describe("sduiPostIds", () => {
  it("keeps each post's group, in order, and drops everything else", () => {
    const edges = [
      post("sortcell"),
      post("t3_a"),
      // A promoted post: a real t3_ id, but an ad.
      post("t3_ad", { adPayload: { impressionId: "x" } }),
      {
        node: {
          __typename: "CarouselCommunityRecommendationsFeedUnit",
          id: "community_recommendation_v3:1",
        },
      },
      post("t3_b"),
      post("t3_a"),
      { node: null },
      null as any,
      { node: { __typename: "CellGroup", id: "t3_c" } },
      // Named by a post's id: a post, whatever its type is called.
      { node: { __typename: "PostCellGroup", groupId: "t3_d" } },
    ];
    expect(sduiPostIds(edges)).toEqual(["t3_a", "t3_b", "t3_c", "t3_d"]);
  });

  it("has nothing for no edges", () => {
    expect(sduiPostIds([])).toEqual([]);
    expect(sduiPostIds(undefined as any)).toEqual([]);
  });
});

describe("sduiElements", () => {
  it("returns the elements' edges and page info", () => {
    const elements = {
      edges: [post("t3_a")],
      pageInfo: { endCursor: "dDNfYQ==" },
    };
    expect(
      sduiElements(
        "SubredditFeedSdui",
        { data: { subredditV3: { elements } }, errors: [] },
        "subredditV3",
      ),
    ).toEqual(elements);
    expect(
      sduiElements(
        "HomeFeedSdui",
        { data: { homeV3: { elements: {} } }, errors: [] },
        "homeV3",
      ),
    ).toEqual({ edges: [], pageInfo: {} });
  });

  it("never reads a failed feed as an empty one", () => {
    const saved = JSON.parse(loadGqlFixture("SavedPostsFeedSdui-guest"));
    let e: unknown;
    try {
      sduiElements("SavedPostsFeedSdui", saved, "savedV3");
    } catch (err) {
      e = err;
    }
    expect(e).toBeInstanceOf(NetworkError);
    expect(isUpstream(e)).toBe(true);
  });

  it("says a feed doesn't exist when Reddit says so on its elements", () => {
    const result = {
      data: { subredditV3: { elements: null } },
      errors: [
        {
          message: "Resource not found",
          path: ["subredditV3", "elements"],
          extensions: { code: "NOT_FOUND" },
        },
      ],
    };
    expect(() =>
      sduiElements("SubredditFeedSdui", result, "subredditV3"),
    ).toThrow(NotFoundError);
  });

  it("calls a null feed with no explanation a schema error", () => {
    for (const data of [{ subredditV3: null }, { subredditV3: {} }, {}])
      expect(() =>
        sduiElements("SubredditFeedSdui", { data, errors: [] }, "subredditV3"),
      ).toThrow(GqlSchemaError);
  });
});

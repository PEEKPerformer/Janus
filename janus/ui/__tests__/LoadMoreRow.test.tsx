import { moreLabel } from "../components/LoadMoreRow";

describe("moreLabel", () => {
  it("counts every ref kind that knows a count", () => {
    expect(moreLabel({ kind: "reddit", childIds: ["a", "b"], depth: 1 })).toBe(
      "Load 2 more replies",
    );
    expect(moreLabel({ kind: "count-only", missingCount: 1, depth: 1 })).toBe(
      "Load 1 more reply",
    );
    expect(
      moreLabel({
        kind: "reddit-page",
        src: "/svc/shreddit/more-comments/pics/t3_x",
        cursor: "c",
        missingCount: 21,
        depth: 2,
      }),
    ).toBe("Load 21 more replies");
    expect(
      moreLabel({
        kind: "reddit-page",
        src: "/svc/shreddit/more-comments/pics/t3_x",
        cursor: "c",
        missingCount: 0,
        depth: 0,
        topLevel: true,
      }),
    ).toBe("Load more replies");
    expect(moreLabel({ kind: "lemmy-subtree", parentId: 1, depth: 1 })).toBe(
      "Load more replies",
    );
  });
});

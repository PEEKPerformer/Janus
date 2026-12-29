import { moreLabel } from "../components/LoadMoreRow";

describe("moreLabel", () => {
  it("counts every ref kind that knows a count", () => {
    expect(moreLabel({ kind: "reddit", childIds: ["a", "b"], depth: 1 })).toBe(
      "Load 2 more replies",
    );
    // Two direct replies with their own replies behind the same stub.
    expect(
      moreLabel({
        kind: "reddit",
        childIds: ["a", "b"],
        missingCount: 37,
        depth: 1,
      }),
    ).toBe("Load 37 more replies");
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

  it("counts an app API stub, and says where a too-deep one leads", () => {
    const ref = {
      kind: "reddit-gql" as const,
      cursor: "commenttree:abc",
      missingCount: 7,
      depth: 3,
    };
    expect(moreLabel(ref)).toBe("Load 7 more replies");
    expect(moreLabel({ ...ref, missingCount: 0, topLevel: true })).toBe(
      "Load more replies",
    );
    expect(moreLabel({ ...ref, tooDeep: true })).toBe("Continue this thread");
    // JSON's version of the same stub names no replies.
    expect(moreLabel({ kind: "reddit", childIds: [], depth: 10 })).toBe(
      "Continue this thread",
    );
  });

  it("calls a continuation's hidden comments comments, never a deeper thread", () => {
    const ref = {
      kind: "reddit-gql" as const,
      cursor: "commenttree:abc",
      missingCount: 412,
      depth: 0,
      topLevel: true,
    };
    expect(moreLabel(ref, true)).toBe("Load 412 more comments");
    expect(moreLabel({ ...ref, missingCount: 1 }, true)).toBe(
      "Load 1 more comment",
    );
    expect(moreLabel({ ...ref, missingCount: 0 }, true)).toBe(
      "Load more comments",
    );
    expect(moreLabel({ ...ref, tooDeep: true }, true)).toBe(
      "Load 412 more comments",
    );
    expect(
      moreLabel(
        {
          kind: "reddit-page",
          src: "/svc/shreddit/more-comments/pics/t3_x?top-level=1",
          cursor: "c",
          missingCount: 0,
          depth: 0,
          topLevel: true,
        },
        true,
      ),
    ).toBe("Load more comments");
  });

  it("counts what Lemmy left out", () => {
    const ref = { kind: "lemmy-subtree" as const, parentId: 1, depth: 1 };
    expect(moreLabel({ ...ref, missingCount: 4 })).toBe("Load 4 more replies");
    expect(
      moreLabel({ kind: "lemmy-roots", page: 7, shown: [], depth: 0 }, true),
    ).toBe("Load more comments");
  });
});

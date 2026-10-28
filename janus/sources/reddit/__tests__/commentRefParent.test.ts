import { flattenRedditComments } from "../mappers/comment";
import { rid } from "../mappers/shared";

const postId = rid("post", "t3_abc100");

const comment = (name: string, replies: any[] = []) => ({
  kind: "t1",
  data: {
    name,
    author: "someone",
    body: "hi",
    created: 1_700_000_000,
    ups: 1,
    permalink: `/r/pics/comments/abc100/slug/${name.slice(3)}/`,
    replies: replies.length ? { data: { children: replies } } : "",
  },
});
const more = (data: object) => ({ kind: "more", data });

describe("JSON `more` refs name their parent", () => {
  it("gives a reply stub the comment it hangs under", () => {
    const { comments } = flattenRedditComments(
      [
        comment("t1_c1", [
          comment("t1_c2"),
          more({
            count: 2,
            depth: 1,
            parent_id: "t1_c1",
            children: ["c3", "c4"],
          }),
        ]),
      ],
      postId,
    );
    expect(comments[0].loadMore).toEqual({
      kind: "reddit",
      childIds: ["c3", "c4"],
      depth: 1,
      parentId: "t1_c1",
    });
  });

  it("gives the thread's further roots the post", () => {
    const { topLevelMore } = flattenRedditComments(
      [
        comment("t1_c1"),
        more({
          count: 3,
          depth: 0,
          parent_id: "t3_abc100",
          children: ["c5", "c6", "c7"],
        }),
      ],
      postId,
    );
    expect(topLevelMore).toEqual({
      kind: "reddit",
      childIds: ["c5", "c6", "c7"],
      depth: 0,
      parentId: "t3_abc100",
    });
  });

  it("leaves it out when Reddit sends none", () => {
    const { comments } = flattenRedditComments(
      [comment("t1_c1", [more({ count: 1, children: ["c9"], parent_id: "" })])],
      postId,
    );
    expect(comments[0].loadMore).toEqual({
      kind: "reddit",
      childIds: ["c9"],
      depth: 1,
    });
    expect(comments[0].loadMore).not.toHaveProperty("parentId");
  });
});

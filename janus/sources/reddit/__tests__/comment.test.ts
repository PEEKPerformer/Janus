import { flattenRedditComments } from "../mappers/comment";
import { postCommentsFixture } from "../__fixtures__/redditSamples";
import { Vote } from "../../../core/vote";
import { rid } from "../mappers/shared";

const postId = rid("post", "t3_abc100");
const rootChildren = postCommentsFixture[1].data.children;

describe("flattenRedditComments", () => {
  const { comments, topLevelMore } = flattenRedditComments(
    rootChildren,
    postId,
  );

  it("flattens nested comments depth-first with parentId + depth set", () => {
    // topComment (c100) -> nestedReply (c200); secondTopComment (c150)
    expect(comments.map((c) => c.dedupKey)).toEqual([
      "t1_c100",
      "t1_c200",
      "t1_c150",
    ]);

    const [top, nested, second] = comments;
    expect(top.depth).toBe(0);
    expect(top.parentId).toBeUndefined();
    expect(nested.depth).toBe(1);
    expect(nested.parentId).toBe(top.id);
    expect(second.depth).toBe(0);
    expect(second.parentId).toBeUndefined();
  });

  it("maps OP / moderator / vote / edited / scoreHidden fields", () => {
    const [top, , second] = comments;
    expect(top.isOP).toBe(true);
    expect(top.distinguished).toBe("moderator");
    expect(top.isStickied).toBe(true);
    expect(top.userVote).toBe(Vote.Up);
    expect(top.editedAt).toBe(1_700_000_250 * 1000);
    expect(top.body.html).toBe("<p>Top-level comment</p>");
    expect(second.scoreHidden).toBe(true);
  });

  it("captures a comment's `more` replies as a reddit LoadMoreRef", () => {
    const top = comments[0];
    expect(top.loadMore).toEqual({
      kind: "reddit",
      childIds: ["c201", "c202"],
      depth: 1,
    });
    // childCount = 1 visible reply (c200) + 2 from the more node
    expect(top.childCount).toBe(3);
  });

  it("surfaces the top-level `more` node separately", () => {
    expect(topLevelMore).toEqual({
      kind: "reddit",
      childIds: ["c900", "c901", "c902"],
      depth: 0,
    });
  });
});

describe("author flair", () => {
  const flair = (over: object) =>
    flattenRedditComments(
      [
        {
          kind: "t1",
          data: { name: "t1_f", author: "a", body: "hi", ...over },
        },
      ],
      postId,
    ).comments[0].author.flair;

  it("reads as its words, without the community's emoji codes", () => {
    expect(
      flair({
        author_flair_text: ":verified: Structural &amp; civil",
        author_flair_richtext: [
          { e: "emoji", a: ":verified:", u: "https://emoji.redditmedia.com/v" },
          { e: "text", t: " Structural &amp; civil" },
        ],
        author_flair_background_color: "#0079d3",
        author_flair_text_color: "light",
      }),
    ).toEqual({
      text: "Structural & civil",
      backgroundColor: "#0079d3",
      textColor: "#ffffff",
    });
    // Plain text stays as it is, colons and all.
    expect(
      flair({ author_flair_text: "PB 3:30:45", author_flair_richtext: [] })
        ?.text,
    ).toBe("PB 3:30:45");
  });

  it("an emoji-only flair (a team's badge) reads as the emoji's name", () => {
    expect(
      flair({
        author_flair_text: ":arsenal:",
        author_flair_richtext: [{ e: "emoji", a: ":arsenal:", u: "https://x" }],
        author_flair_background_color: "transparent",
      }),
    ).toEqual({ text: "arsenal" });
    expect(flair({ author_flair_text: null })).toBeUndefined();
    expect(flair({ author_flair_text: "" })).toBeUndefined();
  });
});

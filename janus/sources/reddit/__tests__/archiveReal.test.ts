/**
 * Guards the archive pipeline against the SHAPE of real provider responses,
 * captured live from PullPush and Arctic Shift (see __fixtures__/archiveSamples.json,
 * bodies trimmed). If a provider changes its JSON, these break — unlike the
 * hand-written fixtures, which only prove the code is self-consistent.
 */
import samples from "../__fixtures__/archiveSamples.json";
import {
  archiveAuthorContent,
  archiveCommentsByIds,
  type ArchiveFetch,
} from "../archiveClient";
import {
  archivedPostToPost,
  archivedCommentToComment,
} from "../mappers/archive";
import { rid } from "../mappers/shared";

const serve =
  (data: unknown[]): ArchiveFetch =>
  async () => ({ status: 200, json: async () => ({ data }) });

describe("archive client against real provider payloads", () => {
  it("parses real PullPush submissions (float created_utc, name present)", async () => {
    const res = await archiveAuthorContent(
      "posts",
      "spez",
      { limit: 50 },
      serve(samples.pullpush_submissions),
    );
    expect(res.items.length).toBe(2);
    const r = res.items[0];
    expect(r.fullname).toBe("t3_1kfciml");
    expect(r.author).toBe("spez");
    expect(r.subreddit).toBe("u_spez");
    expect(typeof r.title).toBe("string");
    // 1746454083(.0) s → ms, regardless of int/float across the two records.
    expect(r.createdAt).toBe(1746454083000);
  });

  it("parses real PullPush comments and carries link_id for threading", async () => {
    const res = await archiveAuthorContent(
      "comments",
      "spez",
      { limit: 50 },
      serve(samples.pullpush_comments),
    );
    const r = res.items[0];
    expect(r.fullname).toMatch(/^t1_/);
    expect(r.linkId).toBe("t3_1kfciml");
    expect(typeof r.body).toBe("string");
  });

  it("parses real Arctic Shift submissions (int created_utc, _meta ignored)", async () => {
    const res = await archiveAuthorContent(
      "posts",
      "spez",
      { limit: 50 },
      serve(samples.arcticshift_submissions),
    );
    expect(res.items.every((i) => i.fullname.startsWith("t3_"))).toBe(true);
    expect(res.items[0].createdAt).toBeGreaterThan(1_700_000_000_000);
  });

  it("parses a real Arctic Shift comments-by-id lookup", async () => {
    const res = await archiveCommentsByIds(
      ["t1_mqswhj2", "t1_mqsskka"],
      serve(samples.arcticshift_comment_ids),
    );
    expect(res.items.length).toBe(2);
    expect(res.items.every((i) => i.fullname.startsWith("t1_"))).toBe(true);
    expect(res.items.every((i) => typeof i.body === "string")).toBe(true);
  });

  it("parses a real PullPush comments-by-id lookup", async () => {
    const res = await archiveCommentsByIds(
      ["mqswhj2", "mqsskka"],
      serve(samples.pullpush_comment_ids),
    );
    expect(res.items.length).toBe(2);
    expect(res.items.every((i) => i.linkId === "t3_1kfciml")).toBe(true);
  });
});

describe("mappers against real records", () => {
  it("maps a real submission to a Post with archive provenance", () => {
    const res = archiveAuthorContent(
      "posts",
      "spez",
      { limit: 50 },
      serve(samples.pullpush_submissions),
    );
    return res.then((page) => {
      const post = archivedPostToPost(page.items[0], "pullpush");
      expect(post.source).toBe("reddit");
      expect(post.id).toBe(rid("post", "t3_1kfciml"));
      expect(post.author.username).toBe("spez");
      expect(post.ext).toMatchObject({
        archived: { source: "pullpush", reason: "hidden" },
      });
      expect(post.interactionStatus).toBe("archived");
    });
  });

  it("shows an archived upload, blurred if it was NSFW, only when the archive says", () => {
    const post = (over: object) =>
      archivedPostToPost(
        {
          fullname: "t3_up",
          id: "up",
          author: "a",
          createdAt: 1,
          subreddit: "pics",
          url: "https://i.redd.it/up.jpeg",
          ...over,
        },
        "arctic-shift",
      );
    expect(post({ nsfw: true })).toMatchObject({
      isNSFW: true,
      media: [
        { kind: "image", url: "https://i.redd.it/up.jpeg", isNSFW: true },
      ],
    });
    expect(post({}).media).toEqual([]);
    // Its own thread isn't somewhere to go.
    expect(
      post({ url: "https://www.reddit.com/r/pics/comments/up/x/" }),
    ).toMatchObject({ media: [], externalLink: undefined });
  });

  it("maps a real comment to a Comment under the right thread", async () => {
    const page = await archiveCommentsByIds(
      ["t1_mqswhj2"],
      serve(samples.arcticshift_comment_ids),
    );
    const postId = rid("post", "t3_1kfciml");
    const comment = archivedCommentToComment(
      page.items[0],
      postId,
      "arctic-shift",
      "moderator-removed",
    );
    expect(comment.postId).toBe(postId);
    expect(comment.body.text).toBeTruthy();
    expect(comment.ext).toMatchObject({
      archived: { source: "arctic-shift", reason: "moderator-removed" },
    });
  });
});

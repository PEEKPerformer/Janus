import type { Comment } from "../../../core/model";
import type { ArchiveFetch } from "../archiveClient";
import { rid } from "../mappers/shared";
import { RedditAdapter } from "../reddit-adapter";
import type { RedditTransport } from "../transport";

/**
 * Archive recovery looks removed comments up by fullname. A gap the app API
 * couldn't name (`t1_deleted_<n>`) means nothing to an archive, so it's
 * never sent.
 */
describe("recoverRemovedComments and placeholder ids", () => {
  const removed = (fullname: string): Comment =>
    ({
      id: rid("comment", fullname),
      postId: rid("post", "t3_thread"),
      author: { id: rid("user", "[deleted]"), username: "[deleted]" },
      body: { text: "[deleted]" },
    }) as Comment;

  it("asks the archive only for real comment ids", async () => {
    const urls: string[] = [];
    const archiveFetch: ArchiveFetch = async (url) => {
      urls.push(url);
      return { status: 200, json: async () => ({ data: [] }) };
    };
    const adapter = new RedditAdapter({
      transport: { request: async () => ({}) } as unknown as RedditTransport,
      archiveFetch,
    });

    await adapter.recoverRemovedComments(rid("post", "t3_thread"), [
      removed("t1_deleted_0"),
      removed("t1_deleted_1"),
    ]);
    expect(urls).toEqual([]);

    await adapter.recoverRemovedComments(rid("post", "t3_thread"), [
      removed("t1_deleted_0"),
      removed("t1_abc123"),
    ]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("abc123");
    expect(urls[0]).not.toContain("deleted_0");
  });
});

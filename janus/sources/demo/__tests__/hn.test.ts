/** Demo mode's Hacker News: the real adapter has to make sense of it all. */
import { createDemoHnAdapter } from "../hn";
import { DEMO_REDDIT_POSTS } from "..";
import { HN_SECTIONS, hnId } from "../../hn";
import { findHnDiscussion } from "../../../app/hnDiscussion";
import { buildCommentTree } from "../../../core/comment-tree";
import type { Post } from "../../../core/model";

const hn = createDemoHnAdapter();
const section = (id: string) => ({ communityId: hnId("community", id) });

it("has something in every section", async () => {
  for (const s of HN_SECTIONS) {
    const { items } = await hn.getFeed(section(s.id), {});
    expect(items.length).toBeGreaterThan(0);
    // Only the front page mixes job ads in with the stories.
    if (!["top", "jobs"].includes(s.id))
      expect(items.some((p) => p.flair?.text === "Job")).toBe(false);
  }
});

it("shows a thread with what the site's threads have", async () => {
  const [post] = (await hn.getFeed(section("top"), {})).items;
  const { items } = await hn.getComments(post.id, { sort: "top" });
  expect(items).toHaveLength(post.commentCount + 1); // + the deleted stub
  const bodies = items.map((c) => c.body.text).join("\n");
  expect(bodies).toContain("> His temple's doors");
  expect(bodies).toContain("```\ndef janus(left, right, **kwargs):");
  expect(bodies).toContain("[deleted]");
  // The comment the search index hasn't got yet.
  expect(bodies).toContain("Came for the mythology");
  expect(items.some((c) => c.isOP)).toBe(true);
  expect(buildCommentTree(items)).toHaveLength(5);
});

it("is where a demo Reddit link was also discussed", async () => {
  const til = DEMO_REDDIT_POSTS.find((p) => p.externalLink?.includes("Janus"))!;
  const found = await findHnDiscussion(hn, til);
  expect(found?.title).toMatch(/^Janus:/);
  expect(found?.commentCount).toBeGreaterThan(0);
});

it("answers search, profiles and links", async () => {
  const posts = await hn.search("james webb", "posts", {});
  expect((posts.items as Post[]).map((p) => p.author.username)).toEqual([
    "orbital_mech",
  ]);
  const user = await hn.getUser(hnId("user", "numismatist"));
  expect(user.bio?.text).toContain("Coins, mostly Roman.");
  const wrote = await hn.getUserContent(user.id, "overview", {});
  expect(wrote.items).toHaveLength(2);
  const [comment] = (await hn.getUserContent(user.id, "comments", {})).items;
  const link = `https://news.ycombinator.com/item?id=${comment.id.split(":").pop()}`;
  expect(await hn.resolveRemoteUrl(link)).toMatchObject({
    kind: "comment",
    id: comment.id,
  });
});

import { createDemoRedditAdapter, DEMO_REDDIT_POSTS } from "..";
import { buildCommentTree, flattenVisible } from "../../../core/comment-tree";
import { GatedContentError } from "../../../core/errors";
import type { Comment, Post } from "../../../core/model";

const post = DEMO_REDDIT_POSTS.find((p) => p.id.endsWith("demo1"))!;

const shape = (comments: Comment[], loaded: string[]) =>
  flattenVisible(
    buildCommentTree(comments),
    new Set(),
    new Set(loaded) as never,
  ).map((v) => (v.loadMore ? "more" : "c") + v.depth);

it("a thread whose held-back comments load where their rows were", async () => {
  const a = createDemoRedditAdapter();
  const { items } = await a.getComments(post.id, {});
  expect(shape(items, [])).toEqual(["c0", "more1", "c0", "more0"]);

  const replies = await a.loadMoreComments(post.id, items[0].loadMore!);
  const loaded = [items[0].id as string];
  expect(shape([...items, ...replies], loaded)).toEqual([
    "c0",
    "c1",
    "c1",
    "c2",
    "more3",
    "c0",
    "more0",
  ]);
  const stub = replies[replies.length - 1];
  const deeper = await a.loadMoreComments(post.id, stub.loadMore!);
  expect(deeper.map((c) => c.depth)).toEqual([3, 4]);
  expect(deeper[0].parentId).toBe(stub.id);

  const roots = await a.loadMoreComments(
    post.id,
    items[items.length - 1].continuation!,
  );
  expect(roots.every((c) => c.depth === 0 && !c.parentId)).toBe(true);
});

it("communities Reddit won't show, each with its own words", async () => {
  const a = createDemoRedditAdapter();
  const found = (await a.searchCommunities("demo_closed", {})).items;
  const titles: string[] = [];
  for (const c of found) {
    const e = await a.getFeed({ communityId: c.id }, {}).catch((x) => x);
    titles.push(e instanceof GatedContentError ? e.optInKind : e.advice.title);
  }
  expect(titles).toEqual([
    "Private community",
    "Reddit wants to check your age",
    "Banned community",
    "quarantine",
  ]);
  const quarantined = found[found.length - 1].id;
  await a.optInToCommunity!(quarantined, "quarantine");
  expect(
    (await a.getFeed({ communityId: quarantined }, {})).items.length,
  ).toBeGreaterThan(0);
});

it("your own lists: two upvoted, one downvoted, nothing hidden", async () => {
  const a = createDemoRedditAdapter();
  const votes = async (list: "upvoted" | "downvoted" | "hidden") =>
    (await a.getOwnPosts!(list, {})).items.map((p) => p.userVote);
  expect(await votes("upvoted")).toEqual([1, 1]);
  expect(await votes("downvoted")).toEqual([-1]);
  expect(await votes("hidden")).toEqual([]);
});

it("comment search finds what was said, and which thread it's in", async () => {
  const a = createDemoRedditAdapter();
  const { items } = await a.search("exactly this", "comments", {});
  expect(items.length).toBeGreaterThan(1);
  const [hit] = items as Comment[];
  expect(hit.context?.postTitle).toBeTruthy();
  expect((await a.getPost(hit.postId)).id).toBe(hit.postId);
});

it("a multireddit whose feed and search keep to its communities", async () => {
  const a = createDemoRedditAdapter();
  const [multi] = await a.getMultireddits!();
  const names = multi.communities.map((c) => c.name);
  expect(names).toHaveLength(2);
  const feed = await a.getFeed({ multiId: multi.id }, {});
  expect(new Set(feed.items.map((p) => p.community.name))).toEqual(
    new Set(names),
  );
  const search = async (communityIds?: (typeof multi.id)[]) =>
    (await a.search("the", "posts", { communityIds })).items as Post[];
  const everywhere = await search();
  const inside = await search(multi.communities.map((c) => c.id));
  expect(inside.length).toBeLessThan(everywhere.length);
  expect(inside.every((p) => names.includes(p.community.name))).toBe(true);
});

import { createDemoLemmyAdapter, runDemoCommand } from "..";
import { notificationTarget } from "../../../app/inboxTarget";
import {
  buildCommentTree,
  filledRows,
  flattenVisible,
} from "../../../core/comment-tree";
import { NetworkError } from "../../../core/errors";
import { buildId } from "../../../core/ids";
import type { Comment } from "../../../core/model";
import { Vote } from "../../../core/vote";

jest.useFakeTimers();

const post = buildId({
  source: "lemmy",
  instance: "lemmy.world",
  kind: "post",
  nativeId: "9004",
});
/** Through the demo's fake network delay. */
const soon = async <T>(p: Promise<T>): Promise<T> => {
  p.catch(() => {});
  await jest.advanceTimersByTimeAsync(2_000);
  return p;
};
const has = (items: Comment[], text: RegExp) =>
  items.some((c) => text.test(c.body.text ?? ""));

describe("the demo thread that doesn't arrive in one piece", () => {
  it("opens with rows for a deep reply, a held-back comment and more roots", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const { items } = await soon(a.getComments(post, {}));
    const rows = flattenVisible(buildCommentTree(items), new Set());
    const more = rows.filter((v) => v.loadMore);
    expect(
      more.map((v) => (v.loadMore as { missingCount?: number }).missingCount),
    ).toEqual([4, 5, undefined]);
    expect(more[0].depth).toBe(8);
    expect(more[2].continuation).toBe(true);
    for (const v of more)
      expect(
        (await soon(a.loadMoreComments(post, v.loadMore!))).length,
      ).toBeGreaterThan(1);
  });

  it("has a reply past the first page, and one behind a row, in the inbox", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const { items } = await soon(a.getComments(post, {}));
    const page = await soon(a.getInbox("all", {}));
    const [far, near] = page.items
      .slice(0, 2)
      .map((n) => notificationTarget(n)!.commentId!);
    for (const id of [far, near])
      expect(items.some((c) => c.id === id)).toBe(false);
    const alone = await soon(a.getComments(post, { parentId: far }));
    expect(alone.items.some((c) => c.id === far)).toBe(true);
    expect(alone.items.some((c) => items.some((i) => i.id === c.id))).toBe(
      false,
    );
    const joins = await soon(a.getComments(post, { parentId: near }));
    expect(joins.items.some((c) => items.some((i) => i.id === c.id))).toBe(
      true,
    );
    // It brings all five replies, so "Load 5 more replies" goes.
    const [row] = filledRows(joins.items, new Map(items.map((c) => [c.id, c])));
    expect(items.find((c) => c.id === row)?.loadMore).toMatchObject({
      missingCount: 5,
    });
  });

  it("has news on each pull, and fails one on request", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const first = await soon(a.getComments(post, {}));
    expect(has(first.items, /nobody warn me/)).toBe(false);
    const before = await a.getPost(post);
    const second = await soon(a.getComments(post, {}));
    expect(has(second.items, /nobody warn me/)).toBe(true);
    const after = await a.getPost(post);
    expect(after.commentCount).toBe(before.commentCount + 1);
    expect(after.score).toBeGreaterThan(before.score);
    runDemoCommand("demo:fail-thread");
    await expect(soon(a.getComments(post, {}))).rejects.toBeInstanceOf(
      NetworkError,
    );
    await soon(a.getComments(post, {}));
  });
});

it("a thread read again has your votes and saves in it", async () => {
  const a = createDemoLemmyAdapter("lemmy.world");
  const [first] = (await soon(a.getComments(post, {}))).items;
  await a.vote(first.id, Vote.Down);
  await a.save(first.id, true);
  const { items } = await soon(a.getComments(post, {}));
  expect(items.find((c) => c.id === first.id)).toMatchObject({
    userVote: Vote.Down,
    score: first.score - 1,
    saved: true,
  });
});

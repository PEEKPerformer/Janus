/**
 * Threads bigger than one answer. The stand-in server follows Lemmy 0.19's
 * own rules for `/comment/list`: with `max_depth` it sends whole levels, by
 * parent, 300 comments at most, and takes no notice of `page`; without it a
 * flat list in pages of 50. It says how many replies a comment has, never
 * that it left some out.
 */
import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import { lid } from "../mappers";
import { lemmyCommentsFixture } from "../__fixtures__/lemmySamples";
import {
  buildCommentTree,
  countComments,
  flattenVisible,
} from "../../../core/comment-tree";
import { CapabilityError, NotFoundError } from "../../../core/errors";
import type { Comment, LoadMoreRef } from "../../../core/model";

const postId = lid("lemmy.world", "post", 100);
const id = (n: number) => lid("lemmy.world", "comment", n);

interface Node {
  id: number;
  path: string;
  /** Counted, never sent: removed, or by someone you blocked. */
  hidden?: boolean;
}

/** `[id, parent]` pairs; a parent comes before its replies. */
function thread(pairs: [number, number?][], hidden: number[] = []): Node[] {
  const paths = new Map<number, string>();
  return pairs.map(([n, parent]) => {
    const path = `${parent ? paths.get(parent) : "0"}.${n}`;
    paths.set(n, path);
    return { id: n, path, hidden: hidden.includes(n) };
  });
}

function server(nodes: Node[], opts: { fail?: (url: string) => boolean } = {}) {
  const template = lemmyCommentsFixture.comments[0];
  const under = (n: Node, parent: string) =>
    n.path === parent || n.path.startsWith(`${parent}.`);
  const levels = (path: string) => path.split(".").length - 1;
  const view = (n: Node) => ({
    ...template,
    comment: {
      ...template.comment,
      id: n.id,
      path: n.path,
      content: `c${n.id}`,
      ap_id: `https://lemmy.world/comment/${n.id}`,
    },
    counts: {
      ...template.counts,
      child_count: nodes.filter((o) => o !== n && under(o, n.path)).length,
    },
  });
  const urls: string[] = [];
  const fetchJson: FetchJson = async (url) => {
    urls.push(url);
    if (opts.fail?.(url)) throw new Error("503");
    const q = Object.fromEntries(
      (url.split("?")[1] ?? "").split("&").map((p) => p.split("=")),
    );
    if (/\/comment\?/.test(url)) {
      const n = nodes.find((o) => o.id === Number(q.id) && !o.hidden);
      return n ? { comment_view: view(n) } : {};
    }
    const parent = q.parent_id
      ? nodes.find((n) => n.id === Number(q.parent_id))
      : undefined;
    if (q.parent_id && !parent) return { comments: [] };
    let rows = nodes.filter((n) => !n.hidden);
    if (parent) rows = rows.filter((n) => under(n, parent.path));
    if (!q.max_depth) {
      const from = (Number(q.page ?? 1) - 1) * Number(q.limit);
      return {
        comments: rows.slice(from, from + Number(q.limit)).map(view),
      };
    }
    const deepest = (parent ? levels(parent.path) : 0) + Number(q.max_depth);
    const above = (n: Node) => n.path.split(".").slice(0, -1);
    rows = rows
      .filter((n) => levels(n.path) <= deepest)
      .sort((a, b) => {
        const [x, y] = [above(a), above(b)];
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
          if (x[i] === undefined) return -1;
          if (y[i] === undefined) return 1;
          if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]);
        }
        return 0;
      });
    return { comments: rows.slice(0, 300).map(view) };
  };
  return {
    adapter: new LemmyAdapter({ instance: "lemmy.world", fetchJson }),
    urls,
  };
}

const native = (c: Comment) => Number(c.id.split(":").pop());
/** Every "load more" the thread shows, as `<comment>: <how many>`. */
const gaps = (items: Comment[]) =>
  Object.fromEntries(
    items
      .filter((c) => c.loadMore)
      .map((c) => [
        native(c),
        (c.loadMore as { missingCount?: number }).missingCount,
      ]),
  );
const byNative = (items: Comment[], n: number) =>
  items.find((c) => native(c) === n)!;

/** One root with `depth` replies, each under the one before. */
const chain = (first: number, depth: number): [number, number?][] =>
  Array.from({ length: depth + 1 }, (_, i) =>
    i ? [first + i, first + i - 1] : [first],
  );

describe("replies Lemmy left out", () => {
  it("past the depth asked for: a row under the last level, which loads them", async () => {
    const { adapter } = server(thread(chain(1, 11)));
    const { items } = await adapter.getComments(postId, {});
    expect(items).toHaveLength(8);
    expect(gaps(items)).toEqual({ 8: 4 });
    expect(items[7].loadMore).toEqual({
      kind: "lemmy-subtree",
      parentId: 8,
      depth: 8,
      missingCount: 4,
    });
    const more = await adapter.loadMoreComments(postId, items[7].loadMore!);
    // The parent comes back too; the thread already has it.
    expect(more.map(native)).toEqual([8, 9, 10, 11, 12]);
    expect(gaps(more)).toEqual({});
    expect(countComments(buildCommentTree([...items, ...more.slice(1)]))).toBe(
      12,
    );
  });

  it("a subtree deep enough to be cut again gets a row again", async () => {
    const { adapter } = server(thread(chain(1, 25)));
    const { items } = await adapter.getComments(postId, {});
    const more = await adapter.loadMoreComments(postId, items[7].loadMore!);
    expect(gaps(more)).toEqual({ 16: 10 });
  });

  it("past the 300 it sends: rows wherever it was cut, at any depth", async () => {
    // 40 roots of 10 replies each: 440 comments, none deeper than a reply.
    const pairs: [number, number?][] = [];
    for (let r = 1; r <= 40; r++) pairs.push([r]);
    for (let r = 1; r <= 40; r++)
      for (let k = 0; k < 10; k++) pairs.push([1000 + r * 10 + k, r]);
    const { adapter } = server(thread(pairs));
    const { items } = await adapter.getComments(postId, {});
    expect(items).toHaveLength(300);
    const missing = gaps(items);
    // 260 replies fit: the first 26 roots', in full.
    expect(Object.keys(missing)).toHaveLength(14);
    expect(new Set(Object.values(missing))).toEqual(new Set([10]));
    // Every root came, so there's no row for more of them.
    expect(items.some((c) => c.continuation)).toBe(false);
  });

  it("removed and blocked comments make no row that would load nothing", async () => {
    const { adapter } = server(thread([[1], [2, 1], [3, 1], [4]], [3]));
    const { items } = await adapter.getComments(postId, {});
    expect(byNative(items, 1).childCount).toBe(2);
    expect(gaps(items)).toEqual({});
  });
});

describe("root comments Lemmy left out", () => {
  /** 420 roots, the first 100 with a reply, in one flat order. */
  const many = () => {
    const pairs: [number, number?][] = [];
    for (let r = 1; r <= 420; r++) {
      pairs.push([r]);
      if (r <= 100) pairs.push([1000 + r, r]);
    }
    return server(thread(pairs));
  };

  it("end the thread with a row that loads the next ones, until there are no more", async () => {
    const { adapter, urls } = many();
    let items = (await adapter.getComments(postId, {})).items;
    expect(items).toHaveLength(300);
    expect(Object.keys(gaps(items))).toHaveLength(100);
    const seen = new Set(items.map(native));
    let taps = 0;
    for (;;) {
      const last = items.find((c) => c.continuation);
      if (!last) break;
      // The row ends the list, whatever the last root has under it.
      const rows = flattenVisible(buildCommentTree(items), new Set());
      expect(rows[rows.length - 1].continuation).toBe(true);
      const before = urls.length;
      const more = await adapter.loadMoreComments(
        postId,
        last.continuation as LoadMoreRef,
      );
      expect(urls.length - before).toBeLessThanOrEqual(4);
      for (const c of more) {
        expect(seen.has(native(c))).toBe(false);
        seen.add(native(c));
      }
      items = more;
      expect(++taps).toBeLessThan(20);
    }
    expect([...seen].filter((n) => n <= 420)).toHaveLength(420);
  });

  /** `n` roots in one flat order, each of the first `talked` with `replies`. */
  const talkative = (n: number, replies: number, talked = n) => {
    const pairs: [number, number?][] = [];
    for (let r = 1; r <= n; r++) {
      pairs.push([r]);
      if (r > talked) continue;
      for (let k = 0; k < replies; k++) pairs.push([r * 1000 + k, r]);
    }
    return server(thread(pairs));
  };
  const rootsOf = (items: Comment[]) =>
    items.map(native).filter((n) => n < 1000);
  const pageOf = (url: string) => Number(/[?&]page=(\d+)/.exec(url)?.[1]);

  it("far down a list full of replies: a tap goes on until it has some", async () => {
    // Root 301 is the 1201st comment of the flat list, on its 25th page.
    const { adapter, urls } = talkative(420, 3);
    let { items } = await adapter.getComments(postId, {});
    const roots = rootsOf(items);
    expect(roots).toHaveLength(300);
    for (let taps = 0; ; taps++) {
      const last = items.find((c) => c.continuation);
      if (!last) break;
      expect(taps).toBeLessThan(20);
      const before = urls.length;
      items = await adapter.loadMoreComments(postId, last.continuation!);
      expect(rootsOf(items).length).toBeGreaterThan(0);
      if (taps) expect(urls.length - before).toBeLessThanOrEqual(4);
      roots.push(...rootsOf(items));
    }
    // Every one, once.
    expect(roots).toHaveLength(420);
    expect(new Set(roots).size).toBe(420);
  });

  it("further than a tap goes: that's no end, and the next tap goes on from there", async () => {
    // Root 301 is on page 49; a tap from page 7 gets to page 30.
    const { adapter, urls } = talkative(310, 7, 300);
    const { items } = await adapter.getComments(postId, {});
    const ref = items[items.length - 1].continuation!;
    await expect(adapter.loadMoreComments(postId, ref)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(pageOf(urls[urls.length - 1])).toBe(30);
    const before = urls.length;
    const more = await adapter.loadMoreComments(postId, ref);
    expect(pageOf(urls[before])).toBe(31);
    expect(rootsOf(more)).toEqual(
      Array.from({ length: 10 }, (_, i) => 301 + i),
    );
    expect(more.some((c) => c.continuation)).toBe(false);
  });

  it("a search cut short by an error goes on from where it was", async () => {
    let down = false;
    const pairs: [number, number?][] = [];
    for (let r = 1; r <= 310; r++) {
      pairs.push([r]);
      if (r <= 300) pairs.push([1000 + r, r]);
    }
    const { adapter, urls } = server(thread(pairs), {
      fail: (url) => down && pageOf(url) >= 10,
    });
    const { items } = await adapter.getComments(postId, {});
    const ref = items[items.length - 1].continuation!;
    down = true;
    await expect(adapter.loadMoreComments(postId, ref)).rejects.toThrow("503");
    down = false;
    const before = urls.length;
    expect(rootsOf(await adapter.loadMoreComments(postId, ref))).toHaveLength(
      10,
    );
    expect(pageOf(urls[before])).toBe(10);
  });

  it("a reply whose own root isn't there is left to its root", async () => {
    // Page 7 on: roots 301.., with a reply to root 1 in between.
    const pairs: [number, number?][] = [];
    for (let r = 1; r <= 320; r++) pairs.push([r]);
    pairs.push([900, 1], [321], [901, 321], [902, 901]);
    const { adapter } = server(thread(pairs));
    const { items } = await adapter.getComments(postId, {});
    const more = await adapter.loadMoreComments(
      postId,
      items[items.length - 1].continuation!,
    );
    expect(more.map(native)).toEqual([
      ...Array.from({ length: 20 }, (_, i) => 301 + i),
      321,
      901,
      902,
    ]);
    // …which says it's missing one.
    expect(gaps(items)).toEqual({ 1: 1 });
  });
});

describe("one comment, where it was said (parentId)", () => {
  it("brings its replies, what it answers and the rest of the conversation", async () => {
    const { adapter, urls } = server(
      thread([[1], [2, 1], [3, 2], [4, 3], [5, 1], [9]]),
    );
    const { items } = await adapter.getComments(postId, { parentId: id(3) });
    expect(items.map(native).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(buildCommentTree(items)).toHaveLength(1);
    expect(gaps(items)).toEqual({});
    expect(urls).toHaveLength(2);
  });

  it("a root needs one request", async () => {
    const { adapter, urls } = server(thread([[1], [2, 1], [9]]));
    const { items } = await adapter.getComments(postId, { parentId: id(1) });
    expect(items.map(native)).toEqual([1, 2]);
    expect(urls).toHaveLength(1);
  });

  it("deeper than a tree goes: the way up is read comment by comment", async () => {
    const { adapter } = server(thread(chain(1, 14)));
    const { items } = await adapter.getComments(postId, { parentId: id(13) });
    // Root to reply, with nothing missing in between.
    const [root] = buildCommentTree(items);
    expect(root.comment.id).toBe(id(1));
    expect(countComments([root])).toBe(15);
  });

  it("the way up not loading still leaves the comment", async () => {
    const { adapter } = server(thread([[1], [2, 1], [3, 2], [4, 3]]), {
      fail: (url) => !url.includes("parent_id=3"),
    });
    const { items } = await adapter.getComments(postId, { parentId: id(3) });
    expect(items.map(native)).toEqual([3, 4]);
  });

  it("one that's gone is not found", async () => {
    const { adapter } = server(thread([[1], [2, 1]], [2]));
    await expect(
      adapter.getComments(postId, { parentId: id(2) }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

it("another source's stub is refused", async () => {
  const { adapter } = server([]);
  await expect(
    adapter.loadMoreComments(postId, {
      kind: "count-only",
      missingCount: 1,
      depth: 1,
    }),
  ).rejects.toBeInstanceOf(CapabilityError);
});

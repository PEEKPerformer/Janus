import {
  ancestorIds,
  findThreadMatchIds,
  findThreadMatches,
  isNewComment,
} from "../threadSearch";
import { buildCommentTree, flattenVisible } from "../../core/comment-tree";
import type { Comment } from "../../core/model";
import type { VisibleComment } from "../../core/comment-tree";

const row = (
  id: string,
  body: string,
  handle: string,
  loadMore = false,
): VisibleComment =>
  ({
    comment: {
      id,
      body: { text: body },
      author: { handle, username: handle },
      createdAt: 0,
    },
    depth: 0,
    collapsed: false,
    descendantCount: 0,
    hasChildren: false,
    loadMore: loadMore ? { kind: "more" } : undefined,
  }) as unknown as VisibleComment;

describe("findThreadMatches", () => {
  const visible = [
    row("1", "The quick brown fox", "u/alpha"),
    row("2", "jumps over", "beta@lemmy.world"),
    row("3", "the lazy dog", "u/gamma"),
    row("4", "more to load", "u/alpha", true),
    row("5", "FOX again", "u/delta"),
  ];

  it("matches body text case-insensitively, in order", () => {
    expect(findThreadMatches(visible, "fox")).toEqual([0, 4]);
  });

  it("matches author handles on both networks", () => {
    expect(findThreadMatches(visible, "alpha")).toEqual([0]);
    expect(findThreadMatches(visible, "lemmy.world")).toEqual([1]);
  });

  it("matches the text as it reads, whatever its markdown escapes", () => {
    const rows = [
      row("1", "set max\\_retries on foo\\[0\\]", "a"),
      row("2", "```\ngrep '\\[0\\]'\n```", "b"),
    ];
    expect(findThreadMatches(rows, "max_retries")).toEqual([0]);
    expect(findThreadMatches(rows, "foo[0]")).toEqual([0]);
    // In code a backslash is one somebody typed.
    expect(findThreadMatches(rows, "'\\[0")).toEqual([1]);
  });

  it("requires 2+ characters and skips load-more rows", () => {
    expect(findThreadMatches(visible, "f")).toEqual([]);
    expect(findThreadMatches(visible, "  ")).toEqual([]);
    // "load" appears only in the loadMore row, which never matches.
    expect(findThreadMatches(visible, "more to load")).toEqual([]);
  });
});

describe("isNewComment", () => {
  const c = (createdAt: number, username = "someone") => ({
    createdAt,
    author: { username },
  });

  it("false on a first visit (no baseline)", () => {
    expect(isNewComment(c(100), null, null)).toBe(false);
  });

  it("true only for comments after the previous visit", () => {
    expect(isNewComment(c(50), 100, null)).toBe(false);
    expect(isNewComment(c(100), 100, null)).toBe(false);
    expect(isNewComment(c(101), 100, null)).toBe(true);
  });

  it("never marks your own fresh replies", () => {
    expect(isNewComment(c(200, "me"), 100, "me")).toBe(false);
    expect(isNewComment(c(200, "other"), 100, "me")).toBe(true);
  });
});

describe("full-tree search (T19)", () => {
  const c = (id: string, text: string, parentId?: string) =>
    ({
      id,
      parentId,
      body: { text },
      author: { handle: "u", username: "u" },
      createdAt: 0,
    }) as unknown as Comment;
  const flat = [
    c("a", "root one"),
    c("b", "hidden needle", "a"),
    c("d", "deeper needle", "b"),
    c("e", "root two"),
  ];
  const roots = buildCommentTree(flat);

  it("finds matches inside collapsed subtrees, in thread order", () => {
    // "a" collapsed: its subtree isn't visible…
    const visible = flattenVisible(roots, new Set(["a" as never]));
    expect(findThreadMatches(visible, "needle")).toEqual([]);
    // …but the full-tree search still finds both replies.
    const all = flattenVisible(roots, new Set());
    expect(findThreadMatchIds(all, "needle")).toEqual(["b", "d"]);
  });

  it("walks ancestors nearest-first and survives cycles", () => {
    const byId = new Map(flat.map((x) => [x.id as string, x]));
    expect(ancestorIds("d", byId)).toEqual(["b", "a"]);
    expect(ancestorIds("a", byId)).toEqual([]);
    const loop = new Map([
      ["x", { parentId: "y" }],
      ["y", { parentId: "x" }],
    ]);
    expect(ancestorIds("x", loop)).toEqual(["y"]);
  });
});

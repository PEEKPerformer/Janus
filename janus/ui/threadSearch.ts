import type { VisibleComment } from "../core/comment-tree";
import { unescapeMarks } from "./markdownParser";

/**
 * Whether a comment has `q` (lower-case) in its text, as it reads: what
 * someone typed as `max_retries` or `foo[0]` can be `max\_retries` and
 * `foo\[0\]` in its markdown (Hacker News, Reddit's rich editor). As it's
 * written counts too, since in code a backslash is just that.
 */
export function bodyHas(text: string | undefined, q: string): boolean {
  if (!text) return false;
  return (
    text.toLowerCase().includes(q) ||
    (text.includes("\\") && unescapeMarks(text).toLowerCase().includes(q))
  );
}

/**
 * Find-in-thread: case-insensitive substring match over the rendered comment
 * rows (body + author handle). Returns indices into `visible`, in order, so
 * the screen can scrollToIndex through them. Load-more rows never match.
 * Run it over the fully-expanded tree (see {@link findThreadMatchIds}) to
 * reach comments inside collapsed subtrees.
 */
export function findThreadMatches(
  visible: VisibleComment[],
  query: string,
): number[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const out: number[] = [];
  for (let i = 0; i < visible.length; i++) {
    const v = visible[i];
    if (v.loadMore) continue;
    const author = v.comment.author.handle?.toLowerCase() ?? "";
    if (bodyHas(v.comment.body.text, q) || author.includes(q)) out.push(i);
  }
  return out;
}

/**
 * New-comment marking: a comment is NEW when it landed after your previous
 * visit and isn't your own fresh reply (you know you wrote that).
 */
export function isNewComment(
  comment: { createdAt: number; author: { username: string } },
  previousVisit: number | null,
  me: string | null,
): boolean {
  if (previousVisit == null) return false;
  if (comment.createdAt <= previousVisit) return false;
  return !me || comment.author.username !== me;
}

/**
 * Full-tree find-in-thread: the ids of every matching comment in thread
 * order, INCLUDING ones inside collapsed subtrees (auto-collapsed AutoMod,
 * threads you folded). Pass the tree flattened with nothing collapsed; the
 * screen expands a hit's collapsed ancestors when you jump to it.
 */
export function findThreadMatchIds(
  allRows: VisibleComment[],
  query: string,
): string[] {
  return findThreadMatches(allRows, query).map(
    (i) => allRows[i].comment.id as string,
  );
}

/**
 * The ancestor ids of `id`, nearest parent first, following `parentId` links
 * through `byId` (ids missing from the map end the walk; cycles are cut).
 */
export function ancestorIds(
  id: string,
  byId: ReadonlyMap<string, { parentId?: string }>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let cursor = byId.get(id)?.parentId;
  while (cursor && !seen.has(cursor) && byId.has(cursor)) {
    out.push(cursor);
    seen.add(cursor);
    cursor = byId.get(cursor)?.parentId;
  }
  return out;
}

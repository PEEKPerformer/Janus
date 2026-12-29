import type { Post, Comment } from "../core/model";
import type { JanusId, SourceKind } from "../core/ids";
import { parseId } from "../core/ids";
import type { SourceAdapter } from "../core/adapter";
import type { Page } from "../core/pagination";
import {
  COMMENTS_CACHE,
  COMMENTS_TTL_MS,
  commentsCacheKey,
} from "../app/contentCaches";
import {
  cachedVerdict,
  judgedText,
  noteUnjudgeable,
  unjudgeableReason,
} from "../app/aiLens";
import { isPrefetchShed, type AiQueue } from "../app/aiLensQueue";
import { atPriority, budgetHealthy, budgetOrigin } from "../core/requestBudget";
import {
  noteAiVerdict,
  subjectFromComment,
  subjectFromPost,
  type AiStrikeSubject,
} from "../app/aiLensAutoMute";

/**
 * "Everywhere" prefetching: while the user browses the feed, judge what
 * they can see and what they're likely to open NEXT, so verdicts come from
 * cache the moment a card or thread appears. Two tiers per feed page:
 *
 * 1. Every text post's body is queued for judging at prefetch priority (2)
 *    as the page loads (inference only — the text is already in hand).
 * 2. The most-commented few threads get their comments fetched into the
 *    shared comments cache (which makes the thread itself open instantly,
 *    AI Lens aside) and their root comments queued at speculative priority
 *    (3) — behind every visible card, so a long backlog never delays the
 *    chips on page 2.
 *
 * Depth is engine-aware: on the Neural Engine (`fast()`), more threads and
 * EVERY fetched root; on the CPU fallbacks the old 4-thread × 6-root budget.
 * Network-aware too: tier-2 fetches go out at BACKGROUND priority in the
 * origin's request budget (paced; dropped first when it runs low), Reddit
 * gets at most {@link SOURCE_THREAD_CAP} threads per page (its rate limit is
 * the scarce one), and nothing is fetched while that origin's budget is
 * strained — a guess is never worth a 429 on what the user actually opens.
 * The queue's guardrails hold all of it in Low Power Mode, when the phone
 * runs hot, and in the background — and `isHeld` stops tier 2's comment
 * fetches then too (the queue only gates inference, not network). Taps and the open thread always jump
 * ahead, and leaving the feed sheds the backlog. Already-judged text never
 * re-queues (verdict-cache check up front).
 */

export interface PrefetchDeps {
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter;
  resolveSort: (adapter: SourceAdapter, communityId: string) => Promise<string>;
  queue: AiQueue;
  /**
   * Tags every job this prefetcher enqueues, so the owning screen can shed
   * only its own backlog (`queue.shedPrefetch(owner)`) when it unmounts.
   */
  owner?: object;
  isOffline?: () => boolean;
  modelSha?: string;
  now?: () => number;
  /** Threads whose comments are fetched + judged per page (overrides the
   * engine-aware default). */
  threadCap?: number;
  /** Root comments judged per prefetched thread (overrides the default). */
  rootsCap?: number;
  /** The fast path (Neural Engine) is active — read at each page. */
  fast?: () => boolean;
  /**
   * The lane is holding speculative work right now (Low Power Mode, a hot
   * phone, backgrounded). The comment-page FETCHES of tier 2 skip then too —
   * the queue only gates inference, and a 100-comment fetch per thread is
   * exactly the work Low Power asked us not to do.
   */
  isHeld?: () => boolean;
  /**
   * Per-source cap on tier-2 threads per page (default
   * {@link SOURCE_THREAD_CAP}; `{}` = only the depth cap applies).
   */
  sourceThreadCap?: Partial<Record<SourceKind, number>>;
  /**
   * May a speculative fetch spend this origin's request budget now?
   * Defaults to the shared budget registry's health check.
   */
  budgetOk?: (source: SourceKind, instance: string) => boolean;
}

/**
 * Reddit's rate limit is what the 2026-10 429s burned (a sparse-media feed
 * paged ~35 times in 35 s, each page queueing 6 comment fetches): it gets two
 * speculative threads per page. Lemmy instances keep the engine depth.
 */
export const SOURCE_THREAD_CAP: Partial<Record<SourceKind, number>> = {
  reddit: 2,
  // A thread comes whole, and the busiest run to megabytes.
  hn: 1,
};

/** Per-page prefetch depth: CPU engines keep the conservative budget. */
export const PREFETCH_DEPTH = {
  cpu: { threads: 4, roots: 6 },
  fast: { threads: 6, roots: Number.POSITIVE_INFINITY },
} as const;

export const MIN_BODY_CHARS = 180; // shorter text is refused by the detector anyway

/** Is there enough writing here for the detector? Pictures don't count. */
export function longEnoughToJudge(text: string | null | undefined): boolean {
  return judgedText(text ?? "").length >= MIN_BODY_CHARS;
}

export function createAiPrefetcher(deps: PrefetchDeps) {
  const seenPosts = new Set<string>();
  const seenThreads = new Set<string>();
  /**
   * `onShed` forgets the item so a later page render re-enqueues it — a
   * shed job was never judged, and leaving it "seen" would strand the row
   * on "judging…". A genuinely failed check stays seen (no retry storm).
   */
  const enqueue = (
    text: string,
    priority: 2 | 3,
    onShed: () => void,
    subject: AiStrikeSubject | null = null,
  ) => {
    if (!longEnoughToJudge(text)) return;
    const hit = cachedVerdict(text, deps.modelSha);
    if (hit) {
      // Background judging feeds auto-mute strikes too (opt-in; a no-op
      // unless the verdict is strike-grade).
      noteAiVerdict(subject, hit);
      return;
    }
    if (unjudgeableReason(text, deps.modelSha)) return;
    deps.queue.run(text, priority, deps.owner).then(
      (r) => {
        // Too short for the detector (~180–250 chars can be < 48 tokens):
        // remembered, so the row stops showing "judging…".
        if (r?.kind === "too-short")
          noteUnjudgeable(text, deps.modelSha, "too-short");
        else if (r?.kind === "verdict") noteAiVerdict(subject, r.verdict);
      },
      (e: unknown) => {
        if (isPrefetchShed(e)) onShed();
        // A failed check: speculative, so no retry this session — but it's
        // remembered so the row doesn't read "judging…" forever.
        else noteUnjudgeable(text, deps.modelSha, "failed");
      },
    );
  };

  return async function prefetchPage(posts: Post[]): Promise<void> {
    const depth = deps.fast?.() ? PREFETCH_DEPTH.fast : PREFETCH_DEPTH.cpu;
    // Tier 1: post bodies — free of network, queue them all.
    for (const post of posts) {
      if (seenPosts.has(post.id)) continue;
      seenPosts.add(post.id);
      enqueue(
        post.body?.text?.trim() ?? "",
        2,
        () => seenPosts.delete(post.id),
        subjectFromPost(post),
      );
    }

    // Tier 2: comments for the threads most likely to be opened.
    if (deps.isOffline?.() || deps.isHeld?.()) return;
    const cap = deps.threadCap ?? depth.threads;
    const sourceCaps = deps.sourceThreadCap ?? SOURCE_THREAD_CAP;
    const budgetOk =
      deps.budgetOk ??
      ((source: SourceKind, instance: string) =>
        budgetHealthy(budgetOrigin(source, instance)));
    const perSource = new Map<string, number>();
    const candidates: Post[] = [];
    for (const p of posts
      .filter((p) => !seenThreads.has(p.id) && (p.commentCount ?? 0) > 0)
      .sort((a, b) => (b.commentCount ?? 0) - (a.commentCount ?? 0))) {
      if (candidates.length >= cap) break;
      const n = perSource.get(p.source) ?? 0;
      const sourceCap = sourceCaps[p.source];
      if (sourceCap !== undefined && n >= sourceCap) continue;
      perSource.set(p.source, n + 1);
      candidates.push(p);
    }
    for (const post of candidates) {
      // Conditions can change mid-page (Low Power switched on): stop fetching.
      if (deps.isHeld?.() || deps.isOffline?.()) return;
      seenThreads.add(post.id);
      try {
        const parts = parseId(post.id as JanusId);
        const source = parts.source as SourceKind;
        const adapter = deps.adapterForEntity({
          source,
          instance: parts.instance,
        });
        const sort = await deps.resolveSort(adapter, post.community.id);
        const key = commentsCacheKey(post.source, post.id, sort);
        const now = deps.now?.() ?? Date.now();
        // Cache-first: a fresh page (recent visit, plane-mode pack) costs
        // nothing; otherwise one polite fetch that ALSO warms thread-open.
        const hit = COMMENTS_CACHE.read<Page<Comment>>(
          key,
          now,
          COMMENTS_TTL_MS,
        );
        let items = hit?.value.items;
        if (!items) {
          // A strained budget: skip, un-seen — a later page retries it.
          if (!budgetOk(source, parts.instance)) {
            seenThreads.delete(post.id);
            continue;
          }
          // No limit of its own: this is the page the thread will open with,
          // so it asks for as many comments as the thread does.
          const page = await atPriority(adapter, "background").getComments(
            post.id as JanusId,
            { sort: sort || undefined },
          );
          COMMENTS_CACHE.write(key, page, now);
          items = page.items;
        }
        const roots = items
          .filter((c) => !c.parentId)
          .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
          .slice(0, deps.rootsCap ?? depth.roots);
        for (const c of roots)
          enqueue(
            c.body?.text?.trim() ?? "",
            3,
            () => seenThreads.delete(post.id),
            subjectFromComment(c, post.community),
          );
      } catch {
        /* speculative — a failed thread prefetch costs nothing */
      }
    }
  };
}

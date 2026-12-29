import type { Comment } from "../core/model";
import { judgedText, type AiLensResult } from "../app/aiLens";
import { isAiJobCancelled } from "../app/aiLensQueue";

/**
 * Judge a thread's comments with AI Lens — the scan pill's deliberate tap
 * and the automatic pass when a thread opens. Already-judged and empty
 * comments never spend budget. Pure orchestration over an injected `check`,
 * so the whole flow tests without a model.
 *
 * Budget: on the CPU engines a pass is capped (the policy's scan/auto caps);
 * on the Neural Engine the cap is unlimited and a pass covers the whole
 * thread. The cap may be a function — it's re-read every step, so a pass that
 * started before the engine was known picks up the fast path mid-thread.
 *
 * Order: `order()` (when given) is re-read before every pick, so the pass
 * follows the reader — the hook feeds it the rows on screen first, then the
 * ones just past them, then everything else; comments loaded mid-pass ("load
 * more") join automatically. Without it, roots by score then replies.
 *
 * Lookahead: with `lookahead > 1`, that many checks are kept in flight. The
 * queue still runs one inference at a time, but there's always a next
 * comment of THIS thread waiting at its priority, so lower-priority feed
 * prefetch can't slip in between every two comments.
 */

export const THREAD_SCAN_CAP = 30;

export interface ThreadScanProgress {
  done: number;
  total: number;
}

export interface ThreadScanSummary {
  judged: number;
  /** Refused by the detector (too short to judge fairly). */
  tooShort: number;
  failed: number;
  cancelled: boolean;
}

export interface ThreadScanDeps {
  check: (text: string) => Promise<AiLensResult>;
  onVerdict: (commentId: string, result: AiLensResult) => void;
  /** True for comments that already carry a verdict (skipped, no budget). */
  alreadyJudged: (commentId: string) => boolean;
  /** Max comments this pass judges; Infinity = the whole thread. */
  cap?: number | (() => number);
  /** Live scan order (re-read every pick); defaults to {@link scanCandidates}. */
  order?: () => Comment[];
  /** Checks kept in flight at once (default 1 — strictly sequential). */
  lookahead?: number;
  shouldStop?: () => boolean;
  onProgress?: (p: ThreadScanProgress) => void;
  /** Breather between inferences (legacy; the queue paces CPU engines now). */
  paceMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Something to judge: a comment that is only a picture has no words. */
const usable = (c: Comment) => judgedText(c.body.text ?? "").length > 0;

/** The default scan order: roots by score desc, then replies by score desc. */
export function scanCandidates(comments: Comment[], cap = THREAD_SCAN_CAP) {
  const ok = comments.filter(usable);
  const byScore = (a: Comment, b: Comment) => (b.score ?? 0) - (a.score ?? 0);
  const roots = ok.filter((c) => !c.parentId).sort(byScore);
  const replies = ok.filter((c) => !!c.parentId).sort(byScore);
  return [...roots, ...replies].slice(0, cap);
}

/**
 * Reader-first order: the rows from the first one on screen downward (what
 * you're reading and about to read), then the rows above it nearest-first,
 * then anything loaded but not displayed (collapsed branches) by score.
 */
export function visibleFirstOrder(
  displayed: Comment[],
  anchorIndex: number,
  all: Comment[],
): Comment[] {
  const a = Math.max(0, Math.min(anchorIndex, displayed.length));
  const below = displayed.slice(a);
  const above = displayed.slice(0, a).reverse();
  const shown = new Set(displayed.map((c) => c.id));
  const rest = scanCandidates(
    all.filter((c) => !shown.has(c.id)),
    Number.MAX_SAFE_INTEGER,
  );
  return [...below, ...above, ...rest];
}

export async function scanThreadComments(
  comments: Comment[],
  deps: ThreadScanDeps,
): Promise<ThreadScanSummary> {
  const capOf = () => {
    const c = typeof deps.cap === "function" ? deps.cap() : deps.cap;
    return c ?? THREAD_SCAN_CAP;
  };
  const lookahead = Math.max(1, deps.lookahead ?? 1);
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempted = new Set<string>();
  const summary: ThreadScanSummary = {
    judged: 0,
    tooShort: 0,
    failed: 0,
    cancelled: false,
  };
  let started = 0;
  let done = 0;
  let total = 0;

  // Judged comments are filtered BEFORE the cap, so each pass judges the
  // next cap-sized batch — repeat scans dig deeper instead of re-treading.
  const remaining = () =>
    (
      deps.order?.() ?? scanCandidates(comments, Number.MAX_SAFE_INTEGER)
    ).filter(
      (c) => usable(c) && !attempted.has(c.id) && !deps.alreadyJudged(c.id),
    );
  const pick = (): Comment | undefined => {
    const budget = capOf() - started;
    if (budget <= 0) return undefined;
    const pool = remaining();
    total = started + Math.min(pool.length, budget);
    return pool[0];
  };

  const inflight = new Set<Promise<void>>();
  const launch = (comment: Comment) => {
    attempted.add(comment.id);
    started++;
    const p = deps
      .check(comment.body.text ?? "")
      .then(
        (result) => {
          deps.onVerdict(comment.id, result);
          if (result.kind === "verdict") summary.judged++;
          else summary.tooShort++;
        },
        (e: unknown) => {
          if (isAiJobCancelled(e)) summary.cancelled = true;
          else summary.failed++;
        },
      )
      .finally(() => {
        done++;
        inflight.delete(p);
      });
    inflight.add(p);
  };

  for (;;) {
    if (deps.shouldStop?.()) {
      summary.cancelled = true;
      break;
    }
    if (summary.cancelled) break;
    let next = inflight.size < lookahead ? pick() : undefined;
    if (next && deps.paceMs && started > 0) {
      await sleep(deps.paceMs);
      if (deps.shouldStop?.()) {
        summary.cancelled = true;
        break;
      }
      next = pick(); // the order may have moved during the breather
    }
    if (next) {
      deps.onProgress?.({ done, total });
      launch(next);
      continue;
    }
    if (!inflight.size) break;
    await Promise.race(inflight);
  }
  // Let anything still in flight settle so the summary is complete (a
  // stopped pass doesn't wait on queued work it no longer wants — the hook
  // cancels those jobs in the queue, which rejects them promptly).
  await Promise.allSettled([...inflight]);
  deps.onProgress?.({ done, total: Math.max(total, done) });
  return summary;
}

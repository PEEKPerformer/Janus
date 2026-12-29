import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import type { Comment, Post } from "../../../core/model";
import type { VisibleComment } from "../../../core/comment-tree";
import { aiLensStatus } from "../../../app/aiLensService";
import { aiQueue, isAiJobCancelled } from "../../../app/aiLensQueue";
import {
  aiLensFastPath,
  type PauseReason,
} from "../../../app/aiLensConditions";
import {
  cachedVerdict,
  judgedText,
  noteVerdictItem,
  verdictSummary,
  type AiLensResult,
  type AiVerdict,
} from "../../../app/aiLens";
import { getAiLensPolicy, scanLimitFor } from "../../../app/aiLensPolicy";
import {
  noteAiVerdict,
  strikeNoteFor,
  strikeNoteText,
  subjectFromComment,
  subjectFromPost,
} from "../../../app/aiLensAutoMute";
import { getPangramState } from "../../../app/pangramModel";
import { track } from "../../../app/analytics";
import { confidenceBucket } from "../../aiLensAnalytics";
import {
  scanThreadComments,
  visibleFirstOrder,
  type ThreadScanProgress,
} from "../../threadAiScan";
import { showToast } from "../../components/Toast";

/** A per-comment AI Lens note: a status line (manual) or a micro chip (auto). */
export interface AiNote {
  text: string;
  chip: boolean;
}

/** The thread-level AI Lens line in the comments toolbar. */
export interface ThreadAiSummary {
  /** Comments with a verdict (cache-hydrated or judged this visit). */
  judged: number;
  /** …of which the verdict is any AI level (lightly / assisted / written). */
  likelyAi: number;
  /** Comments with text (the judgeable universe, loaded so far). */
  total: number;
  /** A pass is running right now (progress for this pass). */
  scanning: ThreadScanProgress | null;
  /** The pass is user-started (shows Stop), not the automatic one. */
  manual: boolean;
  /** The queue is holding automatic work (Low Power, hot, background). */
  paused: PauseReason | null;
}

/** Verdicts produced during a pass land in React state at most this often:
 * one re-render per ~5 checks instead of one per 60 ms check. */
const FLUSH_MS = 300;

/**
 * AI Lens — on-device "was this written by AI?" verdicts (Open Pangram).
 * Inference is local, so this works offline too; the actions only appear
 * once the user has installed the model in Settings → AI Lens. The user's
 * policy ladder (label/dim/collapse/hide per level) decides what a verdict
 * does to the row — the detector itself only ever labels.
 *
 * Automatic coverage on the Neural Engine is the WHOLE thread: every
 * comment, rows on screen first (`displayed()` + `anchorIndex()` from the
 * list), then the rest, and comments loaded later ("load more") join in.
 * On the CPU fallbacks the per-visit cap still applies. All of it is owned
 * by this screen: leaving cancels the queued work.
 */
export function useThreadAiLens({
  post,
  allComments,
  loaded,
  displayed,
  anchorIndex,
}: {
  post: Post;
  allComments: Comment[];
  /** Comments have arrived (the automatic thread scan waits for this). */
  loaded: boolean;
  /** The rows as displayed, top to bottom (for reader-first ordering). */
  displayed?: () => VisibleComment[];
  /** Index of the first row on screen (-1 while the post header shows). */
  anchorIndex?: () => number;
}) {
  const aiLensOn = aiLensStatus() === "ready";
  // Read per render (it's a synchronous MMKV read), but keep one object
  // identity while the policy is unchanged so memoized rows stay put.
  const policyNow = getAiLensPolicy();
  const policyKey = JSON.stringify(policyNow);
  const aiPolicy = useMemo(() => policyNow, [policyKey]);
  const aiSha = getPangramState().sha;
  const [verdicts, setVerdicts] = useState<Map<string, AiVerdict>>(new Map());
  const [notes, setNotes] = useState<Map<string, AiNote>>(new Map());
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState<ThreadScanProgress | null>(null);
  const [scanManual, setScanManual] = useState(false);
  const [paused, setPaused] = useState<PauseReason | null>(null);
  const stopRef = useRef(false);
  const verdictsRef = useRef(verdicts);
  verdictsRef.current = verdicts;
  const allRef = useRef(allComments);
  allRef.current = allComments;
  const displayedRef = useRef(displayed);
  displayedRef.current = displayed;
  const anchorRef = useRef(anchorIndex);
  anchorRef.current = anchorIndex;
  // Identity tokens for this screen's jobs in the shared queue: one for
  // single checks (taps, the post body), one for passes — stopping a pass
  // must not cancel a tap that's waiting on its answer.
  const [owner] = useState(() => ({}));
  const [scanOwner] = useState(() => ({}));
  const mountedRef = useRef(true);
  // Too-short refusals have no verdict to store; remember them so a later
  // pass (load more, re-scan) doesn't spend a check on them again.
  const tooShortRef = useRef(new Set<string>());

  // Leaving the screen stops the pass and drops everything still queued.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRef.current = true;
      aiQueue.cancel(owner);
      aiQueue.cancel(scanOwner);
    };
  }, [owner, scanOwner]);

  // Mirror the queue's hold state, so the toolbar can say "paused".
  useEffect(() => {
    if (!aiLensOn) return undefined;
    const sync = () => setPaused(aiQueue.status().paused);
    sync();
    return aiQueue.subscribe(sync);
  }, [aiLensOn]);

  // Hydrate verdicts judged elsewhere (earlier visits, feed prefetch, pack-
  // time scans) from the persistent cache — judged threads light up free.
  useEffect(() => {
    if (!aiLensOn) return;
    setVerdicts((prev) => {
      let next: Map<string, AiVerdict> | null = null;
      for (const c of allComments) {
        if (prev.has(c.id)) continue;
        const text = c.body.text ?? "";
        if (!text) continue;
        const hit = cachedVerdict(text, aiSha);
        if (hit) (next ??= new Map(prev)).set(c.id, hit);
      }
      return next ?? prev;
    });
  }, [aiLensOn, aiSha, allComments]);

  // Auto-mute strikes (opt-in): cache-hydrated verdicts count like fresh
  // ones. The ledger is idempotent and drops non-strike-grade verdicts first.
  const autoMuteOn = aiLensOn && aiPolicy.autoMute.enabled;
  useEffect(() => {
    if (!autoMuteOn) return;
    for (const c of allComments) {
      const v = verdicts.get(c.id);
      if (v) noteAiVerdict(subjectFromComment(c), v);
    }
  }, [autoMuteOn, verdicts, allComments]);

  // All-time stats: a verdict judged this session is counted by kind,
  // source and community once it's seen on its comment. Free (no hashing)
  // unless a fresh verdict is waiting for its context.
  const threadCommunity = post.community;
  useEffect(() => {
    if (!aiLensOn) return;
    for (const c of allComments)
      if (verdicts.has(c.id))
        noteVerdictItem(c.body?.text, {
          id: c.id,
          community: c.context?.community ?? threadCommunity,
        });
  }, [aiLensOn, verdicts, allComments, threadCommunity]);

  /** Record a fresh verdict as a possible strike; returns the strike line
   * ("Strike 1 of 2 toward auto-mute") when this item counts. */
  const noteStrike = useCallback(
    (id: string, verdict: AiVerdict): string | null => {
      if (!getAiLensPolicy().autoMute.enabled) return null;
      const c = id === post.id ? null : allRef.current.find((x) => x.id === id);
      const subject =
        id === post.id
          ? subjectFromPost(post)
          : c
            ? subjectFromComment(c)
            : null;
      if (!subject) return null;
      noteAiVerdict(subject, verdict);
      const n = strikeNoteFor(id, subject.author);
      return n ? strikeNoteText(n) : null;
    },
    [post],
  );

  // Batched landing for pass results: verdicts accumulate here and flush
  // to state together (alreadyJudged consults both).
  const pendingRef = useRef(new Map<string, AiVerdict>());
  const pendingNotesRef = useRef(new Map<string, AiNote | null>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    if (!mountedRef.current) return;
    const vs = pendingRef.current;
    const ns = pendingNotesRef.current;
    pendingRef.current = new Map();
    pendingNotesRef.current = new Map();
    if (vs.size)
      setVerdicts((m) => {
        const next = new Map(m);
        vs.forEach((v, id) => next.set(id, v));
        return next;
      });
    if (ns.size)
      setNotes((m) => {
        const next = new Map(m);
        ns.forEach((n, id) => (n ? next.set(id, n) : next.delete(id)));
        return next;
      });
  }, []);
  useEffect(
    () => () => {
      if (flushTimer.current) clearTimeout(flushTimer.current);
    },
    [],
  );
  const scheduleFlush = useCallback(() => {
    if (!flushTimer.current) flushTimer.current = setTimeout(flush, FLUSH_MS);
  }, [flush]);

  const tracked = useRef(new Set<string>());
  // announce=true is the manual path: the user asked a question, so they
  // always get a written answer — including "likely human-written". Passes
  // stay chip-only and land in batches; nothing is announced per item.
  const recordResult = useCallback(
    (id: string, res: AiLensResult, announce = false) => {
      if (res.kind === "verdict") {
        const verdict = res.verdict;
        // Emit once per (id, session), so re-renders and cache re-reads
        // don't inflate counts.
        if (!tracked.current.has(id) && !verdictsRef.current.has(id)) {
          tracked.current.add(id);
          track("ai_verdict", {
            index: verdict.index,
            confidence_bucket: confidenceBucket(verdict),
            trigger: announce ? "manual" : "auto",
            surface: id === post.id ? "post" : "comment",
          });
        }
        pendingRef.current.set(id, verdict);
        const strike = noteStrike(id, verdict);
        pendingNotesRef.current.set(
          id,
          announce
            ? {
                text: strike
                  ? `${verdictSummary(verdict)} · ${strike}`
                  : verdictSummary(verdict),
                chip: false,
              }
            : null,
        );
      } else {
        tooShortRef.current.add(id);
        // Surface too-short for automatic passes too (not just manual
        // checks), so a judged-but-unjudgeable comment isn't mistaken for an
        // unchecked one — gated by the "flag non-AI outcomes" toggle.
        if (announce)
          pendingNotesRef.current.set(id, {
            text: "Too short to judge fairly",
            chip: false,
          });
        else if (getAiLensPolicy().showHuman)
          pendingNotesRef.current.set(id, { text: "too short", chip: true });
      }
      if (announce) flush();
      else scheduleFlush();
    },
    [post.id, flush, scheduleFlush, noteStrike],
  );

  const checkComment = useCallback(
    (c: Comment) => {
      const text = c.body.text ?? "";
      setNotes((m) => new Map(m).set(c.id, { text: "Checking…", chip: false }));
      void aiQueue
        .run(text, 0, owner)
        .then((res) => recordResult(c.id, res, true))
        .catch((e) => {
          if (isAiJobCancelled(e) || !mountedRef.current) return;
          setNotes((m) => {
            const next = new Map(m);
            next.delete(c.id);
            return next;
          });
          Alert.alert(
            "AI Lens",
            e instanceof Error ? e.message : "Couldn't run the check.",
          );
        });
    },
    [recordResult, owner],
  );

  const showDetail = useCallback((c: Comment) => {
    const v = verdictsRef.current.get(c.id) ?? pendingRef.current.get(c.id);
    if (!v) return;
    // Auto-mute transparency: say when this comment counted as a strike.
    const n = strikeNoteFor(c.id, c.author);
    const strike = n
      ? `\n\n${strikeNoteText(n)}. Auto-mute is Janus-only; review or undo it in Settings → AI Lens → Auto-muted.`
      : "";
    Alert.alert(
      "AI Lens",
      `${verdictSummary(v)}\n\nJudged on-device by Open Pangram across ${v.windows} window${v.windows === 1 ? "" : "s"}. Detectors make mistakes — treat this as a signal, not proof.${strike}`,
    );
  }, []);

  const reveal = useCallback((c: Comment) => {
    setRevealed((s) => (s.has(c.id) ? s : new Set(s).add(c.id)));
  }, []);

  // One pass over the thread. quiet=true is the automatic path: no toast,
  // errors swallowed. TAPPING while a pass runs stops it; an automatic call
  // never toggles (a policy change mustn't stop the user's manual scan).
  const scanningRef = useRef(false);
  // The user stopped a pass on this thread: automatic passes (comments
  // arriving via load-more / live refresh) stay stopped until they start one.
  const userStoppedRef = useRef(false);
  const startThreadScan = useCallback(
    async (quiet = false) => {
      if (scanningRef.current) {
        if (quiet) return;
        userStoppedRef.current = true;
        stopRef.current = true;
        aiQueue.cancel(scanOwner);
        return;
      }
      if (quiet && userStoppedRef.current) return;
      if (!quiet) userStoppedRef.current = false;
      scanningRef.current = true;
      stopRef.current = false;
      setScanManual(!quiet);
      setScanning({ done: 0, total: 0 });
      try {
        const summary = await scanThreadComments(allRef.current, {
          // Passes run at "auto" priority — manual or not, a 100-comment pass
          // must not starve the single taps queued behind it.
          check: (text) => aiQueue.run(text, 1, scanOwner),
          alreadyJudged: (id) =>
            verdictsRef.current.has(id) ||
            pendingRef.current.has(id) ||
            tooShortRef.current.has(id),
          onVerdict: recordResult,
          shouldStop: () => stopRef.current,
          onProgress: (p) => {
            if (mountedRef.current) setScanning(p);
          },
          // Re-read every step: the engine may become known mid-pass, and
          // the reader may scroll — the pass follows them.
          cap: () => scanLimitFor(getAiLensPolicy(), aiLensFastPath(), quiet),
          order: () => {
            const rows = displayedRef.current?.();
            if (!rows) return allRef.current;
            const shown = rows.filter((r) => !r.loadMore).map((r) => r.comment);
            const anchor = Math.max(0, anchorRef.current?.() ?? 0);
            return visibleFirstOrder(shown, anchor, allRef.current);
          },
          // Keep the next comment of THIS thread waiting in the queue, so
          // feed prefetch can't interleave between every two comments.
          lookahead: 2,
        });
        flush();
        if (!quiet && mountedRef.current)
          showToast({
            message: summary.cancelled
              ? `AI Lens: stopped after ${summary.judged}`
              : `AI Lens: ${summary.judged} judged`,
            icon: "scan-outline",
          });
      } catch (e) {
        if (!quiet && mountedRef.current)
          Alert.alert(
            "AI Lens",
            e instanceof Error ? e.message : "Scan couldn't run.",
          );
      } finally {
        scanningRef.current = false;
        if (mountedRef.current) setScanning(null);
      }
    },
    [recordResult, scanOwner, flush],
  );
  const stopScan = useCallback(() => {
    userStoppedRef.current = true;
    stopRef.current = true;
    aiQueue.cancel(scanOwner);
  }, [scanOwner]);

  // Seeded from the cache so a judged post stays judged across revisits.
  const [postVerdict, setPostVerdict] = useState<string | null>(() => {
    if (!aiLensOn) return null;
    const text = post.body.text ?? "";
    const hit = text ? cachedVerdict(text, aiSha) : null;
    if (!hit) return null;
    const n = strikeNoteFor(post.id, post.author);
    return n
      ? `${verdictSummary(hit)} · ${strikeNoteText(n)}`
      : verdictSummary(hit);
  });
  const checkPost = useCallback(
    (quiet = false) => {
      const text = post.body.text ?? "";
      setPostVerdict("Checking…");
      void aiQueue
        .run(text, quiet ? 1 : 0, owner)
        .then((res) => {
          if (res.kind === "verdict") {
            noteVerdictItem(text, { id: post.id, community: post.community });
            // Post bodies never reached `ai_verdict` before (this path
            // bypasses recordResult), so PostHog showed comments only.
            if (!tracked.current.has(post.id)) {
              tracked.current.add(post.id);
              track("ai_verdict", {
                index: res.verdict.index,
                confidence_bucket: confidenceBucket(res.verdict),
                trigger: quiet ? "auto" : "manual",
                surface: "post",
              });
            }
          }
          if (!mountedRef.current) return;
          if (res.kind === "too-short") {
            setPostVerdict(quiet ? null : "Too short to judge fairly");
            return;
          }
          const strike = noteStrike(post.id, res.verdict);
          setPostVerdict(
            strike
              ? `${verdictSummary(res.verdict)} · ${strike}`
              : verdictSummary(res.verdict),
          );
        })
        .catch((e) => {
          if (!mountedRef.current) return;
          setPostVerdict(null);
          if (!quiet && !isAiJobCancelled(e))
            Alert.alert(
              "AI Lens",
              e instanceof Error ? e.message : "Couldn't run the check.",
            );
        });
    },
    [post.body.text, post.id, post.community, owner, noteStrike],
  );

  // Automatic judging, per the user's setting: "posts" judges the post body
  // on open; "threads"/"ahead" also judge the comments once they land.
  const autoPostRan = useRef<string | null>(null);
  useEffect(() => {
    if (!aiLensOn || aiPolicy.auto === "off") return;
    if (autoPostRan.current === post.id) return;
    if (!(post.body.text ?? "").trim()) return;
    autoPostRan.current = post.id;
    checkPost(true);
  }, [aiLensOn, aiPolicy.auto, post.id, post.body.text, checkPost]);

  const autoComments =
    aiLensOn && (aiPolicy.auto === "threads" || aiPolicy.auto === "ahead");
  const autoScanRan = useRef<string | null>(null);
  useEffect(() => {
    if (!autoComments || !loaded) return;
    if (autoScanRan.current === post.id) return;
    autoScanRan.current = post.id;
    userStoppedRef.current = false; // a new thread starts unstopped
    void startThreadScan(true);
  }, [autoComments, loaded, post.id, startThreadScan]);

  // Fast path: comments that arrive later (load more, live refresh, a new
  // sort) are judged too. The pass only picks unjudged comments, so this is
  // a no-op when nothing new landed. CPU engines keep one capped pass/visit.
  const commentCount = allComments.length;
  useEffect(() => {
    if (!autoComments || !loaded || autoScanRan.current !== post.id) return;
    if (scanningRef.current || !aiLensFastPath()) return;
    void startThreadScan(true);
  }, [autoComments, loaded, commentCount, post.id, startThreadScan]);

  // The toolbar's thread-level line.
  const aiSummary = useMemo<ThreadAiSummary | null>(() => {
    if (!aiLensOn) return null;
    let judged = 0;
    let likelyAi = 0;
    let total = 0;
    for (const c of allComments) {
      if (!judgedText(c.body.text ?? "")) continue;
      total++;
      const v = verdicts.get(c.id);
      if (!v) continue;
      judged++;
      if (v.index >= 1) likelyAi++;
    }
    return { judged, likelyAi, total, scanning, manual: scanManual, paused };
  }, [aiLensOn, allComments, verdicts, scanning, scanManual, paused]);

  return {
    aiLensOn,
    aiPolicy,
    verdicts,
    notes,
    revealed,
    reveal,
    scanning,
    aiSummary,
    startThreadScan,
    stopScan,
    checkComment,
    showDetail,
    postVerdict,
    checkPost,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import type { Comment, Post } from "../../../core/model";
import { aiLensStatus } from "../../../app/aiLensService";
import { aiQueue } from "../../../app/aiLensQueue";
import {
  cachedVerdict,
  verdictSummary,
  type AiLensResult,
  type AiVerdict,
} from "../../../app/aiLens";
import { getAiLensPolicy } from "../../../app/aiLensPolicy";
import { getPangramState } from "../../../app/pangramModel";
import { track } from "../../../app/analytics";
import { confidenceBucket } from "../../aiLensAnalytics";
import {
  scanThreadComments,
  type ThreadScanProgress,
} from "../../threadAiScan";
import { showToast } from "../../components/Toast";

/** A per-comment AI Lens note: a status line (manual) or a micro chip (auto). */
export interface AiNote {
  text: string;
  chip: boolean;
}

/**
 * AI Lens — on-device "was this written by AI?" verdicts (Open Pangram).
 * Inference is local, so this works offline too; the actions only appear
 * once the user has installed the model in Settings → AI Lens. The user's
 * policy ladder (label/dim/collapse/hide per level) decides what a verdict
 * does to the row — the detector itself only ever labels.
 */
export function useThreadAiLens({
  post,
  allComments,
  loaded,
}: {
  post: Post;
  allComments: Comment[];
  /** Comments have arrived (the automatic thread scan waits for this). */
  loaded: boolean;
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
  const stopRef = useRef(false);
  const verdictsRef = useRef(verdicts);
  verdictsRef.current = verdicts;
  const allRef = useRef(allComments);
  allRef.current = allComments;

  // Hydrate verdicts judged elsewhere (earlier visits, pack-time scans) from
  // the persistent cache, so judged threads light up without re-inference.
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

  // announce=true is the manual path: the user asked a question, so they
  // always get a written answer — including "likely human-written", which
  // deliberately has no chip. Scans stay chip-only (humans unmarked).
  const recordResult = useCallback(
    (id: string, res: AiLensResult, announce = false) => {
      if (res.kind === "verdict") {
        const verdict = res.verdict;
        setVerdicts((m) => {
          // Emit once per (id, session) — the first time this thread surfaces
          // a verdict — so re-renders and cache re-reads don't inflate counts.
          if (!m.has(id))
            track("ai_verdict", {
              index: verdict.index,
              confidence_bucket: confidenceBucket(verdict),
              trigger: announce ? "manual" : "auto",
              surface: id === post.id ? "post" : "comment",
            });
          return new Map(m).set(id, verdict);
        });
        setNotes((m) => {
          const next = new Map(m);
          if (announce)
            next.set(id, { text: verdictSummary(res.verdict), chip: false });
          else next.delete(id);
          return next;
        });
      } else {
        // Surface too-short for auto-scans too (not just manual checks), so a
        // judged-but-unjudgeable comment isn't mistaken for an unchecked one —
        // gated by the "flag non-AI outcomes" toggle. Automatic notes are a
        // quiet micro chip (T26); a manual check always answers in a line.
        setNotes((m) => {
          if (announce)
            return new Map(m).set(id, {
              text: "Too short to judge fairly",
              chip: false,
            });
          return getAiLensPolicy().showHuman
            ? new Map(m).set(id, { text: "Too short", chip: true })
            : m;
        });
      }
    },
    [post.id],
  );

  const checkComment = useCallback(
    (c: Comment) => {
      const text = c.body.text ?? "";
      setNotes((m) => new Map(m).set(c.id, { text: "Checking…", chip: false }));
      void aiQueue
        .run(text, 0)
        .then((res) => recordResult(c.id, res, true))
        .catch((e) => {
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
    [recordResult],
  );

  const showDetail = useCallback((c: Comment) => {
    const v = verdictsRef.current.get(c.id);
    if (!v) return;
    Alert.alert(
      "AI Lens",
      `${verdictSummary(v)}\n\nJudged on-device by Open Pangram across ${v.windows} window${v.windows === 1 ? "" : "s"}. Detectors make mistakes — treat this as a signal, not proof.`,
    );
  }, []);

  const reveal = useCallback((c: Comment) => {
    setRevealed((s) => (s.has(c.id) ? s : new Set(s).add(c.id)));
  }, []);

  // One deliberate tap judges the thread's highest-leverage comments (roots
  // first, capped); tapping again stops, and the NEXT tap digs into the next
  // batch (judged comments spend no budget). quiet=true is the automatic
  // path: same scan, no toast, errors swallowed.
  const scanningRef = useRef(false);
  const startThreadScan = useCallback(
    async (quiet = false) => {
      if (scanningRef.current) {
        stopRef.current = true;
        return;
      }
      scanningRef.current = true;
      stopRef.current = false;
      setScanning({ done: 0, total: 0 });
      const policy = getAiLensPolicy();
      try {
        const summary = await scanThreadComments(allRef.current, {
          check: (text) => aiQueue.run(text, 1),
          alreadyJudged: (id) => verdictsRef.current.has(id),
          onVerdict: recordResult,
          shouldStop: () => stopRef.current,
          onProgress: setScanning,
          // Automatic scans run unasked, so they take a lighter touch:
          // a smaller batch per visit, with breathers between inferences.
          cap: quiet ? policy.autoCap : policy.scanCap,
          paceMs: quiet ? 250 : undefined,
        });
        if (!quiet)
          showToast({
            message: summary.cancelled
              ? `AI Lens: stopped after ${summary.judged}`
              : `AI Lens: ${summary.judged} judged`,
            icon: "scan-outline",
          });
      } catch (e) {
        if (!quiet)
          Alert.alert(
            "AI Lens",
            e instanceof Error ? e.message : "Scan couldn't run.",
          );
      } finally {
        scanningRef.current = false;
        setScanning(null);
      }
    },
    [recordResult],
  );
  const stopScan = useCallback(() => {
    stopRef.current = true;
  }, []);

  // Seeded from the cache so a judged post stays judged across revisits.
  const [postVerdict, setPostVerdict] = useState<string | null>(() => {
    if (!aiLensOn) return null;
    const text = post.body.text ?? "";
    const hit = text ? cachedVerdict(text, aiSha) : null;
    return hit ? verdictSummary(hit) : null;
  });
  const checkPost = useCallback(
    (quiet = false) => {
      const text = post.body.text ?? "";
      setPostVerdict("Checking…");
      void aiQueue
        .run(text, quiet ? 1 : 0)
        .then((res) =>
          setPostVerdict(
            res.kind === "too-short"
              ? quiet
                ? null
                : "Too short to judge fairly"
              : verdictSummary(res.verdict),
          ),
        )
        .catch((e) => {
          setPostVerdict(null);
          if (!quiet)
            Alert.alert(
              "AI Lens",
              e instanceof Error ? e.message : "Couldn't run the check.",
            );
        });
    },
    [post.body.text],
  );

  // Automatic judging, per the user's setting: "posts" judges the post body
  // on open; "threads" also runs the comment scan once comments land. The
  // verdict cache makes revisits free — but it stays strictly opt-in.
  const autoPostRan = useRef<string | null>(null);
  useEffect(() => {
    if (!aiLensOn || aiPolicy.auto === "off") return;
    if (autoPostRan.current === post.id) return;
    if (!(post.body.text ?? "").trim()) return;
    autoPostRan.current = post.id;
    checkPost(true);
  }, [aiLensOn, aiPolicy.auto, post.id, post.body.text, checkPost]);

  const autoScanRan = useRef<string | null>(null);
  useEffect(() => {
    if (!aiLensOn || (aiPolicy.auto !== "threads" && aiPolicy.auto !== "ahead"))
      return;
    if (!loaded || autoScanRan.current === post.id) return;
    autoScanRan.current = post.id;
    void startThreadScan(true);
  }, [aiLensOn, aiPolicy.auto, loaded, post.id, startThreadScan]);

  return {
    aiLensOn,
    aiPolicy,
    verdicts,
    notes,
    revealed,
    reveal,
    scanning,
    startThreadScan,
    stopScan,
    checkComment,
    showDetail,
    postVerdict,
    checkPost,
  };
}

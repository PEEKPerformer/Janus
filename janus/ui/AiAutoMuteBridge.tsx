import { useCallback, useEffect, useRef } from "react";

import {
  markApplied,
  ownKeysFor,
  pendingAutoMutes,
  reconcileAutoMutes,
  setAutoMuteContext,
  subscribeAutoMute,
  type AutoMuteRecord,
} from "../app/aiLensAutoMute";
import { track } from "../app/analytics";
import { useOptionalAdapters } from "./AdapterContext";
import { useSettings } from "./SettingsContext";
import { showToast } from "./components/Toast";
import { isUserMuted } from "./postFilters";
import { autoMuteName, useAutoMuteActions, withAutoMute } from "./aiAutoMute";

/** Auto-mute toasts stay up longer than the 5 s default: there's evidence to weigh. */
export const AUTO_MUTE_TOAST_MS = 8000;
/** At most one "suggested" toast per this long (the limit day is already noisy). */
const SUGGEST_TOAST_GAP_MS = 10 * 60 * 1000;

/** "2 high-confidence AI posts" / "…comments" / "…posts and comments". */
export function evidenceSummary(rec: AutoMuteRecord): string {
  const n = rec.evidence.length;
  const kinds = new Set(rec.evidence.map((s) => s.kind));
  const what =
    kinds.size > 1
      ? "posts and comments"
      : kinds.has("comment")
        ? n === 1
          ? "comment"
          : "comments"
        : n === 1
          ? "post"
          : "posts";
  return `${n} high-confidence AI ${what}`;
}

/** The toast copy for a fresh auto-mute (exported for tests). */
export function autoMuteToastMessage(rec: AutoMuteRecord): string {
  return `Muted ${autoMuteName(rec)} — ${evidenceSummary(rec)}`;
}

/**
 * Connects the AI Lens strike ledger (app layer, no React) to the app:
 *  - tells it who "you" are (own accounts never earn strikes) and who's
 *    already muted — until this mounts, the ledger records nothing;
 *  - writes every new auto-mute to the ordinary local mute list (the same
 *    settings path as the ⋯ menu's Mute) and toasts it with Undo · Review
 *    (VoiceOver hears the toast);
 *  - toasts suggestions once the daily limit is reached;
 *  - when a mute is lifted elsewhere (Muted & Filtered, a profile), releases
 *    the matching auto-mute so its labels and review list never lie.
 * Mount once inside SettingsProvider + AdapterProvider + ToastProvider.
 */
export function AiAutoMuteBridge({ onReview }: { onReview: () => void }) {
  const { settings, set } = useSettings();
  const adapters = useOptionalAdapters();
  const filtersRef = useRef(settings.filters);
  filtersRef.current = settings.filters;
  const reviewRef = useRef(onReview);
  reviewRef.current = onReview;
  const { unmute } = useAutoMuteActions();
  const unmuteRef = useRef(unmute);
  unmuteRef.current = unmute;
  const lastSuggestToast = useRef(0);

  const ownKey = ownKeysFor(adapters?.accounts ?? []).join("\n");
  useEffect(() => {
    setAutoMuteContext({
      ownKeys: ownKey ? ownKey.split("\n") : [],
      isMuted: (id, handle) => isUserMuted(filtersRef.current, id, handle),
    });
    return () => setAutoMuteContext(null);
  }, [ownKey]);

  // A mute lifted anywhere else is the user's call: release (allowlist) it.
  // Declared BEFORE the apply effect: on mount both run in one commit, and
  // reconcile must see the pre-apply list while new records are still
  // unapplied (it only ever touches applied ones).
  const mutedUsers = settings.filters.mutedUsers;
  useEffect(() => {
    reconcileAutoMutes((r) =>
      isUserMuted(filtersRef.current, r.authorId, r.handle),
    );
  }, [mutedUsers]);

  const apply = useCallback(() => {
    const pending = pendingAutoMutes();
    if (!pending.length) return;
    set((s) => ({
      filters: pending.reduce((f, r) => withAutoMute(f, r), s.filters),
    }));
    for (const r of pending) markApplied(r.key);
    track("ai_lens_auto_mute", { count: pending.length, suggested: false });
    if (pending.length === 1) {
      const rec = pending[0];
      showToast({
        message: autoMuteToastMessage(rec),
        icon: "volume-mute-outline",
        tone: "warning",
        haptic: "warning",
        durationMs: AUTO_MUTE_TOAST_MS,
        secondaryAction: {
          label: "Review",
          onPress: () => reviewRef.current(),
        },
        action: {
          label: "Undo",
          onPress: () => unmuteRef.current({ ...rec, applied: true }),
        },
      });
    } else {
      showToast({
        message: `AI Lens muted ${pending.length} people — repeated high-confidence AI posts`,
        icon: "volume-mute-outline",
        tone: "warning",
        haptic: "warning",
        durationMs: AUTO_MUTE_TOAST_MS,
        action: { label: "Review", onPress: () => reviewRef.current() },
      });
    }
  }, [set]);

  useEffect(() => {
    // Anything recorded while nothing was listening (a pack scan, a crash
    // between record and apply) lands now — on the next tick, so the toast
    // host (a later sibling, whose effect registers after ours) is up.
    const kick = setTimeout(apply, 0);
    const off = subscribeAutoMute((e) => {
      if (e.type === "muted") apply();
      else if (e.type === "suggested") {
        track("ai_lens_auto_mute", { count: 1, suggested: true });
        const now = Date.now();
        if (now - lastSuggestToast.current < SUGGEST_TOAST_GAP_MS) return;
        lastSuggestToast.current = now;
        showToast({
          message: `AI Lens suggests muting ${autoMuteName(e.record)} — today's auto-mute limit is reached`,
          icon: "volume-mute-outline",
          durationMs: AUTO_MUTE_TOAST_MS,
          action: { label: "Review", onPress: () => reviewRef.current() },
        });
      }
    });
    return () => {
      clearTimeout(kick);
      off();
    };
  }, [apply]);

  return null;
}

import { useEffect, useState } from "react";

import type { PostFilters } from "../app/settingsStore";
import type { JanusId } from "../core/ids";
import {
  acceptSuggestion,
  keepAutoMute,
  listAllowlist,
  listAutoMutes,
  listSuggestions,
  reinstateAutoMute,
  releaseAutoMute,
  strikeSummary,
  subscribeAutoMute,
  type AllowEntry,
  type AutoMuteRecord,
} from "../app/aiLensAutoMute";
import { getAiLensPolicy } from "../app/aiLensPolicy";
import { describeMute, matchingMuteIds } from "./postFilters";
import { useSettings } from "./SettingsContext";
import { showToast } from "./components/Toast";

/**
 * UI side of AI Lens auto-mute: the pure mute-list transforms (the same
 * `filters.mutedUsers` + `mutedLabels` path the ⋯ menu's Mute writes), a
 * snapshot hook for the review screens, and the review actions with their
 * toasts. The ledger itself is ../app/aiLensAutoMute.
 */

/** How a person is named everywhere in the auto-mute UI ("u/x", "x@lemmy.ml"). */
export function autoMuteName(rec: {
  authorId: string;
  handle: string;
}): string {
  return describeMute(rec.authorId, rec.handle, "user").title;
}

/** Add an auto-mute to the mute list (no-op if they're already on it). */
export function withAutoMute(
  filters: PostFilters,
  rec: Pick<AutoMuteRecord, "authorId" | "handle">,
): PostFilters {
  if (matchingMuteIds(filters, "user", rec.authorId, rec.handle).length)
    return filters;
  return {
    ...filters,
    mutedUsers: [...filters.mutedUsers, rec.authorId as JanusId],
    mutedLabels: { ...(filters.mutedLabels ?? {}), [rec.authorId]: rec.handle },
  };
}

/** Lift every stored mute that hides this person (any instance's id). */
export function withoutAutoMute(
  filters: PostFilters,
  rec: Pick<AutoMuteRecord, "authorId" | "handle">,
): PostFilters {
  const ids = new Set<string>(
    matchingMuteIds(filters, "user", rec.authorId, rec.handle),
  );
  ids.add(rec.authorId);
  const labels = { ...(filters.mutedLabels ?? {}) };
  for (const id of ids) delete labels[id];
  return {
    ...filters,
    mutedUsers: filters.mutedUsers.filter((m) => !ids.has(m)),
    mutedLabels: labels,
  };
}

export interface AutoMuteSnapshot {
  enabled: boolean;
  muted: AutoMuteRecord[];
  suggested: AutoMuteRecord[];
  allow: AllowEntry[];
  pending: { people: number; strikes: number };
}

function snapshot(): AutoMuteSnapshot {
  return {
    enabled: getAiLensPolicy().autoMute.enabled,
    muted: listAutoMutes(),
    suggested: listSuggestions(),
    allow: listAllowlist(),
    pending: strikeSummary(),
  };
}

/** The ledger, re-read whenever it changes. */
export function useAutoMuteSnapshot(): AutoMuteSnapshot {
  const [snap, setSnap] = useState(snapshot);
  useEffect(() => {
    setSnap(snapshot());
    return subscribeAutoMute(() => setSnap(snapshot()));
  }, []);
  return snap;
}

/**
 * Review actions, each writing the mute list through settings `set` and
 * confirming with a toast:
 *  - unmute: lift the mute, clear strikes, allowlist (Undo restores all).
 *  - keep: mark reviewed.
 *  - accept: a suggestion becomes a mute.
 *  - dismiss: a suggestion is dropped and the person allowlisted.
 */
export function useAutoMuteActions() {
  const { set } = useSettings();
  const unmute = (rec: AutoMuteRecord) => {
    const name = autoMuteName(rec);
    const removed = releaseAutoMute(rec.key) ?? rec;
    set((s) => ({ filters: withoutAutoMute(s.filters, rec) }));
    showToast({
      message: `Unmuted ${name} — AI Lens won't auto-mute them again`,
      icon: "volume-high-outline",
      action: {
        label: "Undo",
        onPress: () => {
          reinstateAutoMute(removed);
          set((s) => ({ filters: withAutoMute(s.filters, removed) }));
        },
      },
    });
  };
  const keep = (rec: AutoMuteRecord) => {
    keepAutoMute(rec.key);
    showToast({
      message: `Kept ${autoMuteName(rec)} muted`,
      icon: "checkmark-circle",
      tone: "success",
    });
  };
  const accept = (rec: AutoMuteRecord) => {
    const muted = acceptSuggestion(rec.key);
    if (!muted) return;
    set((s) => ({ filters: withAutoMute(s.filters, muted) }));
    showToast({
      message: `Muted ${autoMuteName(rec)}`,
      haptic: "warning",
      icon: "volume-mute-outline",
    });
  };
  const dismiss = (rec: AutoMuteRecord) => {
    releaseAutoMute(rec.key);
    showToast({
      message: `Won't suggest ${autoMuteName(rec)} again`,
      icon: "checkmark-circle",
    });
  };
  return { unmute, keep, accept, dismiss };
}

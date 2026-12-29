import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import type { Comment } from "../../../core/model";
import { diffNewIds, LIVE_REFRESH_MS } from "../../liveThread";
import { runAtPriority } from "../../../core/requestBudget";

/** The navigation surface this hook needs (works with the jest mock too). */
export interface FocusSource {
  addListener?: (event: "focus" | "blur", cb: () => void) => () => void;
  isFocused?: () => boolean;
}

/**
 * True while the screen is focused (not covered by a pushed screen). Uses the
 * `navigation` prop's focus/blur events rather than `useIsFocused`, so the
 * screen still renders outside a navigator (isolated tests, the split-view
 * detail pane — which follows the feed's focus).
 */
export function useScreenFocused(navigation: FocusSource): boolean {
  const [focused, setFocused] = useState(
    () => navigation.isFocused?.() ?? true,
  );
  useEffect(() => {
    if (!navigation.addListener) return;
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus?.();
      offBlur?.();
    };
  }, [navigation]);
  return focused;
}

/** True while the app is in the foreground. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) =>
      setActive(s === "active"),
    );
    return () => sub.remove();
  }, []);
  return active;
}

/**
 * Live thread mode (T17): a silent refetch loop replaces the comment set while
 * you watch (game threads, AMAs); fresh arrivals get the NEW treatment.
 *
 *  - Polls only while `enabled` AND the screen is focused AND the app is in
 *    the foreground — no background network for a thread you can't see.
 *  - Fetches immediately when switched on (no 20 s wait for the first tick).
 *  - Turning it off KEEPS the last snapshot, so new comments don't vanish
 *    back into the older cache; `reset()` (sort change / manual refresh)
 *    drops it.
 *  - No toasts: arrivals surface through the NEW chip; VoiceOver hears a
 *    short announcement.
 */
export function useLiveThread({
  enabled,
  focused,
  fetchComments,
  knownIds,
  knownUntil,
}: {
  enabled: boolean;
  focused: boolean;
  fetchComments: () => Promise<{ items: Comment[] }>;
  /** Ids already on screen (fetched + local), read at each tick. */
  knownIds: ReadonlySet<string>;
  /** When the newest comment of the fetched page was written. */
  knownUntil: number;
}) {
  const appActive = useAppActive();
  const [liveComments, setLiveComments] = useState<Comment[] | null>(null);
  const [liveNewIds, setLiveNewIds] = useState<Set<string>>(new Set());
  const knownRef = useRef(knownIds);
  knownRef.current = knownIds;
  const knownUntilRef = useRef(knownUntil);
  knownUntilRef.current = knownUntil;
  const fetchRef = useRef(fetchComments);
  fetchRef.current = fetchComments;

  const running = enabled && focused && appActive;
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const tick = async () => {
      try {
        // Refreshing what's on screen: the `visible` request tier.
        const page = await runAtPriority("visible", () => fetchRef.current());
        if (!alive) return;
        const fresh = diffNewIds(
          knownRef.current,
          page.items,
          knownUntilRef.current,
        );
        setLiveComments(page.items);
        if (fresh.length > 0) {
          setLiveNewIds((prev) => new Set([...prev, ...fresh]));
          AccessibilityInfo.announceForAccessibility(
            `${fresh.length} new comment${fresh.length === 1 ? "" : "s"}`,
          );
        }
      } catch {
        /* transient network hiccup — next tick retries */
      }
    };
    void tick();
    const id = setInterval(() => void tick(), LIVE_REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [running]);

  const reset = useCallback(() => {
    setLiveComments(null);
    setLiveNewIds(new Set());
  }, []);

  return { liveComments, liveNewIds, reset, running };
}

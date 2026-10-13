import { useEffect } from "react";
import { AppState } from "react-native";

import { isOffline } from "../app/offline";
import {
  migrateLegacyUsage,
  usageSessionEnd,
  usageSessionStart,
  usageSessionTick,
} from "../app/usageStats";

/** How often foreground time is counted (and pending stats flushed). */
export const USAGE_TICK_MS = 30 * 1000;

/**
 * Times foreground sessions for "Your Janus" (app/usageStats): starts on
 * launch/foreground, ticks every {@link USAGE_TICK_MS}, and on background
 * counts the tail and flushes every pending tally (scroll distance, counters)
 * to disk. The opt-out is checked inside usageStats, so this stays mounted
 * either way. Renders nothing; mount once.
 */
export function UsageStatsService(): null {
  useEffect(() => {
    void migrateLegacyUsage();
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      usageSessionStart(Date.now());
      timer = setInterval(
        () => usageSessionTick(Date.now(), isOffline()),
        USAGE_TICK_MS,
      );
    };
    if (AppState.currentState !== "background") start();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        if (!timer) start();
      } else if (state === "background") {
        stop();
        usageSessionEnd(Date.now(), isOffline());
      }
    });
    return () => {
      sub.remove();
      stop();
      usageSessionEnd(Date.now(), isOffline());
    };
  }, []);
  return null;
}

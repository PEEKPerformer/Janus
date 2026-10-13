import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import { useAdapters } from "./AdapterContext";
import { useSettings } from "./SettingsContext";
import { readConditions } from "../app/aiLensConditions";
import { isPackingNow } from "../app/packLock";
import {
  refreshDueHistories,
  type RefreshConditions,
} from "../app/historyAffinity";

/** A sign-in (or launch) settles before we read its history. */
export const HISTORY_START_DELAY_MS = 4000;
/**
 * How often to re-check while the app is open. Almost every check is a
 * timestamp compare: the real work happens about weekly per account.
 */
export const HISTORY_CHECK_INTERVAL_MS = 30 * 60 * 1000;

/** Live device conditions for {@link refreshDueHistories}. */
export function currentRefreshConditions(): RefreshConditions {
  const c = readConditions();
  return {
    active: c.active,
    lowPower: c.lowPower,
    hot: c.thermal === "serious" || c.thermal === "critical",
    packing: isPackingNow(),
  };
}

/**
 * Keeps each signed-in account's learned history (app/historyAffinity)
 * current: right after a sign-in or restore (an account with no record), then
 * weekly while the app is open and idle — never in Low Power Mode, while hot
 * or while a pack runs. Off with "Use my post history for Frequent". Renders
 * nothing; mount once inside SettingsProvider + AdapterProvider.
 */
export function HistoryAffinityService() {
  const { manager, accountVersion } = useAdapters();
  const { settings } = useSettings();
  const enabled = settings.historyFrequent;
  const running = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const check = () => {
      if (cancelled || running.current) return;
      running.current = true;
      void refreshDueHistories(manager.signedInAdapters(), {
        enabled: true,
        conditions: currentRefreshConditions,
      })
        .catch(() => 0)
        .finally(() => {
          running.current = false;
        });
    };
    const first = setTimeout(check, HISTORY_START_DELAY_MS);
    const interval = setInterval(check, HISTORY_CHECK_INTERVAL_MS);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") check();
    });
    return () => {
      cancelled = true;
      clearTimeout(first);
      clearInterval(interval);
      sub.remove();
    };
  }, [enabled, manager, accountVersion]);

  return null;
}

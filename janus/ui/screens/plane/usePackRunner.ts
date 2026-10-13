import { useCallback, useState } from "react";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

import { useAdapters } from "../../AdapterContext";
import { useSettings } from "../../SettingsContext";
import { showToast } from "../../components/Toast";
import {
  buildPackDeps,
  preemptAutoPack,
  whenForeground,
} from "../../backgroundPack";
import { packSummaryMessage } from "../../planeCopy";
import {
  buildPackScope,
  runPack,
  trackPackRun,
  type PackSummary,
} from "../../../app/packer";
import { trackError } from "../../../app/analytics";
import {
  foregroundElapsed,
  foregroundMark,
} from "../../../app/foregroundClock";
import {
  resolvePackScope,
  type ResolvedPackCommunity,
} from "../../../app/packCommunities";
import { beginPacking, endPacking } from "../../../app/packLock";
import { aiLensStatus } from "../../../app/aiLensService";
import { isOffline } from "../../../app/offline";
import type { PackPrefs } from "../../../app/packPrefs";

/**
 * Stop request for the running manual pack. Module-level, not per hook
 * instance: leave Plane Mode mid-pack and come back, and Stop on the new
 * screen still reaches the run the old one started.
 */
let stopRequested = false;

/**
 * The manual pack: claims the shared slot as "manual" (the full progress
 * takeover), holds the screen awake, PAUSES while the app is backgrounded
 * (iOS would otherwise kill in-flight requests and mark threads partial) and
 * resumes on return, and reports the result as a toast + `summary`. A running
 * AUTOMATIC refresh never blocks it: it's stopped (keeping what it packed) and
 * the manual pack takes the slot — `starting` covers that handoff.
 */
export function usePackRunner() {
  const { adapters, adapterForEntity, manager } = useAdapters();
  const { settings } = useSettings();
  const [summary, setSummary] = useState<PackSummary | null>(null);
  const [starting, setStarting] = useState(false);

  const start = useCallback(
    async (
      prefs: PackPrefs,
      opts: {
        resume?: boolean;
        /**
         * An already-resolved community list (the flight plan's, trimmed to
         * its budget). Omitted = resolve fresh from your favorites now.
         */
        communities?: ResolvedPackCommunity[];
      } = {},
    ) => {
      if (isOffline()) return;
      // An automatic refresh holding the slot is stopped and hands it over.
      setStarting(true);
      let claimed = false;
      try {
        claimed = (await preemptAutoPack()) && beginPacking("manual");
      } finally {
        setStarting(false);
      }
      if (!claimed) {
        showToast({
          message:
            "Still finishing the automatic refresh — try again in a moment.",
          icon: "time-outline",
          tone: "warning",
        });
        return;
      }
      stopRequested = false;
      setSummary(null);
      try {
        await activateKeepAwakeAsync("janus-pack");
      } catch {
        /* keep-awake is best-effort */
      }
      // Foreground time: a manual pack parks while the app is backgrounded.
      const startedAt = foregroundMark();
      try {
        const aiReady = aiLensStatus() === "ready";
        const scope = opts.communities
          ? buildPackScope(prefs, aiReady, opts.communities)
          : await resolvePackScope(prefs, aiReady);
        const result = await runPack(
          scope,
          buildPackDeps(
            {
              adapters,
              adapterForEntity,
              settings,
              signedIn: manager?.signedInAdapters(),
            },
            prefs,
            {
              resume: opts.resume,
              shouldStop: () => stopRequested,
              stopReason: "stopped",
              gate: whenForeground,
            },
          ),
        );
        trackPackRun(result, foregroundElapsed(startedAt).ms, false);
        setSummary(result);
        showToast({
          message: packSummaryMessage(result),
          icon: result.cancelled ? "pause-circle-outline" : "airplane",
          tone: result.cancelled ? "warning" : "success",
          haptic: result.cancelled ? undefined : "success",
        });
      } catch (e) {
        trackError("pack", e);
        showToast({
          message: "Packing hit a problem — what's packed so far is kept.",
          icon: "alert-circle-outline",
          tone: "danger",
        });
      } finally {
        try {
          void deactivateKeepAwake("janus-pack");
        } catch {
          /* best-effort */
        }
        endPacking();
      }
    },
    [adapters, adapterForEntity, manager, settings],
  );

  const stop = useCallback(() => {
    stopRequested = true;
  }, []);

  return { start, stop, summary, starting };
}

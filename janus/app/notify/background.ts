import * as BackgroundFetch from "expo-background-fetch";
import * as TaskManager from "expo-task-manager";

import type { SourceAdapter } from "../../core/adapter";
import { setLastBackgroundRun, type BackgroundRun } from "./ledger";
import { BACKGROUND_BUDGET_MS, pollInbox } from "./poller";
import { getNotifyPrefs, inQuietHours } from "./prefs";
import {
  planNotifications,
  postLocal,
  setBadge,
  type LocalContent,
} from "./present";
import { whenSignedIn } from "./runtime";

/**
 * Opportunistic background inbox checks.
 *
 * `expo-background-fetch` (the legacy UIApplication background-fetch API,
 * deprecated but still shipped in SDK 55) on purpose: it has app-refresh
 * semantics and needs only `UIBackgroundModes: fetch`, which LiveContainer's
 * host declares. `expo-background-task` schedules BGProcessingTasks (idle /
 * charging windows) and needs permitted identifiers LiveContainer lacks.
 *
 * iOS decides when (if ever) this runs: typically a few times a day, more
 * for apps you open often, never with Background App Refresh off or in Low
 * Power Mode. Inside LiveContainer it can only fire while LiveContainer's
 * process is suspended with Janus loaded — a cold background launch boots
 * LiveContainer's own UI, not Janus.
 *
 * The task is defined at module scope (imported from janus/entry.tsx before
 * the root component registers) so a headless launch finds it.
 */
export const INBOX_TASK = "janus-inbox-fetch";
/** Advisory: iOS treats it as a floor, not a schedule. */
export const MIN_INTERVAL_S = 15 * 60;
/** How long a headless launch may take to restore accounts. */
const LAUNCH_WAIT_MS = 8_000;

export type BackgroundOutcome = BackgroundRun["result"];

export interface BackgroundDeps {
  signedIn?: () => Promise<SourceAdapter[] | null>;
  now?: () => number;
  post?: (c: LocalContent) => Promise<void>;
  badge?: (count: number) => Promise<void>;
}

/**
 * One background pass: poll every signed-in account, post a local
 * notification per new item (grouped per account, quiet hours → passive),
 * set the icon badge to the unread total, and record the run.
 */
export async function runBackgroundCheck(
  deps: BackgroundDeps = {},
): Promise<BackgroundOutcome> {
  const now = deps.now ?? Date.now;
  const record = (result: BackgroundOutcome, posted = 0) => {
    setLastBackgroundRun({ at: now(), result, posted });
    return result;
  };
  try {
    const prefs = getNotifyPrefs();
    if (!prefs.enabled) return record("skipped");
    const adapters = await (
      deps.signedIn ?? (() => whenSignedIn(LAUNCH_WAIT_MS))
    )();
    if (!adapters || adapters.length === 0) return record("skipped");
    const result = await pollInbox(adapters, {
      budgetMs: BACKGROUND_BUDGET_MS,
      prefs,
      now,
    });
    if (result.skipped) return record("skipped");
    const at = now();
    const contents = planNotifications(result.fresh, prefs.content, {
      passive: inQuietHours(prefs.quietHours, new Date(at)),
      now: at,
    });
    const post = deps.post ?? postLocal;
    let posted = 0;
    for (const c of contents) {
      try {
        await post(c);
        posted++;
      } catch {
        /* one failed post doesn't stop the rest */
      }
    }
    await (deps.badge ?? setBadge)(
      result.unread.inbox + result.unread.messages,
    );
    return record(posted > 0 ? "new" : "none", posted);
  } catch {
    return record("failed");
  }
}

const FETCH_RESULT: Record<
  BackgroundOutcome,
  BackgroundFetch.BackgroundFetchResult
> = {
  new: BackgroundFetch.BackgroundFetchResult.NewData,
  none: BackgroundFetch.BackgroundFetchResult.NoData,
  skipped: BackgroundFetch.BackgroundFetchResult.NoData,
  failed: BackgroundFetch.BackgroundFetchResult.Failed,
};

try {
  TaskManager.defineTask(
    INBOX_TASK,
    async () => FETCH_RESULT[await runBackgroundCheck()],
  );
} catch {
  /* task manager unavailable (web) */
}

/**
 * Register or unregister the fetch task to match the master switch. Safe to
 * call on every launch.
 */
export async function syncBackgroundFetch(enabled: boolean): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(INBOX_TASK);
    if (enabled && !registered)
      await BackgroundFetch.registerTaskAsync(INBOX_TASK, {
        minimumInterval: MIN_INTERVAL_S,
        stopOnTerminate: false,
        startOnBoot: true,
      });
    else if (!enabled && registered)
      await BackgroundFetch.unregisterTaskAsync(INBOX_TASK);
  } catch {
    /* background fetch unavailable (simulator without the mode, web) */
  }
}

export type FetchStatus = "available" | "denied" | "restricted" | "unknown";

export async function backgroundFetchStatus(): Promise<FetchStatus> {
  try {
    const s = await BackgroundFetch.getStatusAsync();
    if (s === BackgroundFetch.BackgroundFetchStatus.Available)
      return "available";
    if (s === BackgroundFetch.BackgroundFetchStatus.Denied) return "denied";
    if (s === BackgroundFetch.BackgroundFetchStatus.Restricted)
      return "restricted";
  } catch {
    /* unknown */
  }
  return "unknown";
}

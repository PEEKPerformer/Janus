import { Paths } from "expo-file-system";

import { nativeNotify } from "./present";

/**
 * Where Janus is running, as far as notifications care.
 *
 * LiveContainer runs Janus inside its own process: remote push can't work
 * there, and local notifications only work with LiveContainer's per-app
 * "Fix Local Notifications" option (forced on in SideStore's build), which
 * re-points the notification center at LiveContainer's bundle id — so they
 * appear under LiveContainer's name and icon, and the permission and the
 * icon badge are LiveContainer's, shared with its other apps.
 *
 * Signals (any one is enough; LiveContainer's "hide LiveContainer" option can
 * mask some):
 *  - `LC_HOME_PATH` in the environment — set by LiveContainer's launcher;
 *  - LiveContainer's own classes (LCSharedUtils) loaded in the process;
 *  - the app bundle living under `…/Documents/Applications/X.app` (or
 *    LiveContainer's app-group `…/LiveContainer/Applications/`) instead of
 *    the system's `…/Bundle/Application/<UUID>/X.app`;
 *  - the data container under `…/Documents/Data/Application/<UUID>`.
 */

export interface EnvironmentSignals {
  bundlePath?: string | null;
  executablePath?: string | null;
  bundleIdentifier?: string | null;
  homePath?: string | null;
  lcHomePath?: string | null;
  lcClassesLoaded?: boolean | null;
  /** UNUserNotificationCenter's bundle id (LC's when the fix is on). */
  notificationCenterBundleId?: string | null;
  /** LiveContainer's per-app setting, when readable. */
  lcFixLocalNotifications?: boolean | null;
  lcIsSideStore?: boolean | null;
  backgroundRefresh?: string | null;
}

export type BackgroundRefresh =
  | "available"
  | "denied"
  | "restricted"
  | "unknown";

export interface NotifyEnvironment {
  inLiveContainer: boolean;
  /** LiveContainer only: is "Fix Local Notifications" on? */
  fixLocalNotifications: "on" | "off" | "unknown";
  /** Settings → General → Background App Refresh (for Janus / LiveContainer). */
  backgroundRefresh: BackgroundRefresh;
  /** The native module answered (otherwise path heuristics only). */
  native: boolean;
}

const LC_BUNDLE = /\/(Documents|LiveContainer)\/Applications\/[^/]+\.app\/?$/i;
const SYSTEM_BUNDLE = /\/Bundle\/Application\/[^/]+\/[^/]+\.app\/?$/i;
const LC_DATA = /\/Documents\/Data\/Application\/[^/]+\/?$/i;

/** Pure: what the signals mean. */
export function classifyEnvironment(
  s: EnvironmentSignals,
  native = true,
): NotifyEnvironment {
  const bundle = s.bundlePath ?? "";
  const home = (s.homePath ?? "").replace(/^file:\/\//, "");
  const inLiveContainer =
    !!s.lcHomePath ||
    s.lcClassesLoaded === true ||
    LC_BUNDLE.test(bundle) ||
    /livecontainer/i.test(s.executablePath ?? "") ||
    (!SYSTEM_BUNDLE.test(bundle) && LC_DATA.test(home));

  let fix: NotifyEnvironment["fixLocalNotifications"] = "unknown";
  if (inLiveContainer) {
    if (s.lcIsSideStore === true || s.lcFixLocalNotifications === true)
      fix = "on";
    else if (s.lcFixLocalNotifications === false) fix = "off";
    else if (s.notificationCenterBundleId && s.bundleIdentifier)
      fix = s.notificationCenterBundleId !== s.bundleIdentifier ? "on" : "off";
  }
  const br = s.backgroundRefresh;
  return {
    inLiveContainer,
    fixLocalNotifications: fix,
    backgroundRefresh:
      br === "available" || br === "denied" || br === "restricted"
        ? br
        : "unknown",
    native,
  };
}

/** Read the signals (native module, else bundle/document paths). */
export async function readEnvironment(): Promise<NotifyEnvironment> {
  const native = nativeNotify();
  if (native) {
    try {
      return classifyEnvironment(
        (await native.environment()) as EnvironmentSignals,
        true,
      );
    } catch {
      /* fall through to paths */
    }
  }
  try {
    const strip = (uri: string) =>
      decodeURIComponent(uri.replace(/^file:\/\//, "")).replace(/\/$/, "");
    return classifyEnvironment(
      {
        bundlePath: strip(Paths.bundle.uri),
        // Documents/ → its parent is the data container (HOME).
        homePath: strip(Paths.document.uri).replace(/\/Documents$/, ""),
      },
      false,
    );
  } catch {
    return classifyEnvironment({}, false);
  }
}

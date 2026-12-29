import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";

/**
 * First-run evidence beyond settings and accounts: the traces an earlier
 * build leaves behind just from being USED — even by a guest who never
 * touched a setting. 0.5.x kept settings in the Keychain and only wrote them
 * on a change, so a guest who just browsed left no settings blob; without
 * this, upgrading showed them onboarding once.
 *
 * Every store/key below was written by 0.5.22 (d61e21e) and/or 0.6.0
 * (db95fae) during ordinary browsing, and is written by THIS build only from
 * the UI or background services — never before `prepareLaunch` reads the
 * evidence. Deliberately excluded because the launch path writes them for
 * every install: `janus.analytics` (initAnalytics), `janus.aiLensPolicy.v1`'s
 * `humanFlagDefaultedOn` (migrateAiLensPolicy), the affinity store's
 * `janus.affinity.migrated.v1` marker (set even when there was nothing to
 * migrate), and anything demo mode seeds (demo is "done" regardless).
 *
 * MMKV is wiped on uninstall, so MMKV traces only ever mean "upgrade". The
 * Keychain survives uninstall, so a Keychain trace also marks a reinstall as
 * an existing install — the same rule as Keychain accounts already follow.
 */

interface MmkvTrace {
  id: string;
  /** Only these keys count; omitted = any key in the store. */
  keys?: readonly string[];
}

export const PRIOR_USE_MMKV: readonly MmkvTrace[] = [
  // Opening any thread (0.5.x+): its comment page is cached here.
  { id: "janus.comments.v1" },
  // Drawer / picker subscriptions, community About, wiki (0.5.x+).
  { id: "janus.subscriptions.v1" },
  { id: "janus.community.v1" },
  { id: "janus.wiki.v1" },
  // One-time tips: the feed's long-press tip, the AI Lens hero (0.5.x+).
  { id: "janus.hints.v1" },
  // Plane Mode pack + queued actions + its prefs (0.5.x+).
  { id: "janus.offlinePack.v1" },
  { id: "janus.outbox.v1" },
  { id: "janus.packPrefs.v1" },
  // AI Lens: verdicts, the model install, its reminder/bench/engine fence.
  { id: "janus.aiLens.v1" },
  { id: "janus.pangram.v1" },
  { id: "janus.aiLensReminder.v1" },
  { id: "janus.aiLensBench.v1" },
  { id: "janus.coreml.v1" },
  // Only a persisted policy (the launch migration writes its own flag key).
  { id: "janus.aiLensPolicy.v1", keys: ["policy"] },
  // Lemmy custom emoji (opening the composer, 0.5.x+).
  { id: "janus.emoji.v1" },
  // 0.6.0: community visits/pins/hidden moved here from the Keychain.
  {
    id: "janus.communityAffinity.v1",
    keys: [
      "janus.communityVisits.v1",
      "janus.pinnedCommunities.v1",
      "janus.hiddenFavorites.v1",
    ],
  },
  // 0.6.0 drawer prefs (collapsed sections, scope).
  { id: "janus.drawer.v1" },
  // Read posts, moved here from the Keychain ("0" = the first ones marked;
  // the store's migration marker is written without any).
  { id: "janus.seenPosts.v2", keys: ["0"] },
];

/** Keychain keys 0.5.x wrote while browsing (most still live there). */
export const PRIOR_USE_KEYCHAIN: readonly string[] = [
  "janus.seenPosts.v1", // every opened post (up to 0.7.17)
  "janus.threadVisits.v1", // history + scroll position
  "janus.usageStats.v1", // posts opened, votes cast
  "janus.communityVisits.v1", // 0.5.x affinity (0.6.0 moved it to MMKV)
  "janus.pinnedCommunities.v1",
  "janus.hiddenFavorites.v1",
  "janus.readLater.v1",
  "janus.threadSeries.v1",
  "janus.savedSearches.v1",
  "janus.savedCategories.v1",
  "janus.feedGroups.v1",
  "janus.communitySort.v1",
  "janus.userTags.v1",
  "janus.drafts.v1",
];

function mmkvHasTrace(t: MmkvTrace): boolean {
  try {
    const keys = createMMKV({ id: t.id }).getAllKeys();
    if (!t.keys) return keys.length > 0;
    return keys.some((k) => t.keys!.includes(k));
  } catch {
    return false;
  }
}

/** Synchronous MMKV half; the id of the first store with a trace, or null. */
export function findPriorUseInMmkv(): string | null {
  for (const t of PRIOR_USE_MMKV) if (mmkvHasTrace(t)) return t.id;
  return null;
}

/** The first Keychain key holding a value, or null. Never throws. */
export async function findPriorUseInKeychain(): Promise<string | null> {
  const hits = await Promise.all(
    PRIOR_USE_KEYCHAIN.map(async (k) => {
      try {
        return (await SecureStore.getItemAsync(k)) ? k : null;
      } catch {
        return null;
      }
    }),
  );
  return hits.find((h) => h !== null) ?? null;
}

/**
 * Whether an earlier build was used on this device. MMKV first (cheap,
 * synchronous); the Keychain is only read when MMKV has nothing. Never throws.
 */
export async function hasPriorUseTraces(): Promise<boolean> {
  if (findPriorUseInMmkv()) return true;
  return (await findPriorUseInKeychain()) !== null;
}

import { parseId, communityKey, type JanusId } from "../core/ids";
import {
  coerceAiLensPolicy,
  chooseAiLensPolicy,
  DEFAULT_AI_POLICY,
  getAiLensPolicy,
  type AiLensPolicy,
} from "./aiLensPolicy";
import {
  coerceFavorites,
  favoriteChoices,
  replaceFavorites,
  type FavoriteChoices,
} from "./communityAffinity";
import {
  allCommunityPrefs,
  coerceCommunityPrefs,
  rewriteCommunityPrefs,
  type CommunityPrefsEntry,
} from "./communityPrefs";
import {
  coerceGroups,
  loadGroupsStrict,
  rewriteGroups,
  type FeedGroup,
} from "./feedGroups";
import {
  coerceNotifyPrefs,
  getNotifyPrefs,
  setNotifyPrefs,
} from "./notify/prefs";
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs } from "./notify/types";
import {
  coercePackPrefs,
  DEFAULT_PACK_PREFS,
  getPackPrefs,
  setPackPrefs,
  type PackPrefs,
} from "./packPrefs";
import {
  coerceReadLater,
  initReadLater,
  listReadLater,
  replaceReadLater,
  type ReadLaterEntry,
} from "./readLater";
import {
  allCategories,
  coerceSavedCategories,
  initSavedCategories,
  replaceCategories,
} from "./savedCategories";
import {
  coerceSavedSearches,
  initSavedSearches,
  listSavedSearches,
  replaceSavedSearches,
  watchId,
  type SavedSearch,
} from "./savedSearches";
import {
  coerceSettings,
  DEFAULT_SETTINGS,
  type JanusSettings,
  type PostFilters,
} from "./settingsStore";
import {
  coerceSeries,
  initThreadSeries,
  listAllSeries,
  replaceSeries,
  seriesId,
  type FollowedSeries,
} from "./threadSeries";
import {
  allUserTags,
  coerceUserTags,
  initUserTags,
  replaceUserTags,
  type UserTag,
} from "./userTags";

/**
 * Backup and restore: what you set up in Janus, as one JSON file you can read.
 * Janus is sideloaded, and a reinstall or a container reset takes everything
 * local with it.
 *
 * In it: the {@link SECTIONS} below. Each names its part of the file, reads its
 * store, makes what a file holds safe again with that store's own coercer, and
 * writes it back in one go.
 *
 * Left out ({@link LEFT_OUT} lists every store, and a test fails when a new one
 * is in neither place):
 *
 * - Accounts, sessions and tokens, with the Lemmy home and servers chosen
 *   beside them, and the users blocked per account (Reddit and the servers keep
 *   those). A file that gets passed around mustn't be a way in.
 * - Drafts and unsent actions: they belong to an account and a moment, and
 *   sending an old one twice is worse than losing it.
 * - History: threads and communities visited, posts read or hidden, searches,
 *   emoji, usage totals, what AI Lens counted and whom it muted by itself. It
 *   says what you read, which isn't what a settings file should give away.
 * - Caches and the Plane Mode pack: they fill up again.
 * - What's true of one install only: setup progress, tips seen, which sections
 *   are folded, the AI Lens model and its checks, what was already notified.
 *
 * Three switches are left out of the stores that are in it, because turning
 * them on means answering a question a file can't answer for you: sharing usage
 * data (asked in setup), auto-mute (its own warning) and notifications (iOS
 * asks; the per-account switches go with the accounts).
 *
 * The file is untrusted: it may be cut off, edited by hand or from a newer
 * Janus. Whatever doesn't hold up is left out and counted, never applied.
 */

/** Raise when a part changes so that an older Janus would misread it. */
export const BACKUP_VERSION = 1;

export const LEFT_OUT: Record<string, readonly string[]> = {
  accounts: [
    "janus.accounts.v1",
    "janus.redditActive.v1",
    "janus.lemmyInstances.v1",
    "janus.lemmyHome.v1",
    "janus.hf.token",
    "janus.blockedUsers.v1",
    "lemmySession",
    "lemmyInstance",
    "redditSession-",
  ],
  unsent: ["janus.drafts.v1", "janus.drafts.v2", "janus.outbox.v1"],
  history: [
    "janus.threadVisits.v1",
    "janus.seenPosts.v1",
    "janus.seenPosts.v2",
    "janus.hiddenPosts.v1",
    "janus.communityVisits.v1",
    "janus.historyAffinity.v1",
    "janus.recentSearches.v1",
    "recentEmoji:",
    "janus.usageStats.v1",
    "janus.usageStats.v2",
    "janus.aiLensLifetime.v1",
    "janus.aiLensSeen.v1",
    "janus.aiAutoMute.v1",
  ],
  caches: [
    "janus.feeds.v1",
    "janus.comments.v1",
    "janus.community.v1",
    "janus.communityExtras.v1",
    "janus.communityIcons.v1",
    "janus.subscriptions.v1",
    "janus.profiles.v1",
    "janus.inbox.v1",
    "janus.wiki.v1",
    "janus.instanceStats.v1",
    "janus.lemmySite.v1",
    "janus.hnDiscussion.v1",
    "janus.imageAspect.v1",
    "janus.emoji.v1",
    "janus.aiLens.v1",
    "janus.offlinePack.v1",
    "janus.packImages.v1",
    "janus.redditRoutes.v1",
    "janus.redditRoutesRemote.v1",
    "janus.redditGql.v1",
  ],
  install: [
    "janus.settings.v1", // moved to v2 long ago
    "janus.affinity.migrated.v1",
    "janus.firstRun.v1",
    "janus.hints.v1",
    "janus.drawer.v1",
    "janus.notify.v1",
    "janus.analytics",
    "janus.analyticsDaily.v1",
    "janus.pangram.v1",
    "janus.coreml.v1",
    "janus.aiLensStats.v1",
    "janus.aiLensBench.v1",
    "janus.aiLensReminder.v1",
  ],
};

/**
 * "merge" adds what's in the file, and anything you changed here stays;
 * "replace" makes each part the file holds what it is in the file.
 */
export type RestoreMode = "merge" | "replace";

/** The settings live in React (ui/SettingsContext), so the caller lends them. */
export interface RestoreContext {
  setSettings: (
    patch: (current: JanusSettings) => Partial<JanusSettings>,
  ) => void;
}

/** What a part of a file came to, and how much of it was no good. */
interface Checked<T> {
  value: T;
  dropped: number;
}

interface Section<T> {
  /** Its name in the file. */
  id: string;
  label: string;
  /** The stores it keeps. */
  stores: readonly string[];
  read: (settings: JanusSettings) => T | Promise<T>;
  /** What the file has of it. Never throws for want of the right shape. */
  check: (raw: unknown, made: number) => Checked<T>;
  /** 0 = nothing to keep, so it isn't put in the file. */
  size: (value: T) => number;
  /** What the restore sheet says it holds. */
  detail: (value: T) => string;
  /** Write it, all or nothing. Throws when it couldn't be stored. */
  restore: (
    value: T,
    mode: RestoreMode,
    ctx: RestoreContext,
  ) => void | Promise<void>;
}

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict =>
  !!v && typeof v === "object" && !Array.isArray(v);

const SOURCES: readonly string[] = ["reddit", "lemmy", "hn"];

/** An id the app can take apart; a screen given anything else throws. */
function isId(v: unknown): v is JanusId {
  if (typeof v !== "string") return false;
  try {
    const { source, instance, nativeId } = parseId(v as JanusId);
    return SOURCES.includes(source) && !!instance && !!nativeId;
  } catch {
    return false;
  }
}

/** Equal by value, whatever order the fields are in. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isDict(a) || !isDict(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((k) => same(a[k], b[k]))
  );
}

/** How many `raw` lost on the way to `kept`; 1 for something else entirely. */
function lost(raw: unknown, kept: number): number {
  if (Array.isArray(raw)) return raw.length - kept;
  if (isDict(raw)) return Object.keys(raw).length - kept;
  return 1;
}

const listOf = <T>(raw: unknown, value: T[]): Checked<T[]> => ({
  value,
  dropped: Array.isArray(raw) ? lost(raw, value.length) : 1,
});

const dictOf = <T>(
  raw: unknown,
  value: Record<string, T>,
): Checked<Record<string, T>> => ({
  value,
  dropped: isDict(raw) ? lost(raw, Object.keys(value).length) : 1,
});

/**
 * The fields of a set of choices that came through the store's coercer as they
 * were. One it had to change was no good, and the default it put there isn't
 * what you chose either, so that field is left out.
 */
function soundFields<T extends object>(
  raw: unknown,
  safe: T,
  defaults: Partial<T>,
): Checked<Partial<T>> {
  if (!isDict(raw)) return { value: {}, dropped: 1 };
  const value: Partial<T> = {};
  let dropped = 0;
  for (const k of Object.keys(defaults) as (keyof T & string)[]) {
    if (!(k in raw)) continue;
    const given = raw[k];
    const kept = safe[k];
    if (Array.isArray(given) && Array.isArray(kept)) {
      value[k] = kept;
      dropped += given.length - kept.length;
    } else if (same(given, kept)) value[k] = kept;
    else dropped++;
  }
  return { value, dropped };
}

/** The file's choices, for those you haven't changed here. */
function whereUntouched<T extends object>(
  defaults: Partial<T>,
  here: T,
  file: Partial<T>,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(file).filter(([k]) =>
      same(here[k as keyof T], defaults[k as keyof T]),
    ),
  ) as Partial<T>;
}

/** Yours, then what only the file has. */
function union<T>(
  here: readonly T[],
  file: readonly T[],
  key: (item: T) => string,
): T[] {
  const mine = new Set(here.map(key));
  return [...here, ...file.filter((x) => !mine.has(key(x)))];
}

/** Newest first in the file and on screen, oldest first in the stores. */
const reversed = <T>(list: readonly T[]): T[] => [...list].reverse();

const idKey = (x: { id: string }) => x.id.toLowerCase();
const wordKey = (x: string) => x.toLowerCase();

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function changed<T extends object>(defaults: Partial<T>) {
  return (value: Partial<T>): string => {
    const n = Object.keys(value).filter(
      (k) => !same(value[k as keyof T], defaults[k as keyof T]),
    ).length;
    return n ? `${n} changed` : "Defaults";
  };
}

const fieldCount = (value: object) => Object.keys(value).length;

function without<T extends object, K extends keyof T>(
  value: T,
  ...keys: K[]
): Omit<T, K> {
  const out = { ...value };
  for (const k of keys) delete out[k];
  return out;
}

const SETTINGS: Partial<JanusSettings> = without(
  DEFAULT_SETTINGS,
  "filters",
  "shareUsageData",
);
const PACK: Partial<PackPrefs> = DEFAULT_PACK_PREFS;
const NOTIFY: Partial<NotifyPrefs> = without(
  DEFAULT_NOTIFY_PREFS,
  "enabled",
  "accounts",
);
const AI_LENS: Partial<AiLensPolicy> = without(DEFAULT_AI_POLICY, "autoMute");

/** `value`'s fields that `shape` has. */
function only<T extends object>(value: T, shape: Partial<T>): Partial<T> {
  return Object.fromEntries(
    Object.keys(shape).map((k) => [k, value[k as keyof T]]),
  ) as Partial<T>;
}

/**
 * A list kept in memory looks empty when it couldn't be read. A backup would
 * leave it out without a word, and a merge would write over what's stored.
 */
async function loaded(init: () => Promise<boolean>): Promise<void> {
  if (!(await init())) throw new Error("A list couldn't be read");
}

const section = <T>(s: Section<T>) => s as unknown as Section<unknown>;

/** In the order the restore sheet lists them. */
const SECTIONS: readonly Section<unknown>[] = [
  section<Partial<JanusSettings>>({
    id: "settings",
    label: "Settings and gestures",
    stores: ["janus.settings.v2"],
    read: (settings) => only(settings, SETTINGS),
    check: (raw) => soundFields(raw, coerceSettings(raw), SETTINGS),
    size: fieldCount,
    detail: changed(SETTINGS),
    restore: (value, mode, ctx) =>
      ctx.setSettings((current) =>
        mode === "replace" ? value : whereUntouched(SETTINGS, current, value),
      ),
  }),
  section<PostFilters>({
    id: "filters",
    label: "Mutes and filters",
    stores: ["janus.settings.v2"],
    read: (settings) => settings.filters,
    check: (raw) => {
      const f = coerceSettings({ filters: raw }).filters;
      const value = {
        ...f,
        mutedCommunities: f.mutedCommunities.filter(isId),
        mutedUsers: f.mutedUsers.filter(isId),
      };
      const lists = ["keywords", "mutedCommunities", "mutedUsers"] as const;
      return {
        value,
        dropped: isDict(raw)
          ? lists.reduce(
              (n, k) => n + (k in raw ? lost(raw[k], value[k].length) : 0),
              0,
            )
          : 1,
      };
    },
    size: (f) =>
      f.keywords.length + f.mutedCommunities.length + f.mutedUsers.length,
    // Short: a row has room for about twenty letters of it.
    detail: (f) => {
      const muted = f.mutedCommunities.length + f.mutedUsers.length;
      return [
        muted && `${muted} muted`,
        f.keywords.length && plural(f.keywords.length, "keyword"),
      ]
        .filter(Boolean)
        .join(", ");
    },
    restore: (file, mode, ctx) =>
      ctx.setSettings(({ filters: here }) => ({
        filters:
          mode === "replace"
            ? file
            : {
                keywords: union(here.keywords, file.keywords, wordKey),
                mutedCommunities: union(
                  here.mutedCommunities,
                  file.mutedCommunities,
                  communityKey,
                ),
                mutedUsers: union(here.mutedUsers, file.mutedUsers, wordKey),
                mutedLabels: { ...file.mutedLabels, ...here.mutedLabels },
                wholeWords: here.wholeWords || file.wholeWords,
              },
      })),
  }),
  section<FeedGroup[]>({
    id: "customFeeds",
    label: "Custom feeds",
    stores: ["janus.feedGroups.v1"],
    read: loadGroupsStrict,
    check: (raw) =>
      listOf(
        raw,
        coerceGroups(raw).filter((g) =>
          g.members.every(
            (m) => m.instance === undefined || typeof m.instance === "string",
          ),
        ),
      ),
    size: (list) => list.length,
    detail: (list) => String(list.length),
    restore: (file, mode) =>
      rewriteGroups((here) =>
        mode === "replace"
          ? file
          : union(
              here,
              // Made again by hand here, it has another id.
              file.filter(
                (g) =>
                  !here.some(
                    (h) => h.name === g.name && same(h.members, g.members),
                  ),
              ),
              (g) => g.id,
            ),
      ),
  }),
  section<FavoriteChoices>({
    id: "pinnedCommunities",
    label: "Pinned communities",
    stores: [
      "janus.communityAffinity.v1",
      "janus.pinnedCommunities.v1",
      "janus.hiddenFavorites.v1",
    ],
    read: favoriteChoices,
    check: (raw) => {
      const f = coerceFavorites(raw);
      const value = {
        pinned: f.pinned.filter((p) => isId(p.id)),
        hidden: f.hidden.filter(isId),
      };
      return {
        value,
        dropped: isDict(raw)
          ? lost(raw.pinned ?? [], value.pinned.length) +
            lost(raw.hidden ?? [], value.hidden.length)
          : 1,
      };
    },
    size: (f) => f.pinned.length + f.hidden.length,
    detail: (f) =>
      f.hidden.length
        ? `${f.pinned.length}, ${f.hidden.length} hidden`
        : String(f.pinned.length),
    restore: async (file, mode) => {
      if (mode === "replace") return replaceFavorites(file);
      const here = await favoriteChoices();
      const pinned = union(here.pinned, file.pinned, idKey);
      const isPinned = new Set(pinned.map(idKey));
      return replaceFavorites({
        pinned,
        // Pinned here since, it isn't one you want out of sight.
        hidden: union(here.hidden, file.hidden, wordKey).filter(
          (id) => !isPinned.has(id.toLowerCase()),
        ),
      });
    },
  }),
  section<Record<string, CommunityPrefsEntry>>({
    id: "communities",
    label: "Sorts and views by community",
    stores: ["janus.communitySort.v1"],
    read: allCommunityPrefs,
    check: (raw) => dictOf(raw, coerceCommunityPrefs(raw)),
    size: fieldCount,
    detail: (all) => String(fieldCount(all)),
    restore: (file, mode) =>
      rewriteCommunityPrefs((here) => {
        if (mode === "replace") return file;
        const mine = new Map(
          Object.keys(here).map((id) => [communityKey(id), id]),
        );
        const added = Object.entries(file).filter(
          ([id]) => !mine.has(communityKey(id)),
        );
        const both = { ...Object.fromEntries(added), ...here };
        for (const [id, entry] of Object.entries(file)) {
          const own = mine.get(communityKey(id));
          if (own) both[own] = { ...entry, ...here[own] };
        }
        return both;
      }),
  }),
  section<Record<string, UserTag>>({
    id: "userTags",
    label: "User tags",
    stores: ["janus.userTags.v1"],
    read: async () => {
      await loaded(initUserTags);
      return allUserTags();
    },
    check: (raw) => dictOf(raw, coerceUserTags(raw)),
    size: fieldCount,
    detail: (all) => String(fieldCount(all)),
    restore: async (file, mode) => {
      await loaded(initUserTags);
      return replaceUserTags(addedTo(file, mode, allUserTags()));
    },
  }),
  section<SavedSearch[]>({
    id: "watches",
    label: "Watches",
    stores: ["janus.savedSearches.v1"],
    read: async () => {
      await loaded(initSavedSearches);
      return listSavedSearches();
    },
    check: (raw, made) =>
      listOf(
        raw,
        coerceSavedSearches(
          Array.isArray(raw)
            ? raw.map((w) => (isDict(w) ? { ...w, id: "" } : w))
            : raw,
        )
          .filter(
            (w) =>
              !!w.query.trim() &&
              (w.communityId === undefined || isId(w.communityId)) &&
              (w.postId === undefined || isId(w.postId)) &&
              (w.kind === "posts" || !!w.communityId),
          )
          .map((w, i) => {
            // The results it had shown you aren't in the file, so what was
            // posted before the backup counts as seen: all else is news. A
            // millisecond apart keeps them in order.
            const at = made - i;
            return {
              ...w,
              id: watchId(
                w.query,
                w.source,
                w.communityId,
                w.kind,
                w.seriesKey,
              ),
              createdAt: at,
              lastCheckedAt: at,
              seenIds: [],
            };
          }),
      ),
    size: (list) => list.length,
    detail: (list) => String(list.length),
    restore: async (file, mode) => {
      await loaded(initSavedSearches);
      const here = listSavedSearches();
      if (mode === "merge")
        return replaceSavedSearches(reversed(union(here, file, (w) => w.id)));
      // What a watch you still have has shown you since stays shown: by the
      // backup's date, all of it would be new again.
      const mine = new Map(here.map((w) => [w.id, w]));
      return replaceSavedSearches(
        reversed(
          file.map((w) => {
            const { createdAt, lastCheckedAt, seenIds } = mine.get(w.id) ?? w;
            return { ...w, createdAt, lastCheckedAt, seenIds };
          }),
        ),
      );
    },
  }),
  section<FollowedSeries[]>({
    id: "followedThreads",
    label: "Followed threads",
    stores: ["janus.threadSeries.v1"],
    read: async () => {
      await loaded(initThreadSeries);
      return listAllSeries();
    },
    check: (raw) =>
      listOf(
        raw,
        coerceSeries(
          Array.isArray(raw)
            ? raw.map((s) => (isDict(s) ? { ...s, id: "" } : s))
            : raw,
        )
          .filter((s) => isId(s.communityId) && !!s.seriesKey)
          .map((s) => ({ ...s, id: seriesId(s.communityId, s.seriesKey) })),
      ),
    size: (list) => list.length,
    detail: (list) => String(list.length),
    restore: async (file, mode) => {
      await loaded(initThreadSeries);
      return replaceSeries(
        reversed(
          mode === "replace" ? file : union(listAllSeries(), file, (s) => s.id),
        ),
      );
    },
  }),
  section<Record<string, string>>({
    id: "savedCategories",
    label: "Saved categories",
    stores: ["janus.savedCategories.v1"],
    read: async () => {
      await loaded(initSavedCategories);
      return allCategories();
    },
    check: (raw) =>
      dictOf(
        raw,
        Object.fromEntries(
          Object.entries(coerceSavedCategories(raw)).filter(([id]) => isId(id)),
        ),
      ),
    size: fieldCount,
    detail: (all) =>
      `${plural(fieldCount(all), "item")} in ${new Set(Object.values(all)).size}`,
    restore: async (file, mode) => {
      await loaded(initSavedCategories);
      return replaceCategories(addedTo(file, mode, allCategories()));
    },
  }),
  section<ReadLaterEntry[]>({
    id: "readLater",
    label: "Read Later",
    stores: ["janus.readLater.v1"],
    read: async () => {
      await loaded(initReadLater);
      return listReadLater();
    },
    check: (raw) =>
      listOf(
        raw,
        coerceReadLater(raw).filter(
          (e) => isId(e.id) && SOURCES.includes(e.source),
        ),
      ),
    size: (list) => list.length,
    detail: (list) => plural(list.length, "post"),
    restore: async (file, mode) => {
      await loaded(initReadLater);
      return replaceReadLater(
        reversed(
          mode === "replace" ? file : union(listReadLater(), file, idKey),
        ),
      );
    },
  }),
  section<Partial<PackPrefs>>({
    id: "planeMode",
    label: "Plane Mode choices",
    stores: ["janus.packPrefs.v1"],
    read: getPackPrefs,
    check: (raw) => {
      const safe = coercePackPrefs(raw);
      return soundFields(
        raw,
        { ...safe, communities: safe.communities.filter((c) => isId(c.id)) },
        PACK,
      );
    },
    size: fieldCount,
    detail: changed(PACK),
    restore: (file, mode) => {
      const here = getPackPrefs();
      setPackPrefs(
        mode === "replace"
          ? file
          : {
              ...whereUntouched(PACK, here, file),
              communities: union(
                here.communities,
                file.communities ?? [],
                idKey,
              ),
              excludedFrequent: union(
                here.excludedFrequent,
                file.excludedFrequent ?? [],
                wordKey,
              ),
            },
      );
    },
  }),
  section<Partial<NotifyPrefs>>({
    id: "notifications",
    label: "Notification choices",
    stores: ["janus.notifyPrefs.v1"],
    read: () => only(getNotifyPrefs(), NOTIFY),
    check: (raw) => soundFields(raw, coerceNotifyPrefs(raw), NOTIFY),
    size: fieldCount,
    detail: changed(NOTIFY),
    restore: (file, mode) => {
      setNotifyPrefs(
        mode === "replace"
          ? file
          : whereUntouched(NOTIFY, getNotifyPrefs(), file),
      );
    },
  }),
  section<Partial<AiLensPolicy>>({
    id: "aiLens",
    label: "AI Lens choices",
    stores: ["janus.aiLensPolicy.v1"],
    read: () => only(getAiLensPolicy(), AI_LENS),
    check: (raw) => soundFields(raw, coerceAiLensPolicy(raw), AI_LENS),
    size: fieldCount,
    detail: changed(AI_LENS),
    restore: (file, mode) => {
      chooseAiLensPolicy(
        mode === "replace"
          ? file
          : whereUntouched(AI_LENS, getAiLensPolicy(), file),
      );
    },
  }),
];

/** What the file only has goes first: the oldest is what a full store drops. */
function addedTo<T>(
  file: Record<string, T>,
  mode: RestoreMode,
  here: Record<string, T>,
): Record<string, T> {
  if (mode === "replace") return file;
  const added = Object.entries(file).filter(([k]) => !(k in here));
  return { ...Object.fromEntries(added), ...here };
}

/** Every store a backup keeps, for the test that none is forgotten. */
export const BACKED_UP: readonly string[] = [
  ...new Set(SECTIONS.flatMap((s) => s.stores)),
];

/** Fields that mean nothing outside this install, or give away what you read. */
const INTERNAL: Record<string, readonly string[]> = {
  watches: ["id", "seenIds", "createdAt", "lastCheckedAt"],
  followedThreads: ["id"],
};

const ABOUT =
  "A backup of Janus's settings and lists. To put it back: Settings > Privacy & Data > Restore from a backup. Accounts, drafts and history aren't in it.";

/** The whole file. Throws when a store can't be read, rather than leave it out. */
export async function createBackup(
  settings: JanusSettings,
  opts: { now?: Date; version?: string | null } = {},
): Promise<string> {
  const now = opts.now ?? new Date();
  const contents: Dict = {};
  for (const s of SECTIONS) {
    // Checked as a file's is, so one just made never has damaged entries.
    const { value } = s.check(await s.read(settings), now.getTime());
    if (s.size(value) === 0) continue;
    const internal = INTERNAL[s.id];
    contents[s.id] =
      internal && Array.isArray(value)
        ? value.map((x: Dict) => without(x, ...internal))
        : value;
  }
  return JSON.stringify(
    {
      janusBackup: BACKUP_VERSION,
      about: ABOUT,
      made: now.toISOString(),
      madeWith: opts.version ?? null,
      contents,
    },
    null,
    2,
  );
}

/** "janus-backup-2026-12-29.json", by the phone's own calendar. */
export function backupFileName(now: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `janus-backup-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`;
}

/** Is this text a Janus backup, whole or not? Cheap: it reads the first line. */
export function looksLikeBackup(text: string): boolean {
  return /^\uFEFF?\s*\{\s*"janusBackup"\s*:/.test(text.slice(0, 200));
}

/** One part of a backup that can be restored. */
export interface BackupPart {
  id: string;
  label: string;
  detail: string;
  value: unknown;
}

export interface Backup {
  made: Date | null;
  /** The Janus version that made it. */
  madeWith: string | null;
  /** From a later file format: this version may not know all of it. */
  newer: boolean;
  parts: BackupPart[];
  /** How many entries were damaged, and are left out. */
  dropped: number;
}

export type ReadBackup =
  | { ok: true; backup: Backup }
  | { ok: false; reason: "notBackup" | "damaged" };

/** What a file or some text holds. Never throws. */
export function readBackup(text: string, now: number = Date.now()): ReadBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return {
      ok: false,
      reason: looksLikeBackup(text) ? "damaged" : "notBackup",
    };
  }
  if (!isDict(raw) || !("janusBackup" in raw))
    return { ok: false, reason: "notBackup" };
  const { contents, janusBackup: version } = raw;
  if (typeof version !== "number" || !isDict(contents))
    return { ok: false, reason: "damaged" };
  const at = typeof raw.made === "string" ? Date.parse(raw.made) : NaN;
  const made = at <= now ? at : now;
  const parts: BackupPart[] = [];
  let dropped = 0;
  for (const s of SECTIONS) {
    if (!(s.id in contents)) continue;
    try {
      const checked = s.check(contents[s.id], made);
      dropped += checked.dropped;
      if (s.size(checked.value) > 0)
        parts.push({
          id: s.id,
          label: s.label,
          detail: s.detail(checked.value),
          value: checked.value,
        });
    } catch {
      dropped++;
    }
  }
  if (parts.length === 0) return { ok: false, reason: "damaged" };
  return {
    ok: true,
    backup: {
      made: Number.isNaN(at) ? null : new Date(at),
      madeWith: typeof raw.madeWith === "string" ? raw.madeWith : null,
      newer: version > BACKUP_VERSION,
      parts,
      dropped,
    },
  };
}

/**
 * Put a backup's parts back, one by one: a part that can't be stored keeps what
 * you have, and doesn't stop the others. Returns the labels of those that
 * couldn't.
 */
export async function restoreBackup(
  backup: Backup,
  mode: RestoreMode,
  ctx: RestoreContext,
): Promise<string[]> {
  const failed: string[] = [];
  for (const part of backup.parts) {
    try {
      await SECTIONS.find((s) => s.id === part.id)?.restore(
        part.value,
        mode,
        ctx,
      );
    } catch {
      failed.push(part.label);
    }
  }
  return failed;
}

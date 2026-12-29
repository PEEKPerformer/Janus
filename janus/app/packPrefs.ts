import { createMMKV } from "react-native-mmkv";

/**
 * Plane-mode pack preferences — the user's chosen extent and contexts for the
 * scrape, persisted so the pack button always does what they set up once:
 * which contexts (Read Later / Saved / followed series / feed snapshot /
 * specific communities), how much of each (snapshot size, posts per
 * community, whether images come along), a size budget, and when to delete
 * it. MMKV: synchronous, no init step. Fields added later default in on read,
 * so older stored prefs migrate transparently.
 */

const store = createMMKV({ id: "janus.packPrefs.v1" });
const KEY = "prefs";
/**
 * Set once stored prefs have had Saved reset. The one-tap plan used to switch
 * Saved packing on for any signed-in user (and persist it), so a stored
 * `saved: true` from before this marker wasn't a choice — it reads as off
 * once, then whatever you toggle sticks.
 */
const SAVED_RESET_KEY = "savedReset.v1";
/**
 * Set once stored prefs have had auto-refresh moved to "background". It used
 * to default to "onOpen", which only continued a cut-off pack when you went
 * back to Plane Mode; a stored "onOpen" from before this marker was that
 * default, not a choice.
 */
const REFRESH_BUMP_KEY = "refreshBump.v1";
/** Most communities one pack visits (manual picks + auto-included favorites). */
export const COMMUNITY_CAP = 12;
/** How many of your favorites (pins, then Frequent) Plane Mode adds on its own. */
export const PACK_FREQUENT_LIMITS = [3, 6, 10] as const;
const EXCLUDED_CAP = 200;

export interface PackCommunity {
  /** Community JanusId. */
  id: string;
  handle: string;
  source: string;
}

/**
 * When Janus re-packs on its own (see shouldAutoRefresh). "off" = only the
 * manual button. "onOpen" = silently re-pack when you open Plane Mode and the
 * pack has gone stale (or got cut off). "background" (the default) = also, while
 * you browse the app: a stale pack refreshes and a cut-off one finishes itself
 * as soon as you're back online (a superset of onOpen).
 */
export type PackAutoRefresh = "off" | "onOpen" | "background";

/** Human labels for the auto-refresh modes — shared by Plane Mode and Settings. */
export const PACK_REFRESH_LABELS: Record<PackAutoRefresh, string> = {
  off: "Off",
  onOpen: "On open",
  background: "While browsing",
};

/**
 * Which listing the feed snapshot and every packed community fetch. A pack is
 * a frozen snapshot read with no way to load more comments, so settled threads
 * (Top) beat live ones (Hot, often hours old with a handful of comments).
 * "mix" = half Top this week, half Hot. Overrides each community's own sort.
 */
export type PackSort = "mix" | "hot" | "topDay" | "topWeek";

/** Short labels for the pack sorts (a segmented row). */
export const PACK_SORT_LABELS: Record<PackSort, string> = {
  mix: "Mix",
  hot: "Hot",
  topDay: "Top day",
  topWeek: "Top week",
};

const PACK_SORTS = Object.keys(PACK_SORT_LABELS) as PackSort[];

/**
 * Max sizes offered for a pack (MB; 0 = no limit). A ceiling, not a target:
 * with screen-sized images a thread is ~0.2 MB, so even the biggest plan
 * (200 feed posts per network, 12 communities x 100) lands near 350 MB. The
 * old 300 MB / 1 GB choices promised sizes no pack reached; stored values
 * snap to these on read.
 */
export const PACK_BUDGETS_MB = [100, 250, 500] as const;
/** Home-feed posts per network a pack can take. */
export const PACK_FEED_LIMITS = [25, 50, 100, 200] as const;
/** Posts per community a pack can take. */
export const PACK_COMMUNITY_LIMITS = [10, 25, 50, 100] as const;

/** A stored budget as one of {@link PACK_BUDGETS_MB}: the largest not above it. */
export function snapBudgetMB(mb: number): number {
  if (mb <= 0) return 0;
  const fit = PACK_BUDGETS_MB.filter((o) => o <= mb);
  return fit.length ? fit[fit.length - 1] : PACK_BUDGETS_MB[0];
}
/** Auto-delete choices (days; 0 = never). */
export const PACK_EXPIRE_DAYS = [0, 3, 7, 14] as const;

export interface PackPrefs {
  readLater: boolean;
  /** Each signed-in account's server-side Saved posts. */
  saved: boolean;
  series: boolean;
  feedSnapshot: boolean;
  /** Posts per network in the home-feed snapshot. */
  feedLimit: number;
  /** Specific communities to pack, beyond the home feed. */
  communities: PackCommunity[];
  /** Posts packed per chosen community. */
  communityLimit: number;
  /** The listing the feed snapshot and communities pack from. */
  packSort: PackSort;
  /**
   * Also pack your favorites — pinned communities, then the drawer's Frequent
   * list — resolved fresh at every pack (packCommunities.ts), so the pack
   * follows what you actually read. Manual picks always come first.
   */
  includeFrequent: boolean;
  /** How many favorites are auto-included (one of PACK_FREQUENT_LIMITS). */
  frequentLimit: number;
  /** Community ids the user switched off from the auto-included favorites. */
  excludedFrequent: string[];
  includeImages: boolean;
  /** Judge packed posts + top comments with AI Lens during the pack. */
  aiScan: boolean;
  /** Auto re-pack policy when the pack goes stale. */
  autoRefresh: PackAutoRefresh;
  /**
   * Routine automatic refreshes may use cellular data (else they wait for
   * Wi-Fi). Finishing a cut-off pack always goes ahead.
   */
  autoOnCellular: boolean;
  /**
   * Keep a pack on the phone: with none yet, the automatic refresh builds
   * the first one (else it only refreshes a pack you made). Offered on in
   * onboarding; deleting the pack turns it off.
   */
  keepPack: boolean;
  /** Stop adding threads once the pack reaches this size (MB; 0 = no limit). */
  budgetMB: number;
  /** Delete the pack this many days after it was packed (0 = never; online only). */
  expireDays: number;
}

export const DEFAULT_PACK_PREFS: PackPrefs = {
  readLater: true,
  saved: false,
  series: true,
  feedSnapshot: true,
  feedLimit: 50,
  communities: [],
  communityLimit: 25,
  packSort: "mix",
  includeFrequent: true,
  frequentLimit: 6,
  excludedFrequent: [],
  includeImages: true,
  aiScan: false,
  autoRefresh: "background",
  autoOnCellular: false,
  keepPack: false,
  budgetMB: 0,
  expireDays: 0,
};

const nonNegative = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;

const flag = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;

/** A stored amount, no higher than the most a pack offers. */
const amount = (v: unknown, most: number, fallback: number): number =>
  typeof v === "number" && v > 0 ? Math.min(most, Math.round(v)) : fallback;

/** Whatever was stored (or is in a backup), with every field made safe. */
export function coercePackPrefs(raw: unknown): PackPrefs {
  const parsed = (raw && typeof raw === "object" ? raw : {}) as Partial<
    Record<keyof PackPrefs, unknown>
  >;
  const d = DEFAULT_PACK_PREFS;
  return {
    readLater: flag(parsed.readLater, d.readLater),
    saved: flag(parsed.saved, d.saved),
    series: flag(parsed.series, d.series),
    feedSnapshot: flag(parsed.feedSnapshot, d.feedSnapshot),
    feedLimit: amount(
      parsed.feedLimit,
      Math.max(...PACK_FEED_LIMITS),
      d.feedLimit,
    ),
    communities: Array.isArray(parsed.communities)
      ? parsed.communities.filter(
          (c): c is PackCommunity =>
            !!c &&
            [c.id, c.handle, c.source].every((x) => typeof x === "string"),
        )
      : [],
    communityLimit: amount(
      parsed.communityLimit,
      Math.max(...PACK_COMMUNITY_LIMITS),
      d.communityLimit,
    ),
    // Prefs from before auto-inclusion existed have no key: default ON (the
    // feature is the point — favorites pack without picking them by hand).
    includeFrequent: flag(parsed.includeFrequent, d.includeFrequent),
    frequentLimit: (PACK_FREQUENT_LIMITS as readonly number[]).includes(
      parsed.frequentLimit as number,
    )
      ? (parsed.frequentLimit as number)
      : d.frequentLimit,
    excludedFrequent: Array.isArray(parsed.excludedFrequent)
      ? parsed.excludedFrequent.filter(
          (x): x is string => typeof x === "string",
        )
      : [],
    includeImages: flag(parsed.includeImages, d.includeImages),
    aiScan: flag(parsed.aiScan, d.aiScan),
    packSort: PACK_SORTS.includes(parsed.packSort as PackSort)
      ? (parsed.packSort as PackSort)
      : d.packSort,
    autoRefresh:
      parsed.autoRefresh === "off" ||
      parsed.autoRefresh === "onOpen" ||
      parsed.autoRefresh === "background"
        ? parsed.autoRefresh
        : d.autoRefresh,
    autoOnCellular: parsed.autoOnCellular === true,
    keepPack: parsed.keepPack === true,
    budgetMB: snapBudgetMB(nonNegative(parsed.budgetMB, d.budgetMB)),
    expireDays: nonNegative(parsed.expireDays, d.expireDays),
  };
}

export function getPackPrefs(): PackPrefs {
  try {
    const raw = store.getString(KEY);
    if (!raw) return { ...DEFAULT_PACK_PREFS };
    const parsed = JSON.parse(raw) as Partial<PackPrefs>;
    if (store.getString(SAVED_RESET_KEY) !== "1") {
      parsed.saved = false;
      store.set(KEY, JSON.stringify(parsed));
      store.set(SAVED_RESET_KEY, "1");
    }
    if (store.getString(REFRESH_BUMP_KEY) !== "1") {
      if (parsed.autoRefresh === "onOpen") parsed.autoRefresh = "background";
      store.set(KEY, JSON.stringify(parsed));
      store.set(REFRESH_BUMP_KEY, "1");
    }
    return coercePackPrefs(parsed);
  } catch {
    return { ...DEFAULT_PACK_PREFS };
  }
}

export function setPackPrefs(patch: Partial<PackPrefs>): PackPrefs {
  const next = { ...getPackPrefs(), ...patch };
  next.communities = next.communities.slice(0, COMMUNITY_CAP);
  next.excludedFrequent = [...new Set(next.excludedFrequent)].slice(
    0,
    EXCLUDED_CAP,
  );
  try {
    store.set(KEY, JSON.stringify(next));
    store.set(SAVED_RESET_KEY, "1");
    store.set(REFRESH_BUMP_KEY, "1");
  } catch {
    /* best-effort */
  }
  for (const l of [...listeners]) l();
  return next;
}

const listeners = new Set<() => void>();

/** Told of every change, so Plane Mode hears of one made elsewhere. */
export function subscribePackPrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Toggle a community in the pack list; returns the new prefs. */
export function togglePackCommunity(c: PackCommunity): PackPrefs {
  const prefs = getPackPrefs();
  const has = prefs.communities.some((x) => x.id === c.id);
  return setPackPrefs({
    communities: has
      ? prefs.communities.filter((x) => x.id !== c.id)
      : [...prefs.communities, c],
  });
}

/** Stop auto-including one favorite (newest exclusion first). */
export function excludeFrequentCommunity(id: string): PackPrefs {
  const prefs = getPackPrefs();
  return setPackPrefs({
    excludedFrequent: [id, ...prefs.excludedFrequent.filter((x) => x !== id)],
  });
}

/** Undo {@link excludeFrequentCommunity} for one id, or for all when omitted. */
export function restoreFrequentCommunities(id?: string): PackPrefs {
  const prefs = getPackPrefs();
  return setPackPrefs({
    excludedFrequent:
      id === undefined ? [] : prefs.excludedFrequent.filter((x) => x !== id),
  });
}

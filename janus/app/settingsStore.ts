import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";
import type { JanusId } from "../core/ids";

/**
 * Unified app preferences. The whole point of Janus is one settings surface that
 * BOTH sources obey — so a single "default sort" or "blur NSFW" toggle is read by
 * the Reddit and Lemmy adapters alike, never forked per source. The few things
 * that are intrinsically per-origin (which account, which instance) live in
 * {@link ./accountStore}; everything here is source-agnostic behaviour/appearance.
 *
 * Persisted as one JSON blob in MMKV (synchronous, so every write lands in
 * call order and a launch can read settings before the first frame). Older
 * builds kept the blob in the Keychain (SecureStore); {@link migrateSettings}
 * copies it over exactly once. Unknown/missing fields fall back to
 * {@link DEFAULT_SETTINGS}, so adding a field later is forward-compatible with
 * an old stored blob.
 */

export type PostLayout = "compact" | "comfortable";
export type Appearance = "system" | "light" | "dark";
export type FeedMode = "subscribed" | "all" | "local";
export type TimeWindow = "hour" | "day" | "week" | "month" | "year" | "all";
export type LinkHandling = "in-app" | "browser";
/** When Janus holds back on pictures and video ({@link ../ui/dataSaver}). */
export type DataSaver = "off" | "cellular" | "always";
/**
 * How the unified ("All") feed blends Reddit vs Lemmy. "balanced" is a 1:1
 * round-robin; the others bias the interleave toward one side (≈3:1) for people
 * whose centre of gravity is one network. Single-source feeds ignore this.
 */
export type FeedMix = "balanced" | "reddit" | "lemmy";
/** Which sources the root feed opens on: both merged, or just one. */
export type DefaultScope = "all" | "reddit" | "lemmy";
/** What a feed opens as when it has no per-community override. */
export type FeedView = "list" | "gallery";

/** Actions a swipe slot can map to. Limited to what the feed can actually do. */
export type SwipeActionId = "none" | "upvote" | "downvote" | "save";

/**
 * Four graduated swipe slots (Apollo/Voyager/Hydra-style): right & left, each a
 * short and a long throw. Right defaults to vote, left to save — but every slot
 * is user-remappable.
 */
export interface SwipeConfig {
  rightShort: SwipeActionId;
  rightLong: SwipeActionId;
  leftShort: SwipeActionId;
  leftLong: SwipeActionId;
}

/** Comment swipe slots also reply and collapse (comment-only actions). */
export type CommentSwipeActionId =
  | SwipeActionId
  | "reply"
  | "collapse"
  | "collapseThread";

/** The four swipe slots for comment rows in a thread (separate from posts). */
export interface CommentSwipeConfig {
  rightShort: CommentSwipeActionId;
  rightLong: CommentSwipeActionId;
  leftShort: CommentSwipeActionId;
  leftLong: CommentSwipeActionId;
}

export interface PostFilters {
  /** Case-insensitive keywords; a post matching any is hidden. */
  keywords: string[];
  /** JanusIds of communities whose posts are hidden everywhere. */
  mutedCommunities: JanusId[];
  /** JanusIds of authors whose posts are hidden everywhere. */
  mutedUsers: JanusId[];
  /**
   * Human handle per muted id, captured when muting ("r/privacy",
   * "asklemmy@lemmy.ml", "alice@lemmy.world"). Lemmy ids are numeric and
   * instance-local, so this is the only way Settings can name a mute — and the
   * federation-stable address {@link ../ui/postFilters} matches on so a mute
   * holds when the same community arrives through another instance.
   * Optional in the type (literal filters in tests/callers), always set by
   * {@link coerceSettings}.
   */
  mutedLabels?: Record<string, string>;
  /** Match keywords as whole words ("art" no longer hides "party"). */
  wholeWords?: boolean;
}

/** Where a thread's button for the next top-level comment sits. */
export type JumpButtonPlace = "right" | "left" | "hidden";

/** Which browser external links open in when linkHandling is "browser". */
export type ExternalBrowser = "default" | "chrome" | "firefox";

export interface JanusSettings {
  // Appearance
  postLayout: PostLayout;
  appearance: Appearance;
  /** Custom accent hex ("#rrggbb") or "" for the default. */
  themeAccent: string;
  /** True-black backgrounds in dark mode (OLED). */
  oledBlack: boolean;
  fontScale: number;
  blurNsfw: boolean;
  /**
   * Reveal NSFW media in the full-screen gallery/reel without per-image taps.
   * Only meaningful while blurNsfw is on; the reel's eye toggle flips this.
   */
  revealNsfwInReel: boolean;
  /** Blur spoiler-marked content (independent of NSFW). */
  blurSpoilers: boolean;
  /** Max lines a post title shows in the feed (1–6). */
  titleMaxLines: number;
  /** Autoplay feed videos (muted) instead of tap-to-play. */
  autoplayVideo: boolean;
  /**
   * Use less data: smaller pictures, nothing plays or is fetched ahead by
   * itself. Plane Mode packs have their own rule for cellular.
   */
  dataSaver: DataSaver;
  /**
   * The Reel (TikTok mode) opens muted. Off by default: Reel videos play
   * with sound, like TikTok. The rail's mute button overrides it for the
   * rest of the app session (ui/mediaAudio.ts).
   */
  reelStartsMuted: boolean;
  /** Global default for list vs gallery (a feed's own choice wins). */
  defaultFeedView: FeedView;
  /**
   * The home feed's own choice, made in its ⋯ menu; null follows
   * `defaultFeedView`. Kept here, not with the other feeds' (communityPrefs),
   * because home paints first and settings are read synchronously.
   */
  homeFeedView: FeedView | null;
  // Feed behaviour
  defaultFeed: FeedMode;
  feedMix: FeedMix;
  /** Sources the root feed opens on (onboarding writes it from "Where do you read?"). */
  defaultScope: DefaultScope;
  defaultPostSort: string;
  topTimeWindow: TimeWindow;
  defaultCommentSort: string;
  hideNsfw: boolean;
  /**
   * Keep NSFW communities out of the drawer's Frequent list (and so out of
   * Plane Mode's auto-included favorites). Pins are unaffected. Default on;
   * "Hide NSFW posts" implies it.
   */
  hideNsfwFromFrequent: boolean;
  /**
   * Let Frequent (and so Plane Mode's auto picks) learn from your own posts,
   * comments and upvotes, fetched for your signed-in accounts and scored on
   * this device (app/historyAffinity). Default on.
   */
  historyFrequent: boolean;
  /** Keep NSFW threads out of History (and out of new-comment tracking). */
  excludeNsfwFromHistory: boolean;
  /** Leave read posts out of feeds (from the next refresh). */
  hideSeenPosts: boolean;
  /** A post scrolled past the top of a feed counts as read. */
  markReadOnScroll: boolean;
  /** Remember the last sort you used per community. */
  rememberCommunitySort: boolean;
  /** Start AutoModerator comments collapsed. */
  collapseAutoModerator: boolean;
  /** Open threads with only the top-level comments, their replies folded. */
  startRepliesFolded: boolean;
  /** The jump button in threads. Dragging it across writes this too. */
  jumpButton: JumpButtonPlace;
  /** Show the classic inline action row (vote · reply · …) under each comment. */
  showCommentActionBar: boolean;
  /** Six distinct hues for comment nesting rails instead of the neutral ramp. */
  colorfulThreadLines: boolean;
  /**
   * Give every commenter in a thread a stable color derived from their name,
   * so the same person is the same color throughout a back-and-forth.
   */
  colorizeUsernames: boolean;
  /**
   * OPT-IN usage analytics (PostHog): anonymous screen views, feed load
   * timings, and error codes — never content, usernames, or community names.
   * Off by default; the analytics client isn't even constructed until this
   * is true. See janus/app/analytics.ts.
   */
  shareUsageData: boolean;
  /** Two-pane feed + detail layout on wide screens (iPad). */
  splitView: boolean;
  /**
   * iPad, full-width windows: the persistent community sidebar is hidden
   * (the feed header's sidebar button toggles it; the drawer still slides in).
   */
  sidebarHidden: boolean;
  /** Collapse the same content reposted across communities/networks into one card. */
  collapseCrossNetwork: boolean;
  /**
   * Hacker News in the drawer and in search.
   * Off, it's nowhere, though a link to it still opens in Janus.
   */
  hackerNews: boolean;
  /**
   * Mix the Hacker News front page into the merged home feed, whether that's
   * showing Subscribed or All. Only while `hackerNews` is on.
   */
  hackerNewsInAll: boolean;
  /**
   * Say when a link post you open was discussed on Hacker News. Finding out
   * tells its search (Algolia) which links you open, so it's yours to turn
   * on. Only while `hackerNews` is on.
   */
  hackerNewsLookup: boolean;
  /**
   * Recover content Reddit no longer serves from public archives (Arctic Shift /
   * PullPush): reconstruct a hidden profile's history and fill in
   * `[removed]`/`[deleted]` comment bodies in threads. Off by default — opt-in,
   * since it reaches a third-party service. Reddit-only.
   */
  archiveRecovery: boolean;
  // General
  linkHandling: LinkHandling;
  externalBrowser: ExternalBrowser;
  readerMode: boolean;
  haptics: boolean;
  // Gestures
  swipe: SwipeConfig;
  commentSwipe: CommentSwipeConfig;
  // Filters & blocks
  filters: PostFilters;
}

/**
 * Whether NSFW media is covered until tapped. Hiding NSFW posts implies it:
 * they only leave feeds, and one can still turn up on a profile, in Saved or
 * behind a link.
 */
export const blursNsfw = (
  s: Pick<JanusSettings, "blurNsfw" | "hideNsfw">,
): boolean => s.blurNsfw || s.hideNsfw;

/** Whether the full-screen gallery skips that cover (never while hiding). */
export const revealsNsfwInReel = (
  s: Pick<JanusSettings, "revealNsfwInReel" | "hideNsfw">,
): boolean => s.revealNsfwInReel && !s.hideNsfw;

/** Hydra-style comment defaults: right votes, left replies / collapses. */
export const DEFAULT_COMMENT_SWIPE: CommentSwipeConfig = {
  rightShort: "upvote",
  rightLong: "downvote",
  leftShort: "reply",
  leftLong: "collapse",
};

export const DEFAULT_SWIPE: SwipeConfig = {
  rightShort: "upvote",
  rightLong: "downvote",
  leftShort: "save",
  leftLong: "none",
};

export const DEFAULT_SETTINGS: JanusSettings = {
  postLayout: "compact",
  appearance: "system",
  themeAccent: "",
  oledBlack: false,
  fontScale: 1,
  blurNsfw: true,
  revealNsfwInReel: false,
  blurSpoilers: true,
  titleMaxLines: 3,
  autoplayVideo: false,
  dataSaver: "off",
  reelStartsMuted: false,
  defaultFeedView: "list",
  homeFeedView: null,
  defaultFeed: "subscribed",
  feedMix: "balanced",
  defaultScope: "all",
  defaultPostSort: "hot",
  topTimeWindow: "day",
  defaultCommentSort: "top",
  hideNsfw: false,
  hideNsfwFromFrequent: true,
  historyFrequent: true,
  excludeNsfwFromHistory: false,
  hideSeenPosts: false,
  markReadOnScroll: false,
  rememberCommunitySort: true,
  collapseAutoModerator: false,
  startRepliesFolded: false,
  jumpButton: "right",
  showCommentActionBar: false,
  colorfulThreadLines: false,
  colorizeUsernames: true,
  shareUsageData: false,
  splitView: true,
  sidebarHidden: false,
  collapseCrossNetwork: true,
  hackerNews: true,
  hackerNewsInAll: false,
  hackerNewsLookup: false,
  archiveRecovery: false,
  linkHandling: "in-app",
  externalBrowser: "default",
  readerMode: false,
  haptics: true,
  swipe: { ...DEFAULT_SWIPE },
  commentSwipe: { ...DEFAULT_COMMENT_SWIPE },
  filters: {
    keywords: [],
    mutedCommunities: [],
    mutedUsers: [],
    mutedLabels: {},
    wholeWords: false,
  },
};

/** Legacy Keychain key (pre-MMKV); read once by {@link migrateSettings}. */
const LEGACY_KEY = "janus.settings.v1";
const store = createMMKV({ id: "janus.settings.v2" });
const KEY = "settings";
/** Set once the legacy blob has been read successfully (or found absent). */
const MIGRATED_KEY = "migratedFromKeychain";
/** Set once the legacy Keychain blob has been deleted after a verified migration. */
const LEGACY_DROPPED_KEY = "legacyKeychainDropped";

const FONT_MIN = 0.85;
const FONT_MAX = 1.4;

const SWIPE_ACTIONS: readonly SwipeActionId[] = [
  "none",
  "upvote",
  "downvote",
  "save",
];

function clampFont(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return 1;
  return Math.min(FONT_MAX, Math.max(FONT_MIN, n));
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : [];
}

function asStringRecord(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>))
    if (typeof val === "string" && val) out[k] = val;
  return out;
}

function coerceSwipe(v: unknown): SwipeConfig {
  const o = (v ?? {}) as Record<string, unknown>;
  const pick = (k: keyof SwipeConfig): SwipeActionId =>
    SWIPE_ACTIONS.includes(o[k] as SwipeActionId)
      ? (o[k] as SwipeActionId)
      : DEFAULT_SWIPE[k];
  return {
    rightShort: pick("rightShort"),
    rightLong: pick("rightLong"),
    leftShort: pick("leftShort"),
    leftLong: pick("leftLong"),
  };
}

const COMMENT_SWIPE_ACTIONS: readonly CommentSwipeActionId[] = [
  ...SWIPE_ACTIONS,
  "reply",
  "collapse",
  "collapseThread",
];

function coerceCommentSwipe(v: unknown): CommentSwipeConfig {
  const o = (v ?? {}) as Record<string, unknown>;
  const pick = (k: keyof CommentSwipeConfig): CommentSwipeActionId =>
    COMMENT_SWIPE_ACTIONS.includes(o[k] as CommentSwipeActionId)
      ? (o[k] as CommentSwipeActionId)
      : DEFAULT_COMMENT_SWIPE[k];
  return {
    rightShort: pick("rightShort"),
    rightLong: pick("rightLong"),
    leftShort: pick("leftShort"),
    leftLong: pick("leftLong"),
  };
}

/**
 * Merge a stored (possibly partial / older-shape) blob over the defaults and
 * coerce every field to a safe value. Never throws — a corrupt blob yields
 * defaults, so the app always boots.
 */
export function coerceSettings(raw: unknown): JanusSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const oneOf = <T extends string>(
    v: unknown,
    allowed: readonly T[],
    fb: T,
  ): T => (allowed.includes(v as T) ? (v as T) : fb);
  return {
    postLayout: oneOf(
      o.postLayout,
      ["compact", "comfortable"] as const,
      "compact",
    ),
    appearance: oneOf(
      o.appearance,
      ["system", "light", "dark"] as const,
      "system",
    ),
    themeAccent:
      typeof o.themeAccent === "string" &&
      /^#?[0-9a-fA-F]{6}$/.test(o.themeAccent)
        ? o.themeAccent
        : "",
    oledBlack: typeof o.oledBlack === "boolean" ? o.oledBlack : false,
    fontScale: clampFont(o.fontScale),
    blurNsfw: typeof o.blurNsfw === "boolean" ? o.blurNsfw : true,
    revealNsfwInReel:
      typeof o.revealNsfwInReel === "boolean" ? o.revealNsfwInReel : false,
    blurSpoilers: typeof o.blurSpoilers === "boolean" ? o.blurSpoilers : true,
    titleMaxLines:
      typeof o.titleMaxLines === "number"
        ? Math.min(6, Math.max(1, Math.round(o.titleMaxLines)))
        : 3,
    autoplayVideo:
      typeof o.autoplayVideo === "boolean" ? o.autoplayVideo : false,
    dataSaver: oneOf(
      o.dataSaver,
      ["off", "cellular", "always"] as const,
      "off",
    ),
    reelStartsMuted:
      typeof o.reelStartsMuted === "boolean" ? o.reelStartsMuted : false,
    defaultFeedView: oneOf(
      o.defaultFeedView,
      ["list", "gallery"] as const,
      "list",
    ),
    homeFeedView:
      o.homeFeedView === "list" || o.homeFeedView === "gallery"
        ? o.homeFeedView
        : null,
    defaultFeed: oneOf(
      o.defaultFeed,
      ["subscribed", "all", "local"] as const,
      "subscribed",
    ),
    feedMix: oneOf(
      o.feedMix,
      ["balanced", "reddit", "lemmy"] as const,
      "balanced",
    ),
    defaultScope: oneOf(
      o.defaultScope,
      ["all", "reddit", "lemmy"] as const,
      "all",
    ),
    defaultPostSort:
      typeof o.defaultPostSort === "string" ? o.defaultPostSort : "hot",
    topTimeWindow: oneOf(
      o.topTimeWindow,
      ["hour", "day", "week", "month", "year", "all"] as const,
      "day",
    ),
    defaultCommentSort:
      typeof o.defaultCommentSort === "string" ? o.defaultCommentSort : "top",
    hideNsfw: typeof o.hideNsfw === "boolean" ? o.hideNsfw : false,
    hideNsfwFromFrequent:
      typeof o.hideNsfwFromFrequent === "boolean"
        ? o.hideNsfwFromFrequent
        : true,
    historyFrequent:
      typeof o.historyFrequent === "boolean" ? o.historyFrequent : true,
    excludeNsfwFromHistory:
      typeof o.excludeNsfwFromHistory === "boolean"
        ? o.excludeNsfwFromHistory
        : false,
    hideSeenPosts:
      typeof o.hideSeenPosts === "boolean" ? o.hideSeenPosts : false,
    markReadOnScroll:
      typeof o.markReadOnScroll === "boolean" ? o.markReadOnScroll : false,
    rememberCommunitySort:
      typeof o.rememberCommunitySort === "boolean"
        ? o.rememberCommunitySort
        : true,
    collapseAutoModerator:
      typeof o.collapseAutoModerator === "boolean"
        ? o.collapseAutoModerator
        : false,
    startRepliesFolded:
      typeof o.startRepliesFolded === "boolean" ? o.startRepliesFolded : false,
    jumpButton: oneOf(
      o.jumpButton,
      ["right", "left", "hidden"] as const,
      "right",
    ),
    showCommentActionBar:
      typeof o.showCommentActionBar === "boolean"
        ? o.showCommentActionBar
        : false,
    colorfulThreadLines:
      typeof o.colorfulThreadLines === "boolean"
        ? o.colorfulThreadLines
        : false,
    colorizeUsernames:
      typeof o.colorizeUsernames === "boolean" ? o.colorizeUsernames : true,
    shareUsageData:
      typeof o.shareUsageData === "boolean" ? o.shareUsageData : false,
    splitView: typeof o.splitView === "boolean" ? o.splitView : true,
    sidebarHidden:
      typeof o.sidebarHidden === "boolean" ? o.sidebarHidden : false,
    collapseCrossNetwork:
      typeof o.collapseCrossNetwork === "boolean"
        ? o.collapseCrossNetwork
        : true,
    hackerNews: typeof o.hackerNews === "boolean" ? o.hackerNews : true,
    hackerNewsInAll:
      typeof o.hackerNewsInAll === "boolean" ? o.hackerNewsInAll : false,
    hackerNewsLookup:
      typeof o.hackerNewsLookup === "boolean" ? o.hackerNewsLookup : false,
    archiveRecovery:
      typeof o.archiveRecovery === "boolean" ? o.archiveRecovery : false,
    linkHandling: oneOf(
      o.linkHandling,
      ["in-app", "browser"] as const,
      "in-app",
    ),
    externalBrowser: oneOf(
      o.externalBrowser,
      ["default", "chrome", "firefox"] as const,
      "default",
    ),
    readerMode: typeof o.readerMode === "boolean" ? o.readerMode : false,
    haptics: typeof o.haptics === "boolean" ? o.haptics : true,
    swipe: coerceSwipe(o.swipe),
    commentSwipe: coerceCommentSwipe(o.commentSwipe),
    filters: coerceFilters(o.filters),
  };
}

function coerceFilters(raw: unknown): PostFilters {
  const f = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const mutedCommunities = asStringArray(f.mutedCommunities) as JanusId[];
  const mutedUsers = asStringArray(f.mutedUsers) as JanusId[];
  // Labels only for ids still muted — unmuting elsewhere can't leave orphans.
  const live = new Set<string>([...mutedCommunities, ...mutedUsers]);
  const labels = asStringRecord(f.mutedLabels);
  const mutedLabels: Record<string, string> = {};
  for (const [id, label] of Object.entries(labels))
    if (live.has(id)) mutedLabels[id] = label;
  return {
    keywords: asStringArray(f.keywords),
    mutedCommunities,
    mutedUsers,
    mutedLabels,
    wholeWords: typeof f.wholeWords === "boolean" ? f.wholeWords : false,
  };
}

/**
 * First-run evidence: has this install ever run a settings-aware build? True
 * when MMKV holds the migration marker or a settings blob. Must be read before
 * {@link migrateSettings} first runs (it writes the marker even on a fresh
 * install). Never throws.
 */
export function hasPriorSettings(): boolean {
  try {
    return store.getString(MIGRATED_KEY) === "1" || !!store.getString(KEY);
  } catch {
    return false;
  }
}

/**
 * First-run evidence: the pre-MMKV Keychain settings blob is still present
 * (an upgrade from a build that predates MMKV settings). Never throws.
 */
export async function hasLegacyKeychainSettings(): Promise<boolean> {
  try {
    return !!(await SecureStore.getItemAsync(LEGACY_KEY));
  } catch {
    return false;
  }
}

/**
 * Synchronous read of the MMKV blob. Returns null when the one-time Keychain
 * migration hasn't completed yet (the caller must await {@link loadSettings}),
 * so a fresh MMKV store is never mistaken for "the user has no settings".
 */
export function readSettingsSync(): JanusSettings | null {
  try {
    if (store.getString(MIGRATED_KEY) !== "1") return null;
    const raw = store.getString(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return coerceSettings(JSON.parse(raw));
  } catch {
    // A corrupt blob is unrecoverable either way; boot with defaults.
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * One-time copy of the legacy Keychain blob into MMKV.
 *
 * - MMKV already holding settings wins outright: they were written by a later
 *   session (one whose Keychain read failed, or whose marker write did), so
 *   they're newer than the frozen Keychain copy and are never re-migrated over.
 * - The migrated marker is written ONLY after the Keychain read succeeded
 *   (value or genuinely absent): a transient Keychain failure leaves it unset
 *   so the next launch retries, instead of the defaults this session started
 *   from silently becoming the user's settings forever.
 * - Once the MMKV copy is verified, the legacy Keychain key is deleted. The
 *   Keychain survives uninstall and MMKV doesn't, so a kept "backup" would be
 *   re-migrated on every reinstall — resurrecting old mutes and analytics
 *   consent the user has since changed.
 */
export async function migrateSettings(): Promise<JanusSettings> {
  if (mmkvHasSettings()) {
    const current = readMmkvBlob();
    try {
      store.set(MIGRATED_KEY, "1");
    } catch {
      /* best-effort; MMKV still wins next launch */
    }
    await dropLegacySettingsBackup();
    return current;
  }
  let legacy: string | null;
  try {
    legacy = await SecureStore.getItemAsync(LEGACY_KEY);
  } catch {
    return readMmkvBlob();
  }
  // A write may have landed while the Keychain read was in flight.
  if (mmkvHasSettings()) return migrateSettings();
  let next: JanusSettings;
  try {
    next = legacy ? coerceSettings(JSON.parse(legacy)) : readMmkvBlob();
  } catch {
    next = readMmkvBlob();
  }
  const serialized = JSON.stringify(next);
  try {
    store.set(KEY, serialized);
    store.set(MIGRATED_KEY, "1");
  } catch {
    return next; /* best-effort; retried next launch, legacy key kept */
  }
  await dropLegacySettingsBackup();
  return next;
}

/**
 * Delete the legacy Keychain blob — only once MMKV verifiably holds the
 * migrated settings (blob + marker read back). Also run on boot for installs
 * that migrated under the old keep-a-backup behaviour. Never throws.
 */
export async function dropLegacySettingsBackup(): Promise<void> {
  try {
    if (store.getString(LEGACY_DROPPED_KEY) === "1") return;
    if (store.getString(MIGRATED_KEY) !== "1" || !mmkvHasSettings()) return;
    coerceSettings(JSON.parse(store.getString(KEY)!));
    await SecureStore.deleteItemAsync(LEGACY_KEY);
    store.set(LEGACY_DROPPED_KEY, "1");
  } catch {
    /* Keychain unavailable or MMKV unreadable: keep it, retry next launch */
  }
}

function mmkvHasSettings(): boolean {
  try {
    return !!store.getString(KEY);
  } catch {
    return false;
  }
}

/** Whatever MMKV holds right now, ignoring the migration marker. */
function readMmkvBlob(): JanusSettings {
  try {
    const raw = store.getString(KEY);
    return raw ? coerceSettings(JSON.parse(raw)) : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function loadSettings(): Promise<JanusSettings> {
  return readSettingsSync() ?? migrateSettings();
}

/**
 * Persist the whole blob. Synchronous under the hood (MMKV), so consecutive
 * saves land in call order — no read-merge-write race between two quick
 * toggles. Kept async in signature for existing callers.
 */
export function saveSettingsSync(settings: JanusSettings): void {
  try {
    store.set(KEY, JSON.stringify(settings));
  } catch {
    /* best-effort: the in-memory copy stays authoritative this session */
  }
}

export async function saveSettings(settings: JanusSettings): Promise<void> {
  saveSettingsSync(settings);
}

let updateChain: Promise<unknown> = Promise.resolve();

/**
 * Read, apply a shallow patch, persist, and return the merged settings.
 * Calls are chained, so concurrent updates (which may each have to await the
 * one-time migration) apply one after another instead of racing.
 */
export function updateSettings(
  patch: Partial<JanusSettings>,
): Promise<JanusSettings> {
  const run = updateChain.then(async () => {
    const current = await loadSettings();
    const next = coerceSettings({ ...current, ...patch });
    saveSettingsSync(next);
    return next;
  });
  updateChain = run.catch(() => undefined);
  return run;
}

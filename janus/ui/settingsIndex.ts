/**
 * Settings information architecture + search index.
 *
 * Settings is a root page plus one native-stack sub-page per area (route
 * `SettingsPage: { page }`). {@link SETTINGS_PAGES} names every sub-page;
 * {@link SETTINGS_INDEX} lists every individual setting with the page it
 * lives on and extra search words, so the root page's search field can jump
 * straight to "blur", "swipe", "oled", … ({@link searchSettings}).
 *
 * Keep entries in sync when adding a row to a page — settingsSearch.test
 * renders every page and checks that each entry has a row to land on.
 */
import { hasPangramModel } from "../app/pangramModel";
import type { IoniconName } from "./components/IconButton";
import { isPadDevice } from "./layout";

export type SettingsPageId =
  | "accounts"
  | "feed"
  | "comments"
  | "groups"
  | "group"
  | "gestures"
  | "appearance"
  | "filters"
  | "aiAutoMute"
  | "sensitive"
  | "media"
  | "notifications"
  | "privacy"
  | "about";

export interface SettingsPageMeta {
  title: string;
  icon: IoniconName;
}

export const SETTINGS_PAGES: Record<SettingsPageId, SettingsPageMeta> = {
  accounts: { title: "Accounts & Instances", icon: "people-outline" },
  feed: { title: "Feed", icon: "newspaper-outline" },
  comments: { title: "Comments", icon: "chatbubbles-outline" },
  groups: { title: "Custom feeds", icon: "albums-outline" },
  group: { title: "Custom feed", icon: "albums-outline" },
  gestures: { title: "Gestures", icon: "hand-left-outline" },
  appearance: { title: "Appearance", icon: "color-palette-outline" },
  filters: { title: "Muted & Filtered", icon: "eye-off-outline" },
  aiAutoMute: { title: "Auto-muted by AI Lens", icon: "sparkles-outline" },
  sensitive: { title: "Sensitive Content", icon: "warning-outline" },
  media: { title: "Media & Links", icon: "play-circle-outline" },
  notifications: { title: "Notifications", icon: "notifications-outline" },
  privacy: { title: "Privacy & Data", icon: "shield-checkmark-outline" },
  about: { title: "About", icon: "information-circle-outline" },
};

/** Screens outside Settings that a search hit can open directly. */
export type SettingsExternalRoute =
  | "AiLens"
  | "PlaneMode"
  | "History"
  | "Stats";

/** The screens among them that hold settings, as a result names them. */
const ROUTE_META: Partial<Record<SettingsExternalRoute, SettingsPageMeta>> = {
  AiLens: { title: "AI Lens", icon: "scan-outline" },
  PlaneMode: { title: "Plane Mode", icon: "airplane-outline" },
};

export interface SettingsIndexEntry {
  /** Stable id (also the result row's testID suffix). */
  id: string;
  /** The row's label as shown on its page. */
  label: string;
  /** Where it lives: a sub-page, the root page itself, or another screen. */
  page: SettingsPageId | "root";
  route?: SettingsExternalRoute;
  /**
   * What the page calls the row (or section) to scroll to, when that isn't
   * `label`: a result is read without its page around it, so it may need more
   * words ("Reset swipe actions" for the Gestures page's "Reset to defaults").
   */
  highlight?: string;
  /** Synonyms and related words (lowercase). */
  keywords?: string[];
  /** The row only exists on iPad (its page hides it elsewhere). */
  padOnly?: boolean;
  /** The row only exists once the AI Lens model is installed. */
  needsAiModel?: boolean;
}

export const SETTINGS_INDEX: readonly SettingsIndexEntry[] = [
  // Accounts & Instances
  {
    id: "accounts.reddit",
    label: "Reddit account",
    page: "accounts",
    highlight: "Reddit",
    keywords: ["sign in", "log in", "login", "log out", "logout", "user"],
  },
  {
    id: "accounts.lemmy",
    label: "Lemmy accounts",
    page: "accounts",
    highlight: "Lemmy",
    keywords: [
      "sign in",
      "log in",
      "login",
      "log out",
      "logout",
      "user",
      "fediverse",
    ],
  },
  {
    id: "accounts.addInstance",
    label: "Add Lemmy instance",
    page: "accounts",
    keywords: ["server", "instance", "browse", "hexbear", "lemmy.world"],
  },
  {
    id: "accounts.homeInstance",
    label: "Home instance",
    page: "accounts",
    highlight: "Lemmy",
    keywords: ["default instance", "home", "lemmy", "server", "make home"],
  },
  {
    id: "accounts.removeInstance",
    label: "Remove instance",
    page: "accounts",
    highlight: "Lemmy",
    keywords: ["server", "delete", "forget"],
  },
  {
    id: "accounts.hackerNews",
    label: "Hacker News",
    page: "accounts",
    keywords: ["hn", "ycombinator", "y combinator", "source", "drawer"],
  },
  {
    id: "accounts.hackerNewsInAll",
    label: "Show in the All feed",
    page: "accounts",
    keywords: ["hacker news", "hn", "merge", "mix", "front page", "home feed"],
  },
  {
    id: "accounts.hackerNewsLookup",
    label: "Find discussions of links",
    page: "accounts",
    keywords: ["hacker news", "hn", "discussed", "algolia", "privacy"],
  },
  // Feed
  {
    id: "feed.startOn",
    label: "Start on",
    page: "feed",
    keywords: ["default feed", "subscribed", "all", "local", "home", "launch"],
  },
  {
    id: "feed.defaultScope",
    label: "Start with",
    page: "feed",
    keywords: [
      "sources",
      "networks",
      "reddit only",
      "lemmy only",
      "both",
      "scope",
      "default feed",
    ],
  },
  {
    id: "feed.sort",
    label: "Default sort",
    page: "feed",
    keywords: ["post sort", "hot", "new", "top", "controversial", "order"],
  },
  {
    id: "feed.topRange",
    label: "Default Top range",
    page: "feed",
    keywords: [
      "time window",
      "top posts from",
      "hour",
      "day",
      "week",
      "month",
      "year",
      "controversial",
    ],
  },
  {
    id: "feed.blend",
    label: "Feed blend",
    page: "feed",
    keywords: ["mix", "balance", "reddit", "lemmy", "ratio"],
  },
  {
    id: "feed.rememberSort",
    label: "Remember sort per community",
    page: "feed",
    keywords: ["sort memory"],
  },
  {
    id: "feed.hideSeen",
    label: "Hide read posts",
    page: "feed",
    keywords: ["seen", "opened", "viewed"],
  },
  {
    id: "feed.markOnScroll",
    label: "Mark read as you scroll",
    page: "feed",
    keywords: ["seen", "automatic", "scrolled past", "hide read"],
  },
  {
    id: "feed.clearSeen",
    label: "Clear read posts",
    page: "feed",
    keywords: ["reset", "seen", "opened"],
  },
  {
    id: "feed.unhide",
    label: "Show hidden posts again",
    page: "feed",
    keywords: ["unhide", "hide post", "restore", "reset"],
  },
  {
    id: "feed.crossposts",
    label: "Collapse cross-posts",
    page: "feed",
    keywords: ["duplicates", "reposts", "crosspost", "merge"],
  },
  // Comments
  {
    id: "comments.sort",
    label: "Default comment sort",
    page: "comments",
    keywords: ["best", "top", "new", "old", "controversial", "hot", "order"],
  },
  {
    id: "comments.repliesFolded",
    label: "Start with replies folded",
    page: "comments",
    keywords: ["collapse", "children", "top-level", "fold", "threads"],
  },
  {
    id: "comments.automod",
    label: "Collapse AutoModerator",
    page: "comments",
    keywords: ["bot", "automod", "sticky"],
  },
  {
    id: "comments.colors",
    label: "Color-code commenters",
    page: "comments",
    keywords: ["usernames", "colour", "color"],
  },
  {
    id: "comments.actionBar",
    label: "Show comment action bar",
    page: "comments",
    keywords: ["buttons", "vote buttons", "reply button", "inline actions"],
  },
  {
    id: "comments.threadLines",
    label: "Colorful thread lines",
    page: "comments",
    keywords: ["depth", "indent", "nesting", "rails", "colour", "color"],
  },
  {
    id: "comments.jumpButton",
    label: "Jump button",
    page: "comments",
    keywords: ["next comment", "floating", "arrow", "left", "right", "hide"],
  },
  // Groups
  {
    id: "groups.list",
    label: "Custom feeds",
    page: "groups",
    keywords: ["multireddit", "multi", "group", "feed groups", "collection"],
  },
  {
    id: "groups.new",
    label: "New custom feed",
    page: "groups",
    keywords: ["create", "multireddit", "group"],
  },
  // Gestures
  {
    id: "gestures.swipe",
    label: "Swipe actions",
    page: "gestures",
    highlight: "Post swipes",
    keywords: [
      "swipe",
      "gesture",
      "upvote",
      "downvote",
      "save",
      "left",
      "right",
      "short",
      "long",
    ],
  },
  {
    id: "gestures.commentSwipe",
    label: "Comment swipe actions",
    page: "gestures",
    highlight: "Comment swipes",
    keywords: [
      "swipe",
      "gesture",
      "reply",
      "collapse",
      "fold thread",
      "upvote",
      "downvote",
    ],
  },
  {
    id: "gestures.reset",
    label: "Reset swipe actions",
    page: "gestures",
    highlight: "Reset to defaults",
    keywords: ["defaults", "swipe"],
  },
  {
    id: "root.haptics",
    label: "Haptic feedback",
    page: "root",
    keywords: ["vibration", "vibrate", "taptic", "haptics"],
  },
  // Appearance
  {
    id: "appearance.theme",
    label: "Theme",
    page: "appearance",
    keywords: ["dark mode", "light mode", "system", "appearance"],
  },
  {
    id: "appearance.accent",
    label: "Accent color",
    page: "appearance",
    keywords: ["colour", "tint", "color", "hex", "custom"],
  },
  {
    id: "appearance.oled",
    label: "True black",
    page: "appearance",
    keywords: ["oled", "amoled", "pure black", "dark"],
  },
  {
    id: "appearance.textSize",
    label: "Text size",
    page: "appearance",
    keywords: ["font", "font size", "larger text", "zoom", "scale"],
  },
  {
    id: "appearance.titleLines",
    label: "Title lines",
    page: "appearance",
    keywords: ["truncate", "title length"],
  },
  {
    id: "appearance.layout",
    label: "Post layout",
    page: "appearance",
    keywords: ["compact", "cards", "density", "comfortable"],
  },
  {
    id: "appearance.feedView",
    label: "Default feed view",
    page: "appearance",
    keywords: ["gallery", "list", "grid", "media"],
  },
  {
    id: "appearance.splitView",
    label: "Split view",
    page: "appearance",
    keywords: ["ipad", "two pane", "sidebar"],
    padOnly: true,
  },
  // Muted & Filtered
  {
    id: "filters.keywords",
    label: "Filtered keywords",
    page: "filters",
    highlight: "Keywords",
    keywords: ["filter", "keyword", "words", "block", "hide"],
  },
  {
    id: "filters.wholeWords",
    label: "Match whole words only",
    page: "filters",
    keywords: ["filter", "keyword"],
  },
  {
    id: "filters.communities",
    label: "Muted communities",
    page: "filters",
    keywords: ["mute", "block", "hide", "subreddit", "unmute"],
  },
  {
    id: "filters.users",
    label: "Muted users",
    page: "filters",
    keywords: ["mute", "block", "hide", "unmute", "people"],
  },
  {
    id: "filters.aiAutoMute",
    label: "Auto-muted by AI Lens",
    page: "aiAutoMute",
    keywords: ["ai", "auto-mute", "automute", "strikes", "allowlist", "bot"],
  },
  // Sensitive
  {
    id: "sensitive.hideNsfw",
    label: "Hide NSFW posts",
    page: "sensitive",
    keywords: ["nsfw", "adult", "18+", "porn"],
  },
  {
    id: "sensitive.blurNsfw",
    label: "Blur NSFW",
    page: "sensitive",
    keywords: ["nsfw", "adult", "blur"],
  },
  {
    id: "sensitive.revealGallery",
    label: "Reveal NSFW in gallery",
    page: "sensitive",
    keywords: ["nsfw", "reel", "gallery", "unblur"],
  },
  {
    id: "sensitive.frequent",
    label: "Hide NSFW from Frequent",
    page: "sensitive",
    keywords: ["nsfw", "frequent", "favorites", "sidebar", "drawer", "plane"],
  },
  {
    id: "sensitive.spoilers",
    label: "Blur spoilers",
    page: "sensitive",
    keywords: ["spoiler", "blur"],
  },
  {
    id: "sensitive.history",
    label: "Keep NSFW out of History",
    page: "sensitive",
    keywords: ["nsfw", "history"],
  },
  // Media & Links
  {
    id: "media.autoplay",
    label: "Autoplay videos",
    page: "media",
    keywords: ["video", "autoplay", "gif", "muted"],
  },
  {
    id: "media.dataSaver",
    label: "Use less data",
    page: "media",
    keywords: ["data saver", "cellular", "mobile", "low data", "bandwidth"],
  },
  {
    id: "media.reelMuted",
    label: "Reel starts muted",
    page: "media",
    keywords: ["reel", "tiktok", "sound", "audio", "mute", "silent", "volume"],
  },
  {
    id: "media.openLinks",
    label: "Open links in",
    page: "media",
    keywords: ["browser", "safari", "in-app", "links"],
  },
  {
    id: "media.reader",
    label: "Reader mode",
    page: "media",
    keywords: ["reader", "article", "safari"],
  },
  {
    id: "media.browser",
    label: "Browser app",
    page: "media",
    keywords: ["chrome", "firefox", "safari", "default browser"],
  },
  // Other screens linked from Settings
  {
    id: "route.aiLens",
    label: "AI Lens",
    page: "root",
    route: "AiLens",
    keywords: ["ai", "detection", "pangram", "chatgpt", "llm", "generated"],
  },
  {
    id: "ai.auto",
    label: "Check automatically",
    page: "root",
    route: "AiLens",
    keywords: ["automatic", "auto", "scan", "battery"],
    needsAiModel: true,
  },
  {
    id: "ai.autoMute",
    label: "Auto-mute repeat AI posters",
    page: "root",
    route: "AiLens",
    keywords: ["automute", "mute", "strikes", "bot"],
    needsAiModel: true,
  },
  {
    id: "ai.verdict",
    label: "What a verdict does",
    page: "root",
    route: "AiLens",
    highlight: "What a Verdict Does",
    keywords: [
      "label",
      "fold",
      "hide",
      "collapse",
      "fully ai-generated",
      "treatment",
    ],
    needsAiModel: true,
  },
  {
    id: "ai.humans",
    label: "Flag humans too",
    page: "root",
    route: "AiLens",
    keywords: ["green check", "human-written", "marker"],
    needsAiModel: true,
  },
  {
    id: "ai.working",
    label: "Working indicator",
    page: "root",
    route: "AiLens",
    keywords: ["judging", "progress", "marker"],
    needsAiModel: true,
  },
  {
    id: "ai.deleteModel",
    label: "Delete model from device",
    page: "root",
    route: "AiLens",
    keywords: ["storage", "space", "uninstall", "remove"],
    needsAiModel: true,
  },
  {
    id: "route.plane",
    label: "Plane Mode",
    page: "root",
    route: "PlaneMode",
    keywords: ["offline", "pack", "download", "flight", "auto-refresh"],
  },
  {
    id: "plane.autoRefresh",
    label: "Auto-refresh the pack",
    page: "root",
    route: "PlaneMode",
    highlight: "Auto-refresh",
    keywords: [
      "background",
      "while browsing",
      "on open",
      "automatic",
      "offline",
    ],
  },
  {
    id: "plane.cellular",
    label: "Refresh on cellular",
    page: "root",
    route: "PlaneMode",
    keywords: ["mobile data", "wifi", "wi-fi", "data usage"],
  },
  {
    id: "plane.keep",
    label: "Keep a pack on my phone",
    page: "root",
    route: "PlaneMode",
    keywords: ["always", "offline", "automatic"],
  },
  {
    id: "plane.maxSize",
    label: "Max size",
    page: "root",
    route: "PlaneMode",
    keywords: ["storage", "space", "limit", "mb", "pack size"],
  },
  {
    id: "plane.images",
    label: "Include images",
    page: "root",
    route: "PlaneMode",
    keywords: ["text only", "pictures", "pack"],
  },
  {
    id: "plane.frequent",
    label: "Include my frequent communities",
    page: "root",
    route: "PlaneMode",
    keywords: ["favorites", "pinned", "pack"],
  },
  {
    id: "plane.expire",
    label: "Delete pack automatically",
    page: "root",
    route: "PlaneMode",
    keywords: ["storage", "expire", "old pack", "days"],
  },
  {
    id: "route.history",
    label: "Browsing history",
    page: "privacy",
    route: "History",
    keywords: ["history", "visited", "recent"],
  },
  {
    id: "route.stats",
    label: "Your Janus stats",
    page: "privacy",
    route: "Stats",
    keywords: [
      "stats",
      "usage",
      "activity",
      "statistics",
      "time",
      "distance",
      "scrolled",
      "miles",
      "streak",
      "track my activity",
      "reset stats",
    ],
  },
  // Notifications
  {
    id: "notifications.enabled",
    label: "Notifications",
    page: "notifications",
    keywords: [
      "alerts",
      "push",
      "badge",
      "replies",
      "mentions",
      "messages",
      "dm",
      "inbox",
      "livecontainer",
      "fix local notifications",
      "background",
    ],
  },
  {
    id: "notifications.content",
    label: "Show in notifications",
    page: "notifications",
    keywords: ["preview", "lock screen", "privacy", "sender", "count"],
  },
  {
    id: "notifications.quietHours",
    label: "Quiet hours",
    page: "notifications",
    keywords: ["do not disturb", "night", "sleep", "silent"],
  },
  {
    id: "notifications.banners",
    label: "New-item banners",
    page: "notifications",
    keywords: ["toast", "in-app", "banner"],
  },
  {
    id: "notifications.digest",
    label: "While you were away summary",
    page: "notifications",
    keywords: ["digest", "summary", "away", "missed"],
  },
  {
    id: "notifications.test",
    label: "Send test notification",
    page: "notifications",
    keywords: ["test", "try"],
  },
  // Privacy & Data
  {
    id: "privacy.analytics",
    label: "Share usage analytics",
    page: "privacy",
    keywords: ["analytics", "telemetry", "tracking", "posthog", "privacy"],
  },
  {
    id: "privacy.archive",
    label: "Archive lookups",
    page: "privacy",
    keywords: [
      "archive",
      "recovery",
      "arctic shift",
      "pullpush",
      "removed",
      "deleted",
    ],
  },
  {
    id: "privacy.historyFrequent",
    label: "Use my post history for Frequent",
    page: "privacy",
    keywords: [
      "frequent",
      "favorites",
      "history",
      "posts",
      "comments",
      "votes",
      "upvotes",
      "learned",
      "active",
    ],
  },
  {
    id: "privacy.clearLearnedHistory",
    label: "Clear learned history",
    page: "privacy",
    keywords: ["frequent", "history", "learned", "clear", "votes"],
  },
  {
    id: "privacy.backup",
    label: "Back up Janus",
    page: "privacy",
    keywords: ["backup", "export", "save", "copy", "reinstall", "file", "json"],
  },
  {
    id: "privacy.restore",
    label: "Restore from a backup",
    page: "privacy",
    keywords: ["import", "recover", "reinstall", "move", "file", "json"],
  },
  {
    id: "privacy.imageCache",
    label: "Clear image cache",
    page: "privacy",
    keywords: ["cache", "storage", "space", "images"],
  },
  {
    id: "privacy.clearBrowsing",
    label: "Clear cached browsing data",
    page: "privacy",
    keywords: ["storage", "space", "cache", "offline", "free up", "feeds"],
  },
  {
    id: "privacy.resetTips",
    label: "Reset tips",
    page: "privacy",
    keywords: ["hints", "onboarding", "tips"],
  },
  {
    id: "privacy.showWelcome",
    label: "Show welcome again",
    page: "privacy",
    keywords: ["onboarding", "welcome", "setup", "first run", "intro", "tour"],
  },
  // About
  {
    id: "about.version",
    label: "Version",
    page: "about",
    keywords: ["build", "about", "update"],
  },
  {
    id: "about.github",
    label: "Source code on GitHub",
    page: "about",
    keywords: ["github", "source", "open source"],
  },
  {
    id: "about.report",
    label: "Report a problem",
    page: "about",
    keywords: ["bug", "issue", "feedback", "help", "support"],
  },
  {
    id: "about.routing",
    label: "Reddit routing",
    page: "about",
    keywords: ["hosts", "servers", "blocked", "api", "network"],
  },
  {
    id: "about.readThrough",
    label: "Read Reddit through",
    page: "about",
    keywords: ["routing", "api", "web pages", "app api", "automatic", "hosts"],
  },
  {
    id: "about.retryHosts",
    label: "Retry all hosts",
    page: "about",
    keywords: ["routing", "reset", "blocked", "servers"],
  },
];

const metaOf = (e: SettingsIndexEntry): SettingsPageMeta =>
  (e.page === "root" ? e.route && ROUTE_META[e.route] : undefined) ??
  (e.page === "root"
    ? { title: "Settings", icon: "settings-outline" }
    : SETTINGS_PAGES[e.page]);

/** Where a result lives, as shown under it ("Appearance", "AI Lens"). */
export function entryLocation(e: SettingsIndexEntry): string {
  return metaOf(e).title;
}

export function entryIcon(e: SettingsIndexEntry): IoniconName {
  return metaOf(e).icon;
}

/** What to scroll to and tint on the page a result opens. */
export function entryHighlight(e: SettingsIndexEntry): string {
  return e.highlight ?? e.label;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Rank index entries for a query. Every whitespace-separated term must match
 * the label, a keyword, or the page title; results are ordered label-prefix,
 * label word-prefix, label substring, then keyword/page matches, ties by index
 * order. An empty query returns nothing. Rows the page wouldn't show are left
 * out: iPad-only ones on a phone (I1), and AI Lens's own until it has its
 * model ("AI Lens" itself still leads to the setup).
 */
export function searchSettings(
  query: string,
  index: readonly SettingsIndexEntry[] = SETTINGS_INDEX,
  isPad: boolean = isPadDevice(),
  hasAiModel: boolean = hasPangramModel(),
): SettingsIndexEntry[] {
  const q = norm(query);
  if (!q) return [];
  const terms = q.split(" ");
  const scored: { e: SettingsIndexEntry; score: number; i: number }[] = [];
  index.forEach((e, i) => {
    if (e.padOnly && !isPad) return;
    if (e.needsAiModel && !hasAiModel) return;
    const label = norm(e.label);
    const words = label.split(/[\s&,/-]+/);
    const keywords = (e.keywords ?? []).map(norm);
    const page = norm(entryLocation(e));
    let score = 0;
    for (const term of terms) {
      if (label.startsWith(term)) score += 4;
      else if (words.some((w) => w.startsWith(term))) score += 3;
      else if (label.includes(term)) score += 2;
      else if (keywords.some((k) => k.includes(term))) score += 1.5;
      else if (page.includes(term)) score += 1;
      else return; // a term matched nothing: drop the entry
    }
    if (label === q) score += 10;
    scored.push({ e, score, i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((s) => s.e);
}

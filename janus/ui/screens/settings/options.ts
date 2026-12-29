import * as Application from "expo-application";
/**
 * Option lists shared by the Settings pages and the root page's value labels,
 * so a row's value ("Hot") and its picker always agree.
 */
import type {
  Appearance,
  DataSaver,
  ExternalBrowser,
  FeedMix,
  FeedMode,
  FeedView,
  JumpButtonPlace,
  LinkHandling,
  PostLayout,
  SwipeActionId,
  SwipeConfig,
  TimeWindow,
} from "../../../app/settingsStore";
import type { AiAutoMode } from "../../../app/aiLensPolicy";
import type { ChoiceOption } from "../../components/SettingRows";
import { sortIcon } from "../../sortIcons";

export const POST_SORTS: readonly ChoiceOption<string>[] = [
  { id: "hot", label: "Hot" },
  { id: "new", label: "New" },
  { id: "top", label: "Top" },
  { id: "controversial", label: "Controversial" },
].map((o) => ({ ...o, icon: sortIcon(o.id) }));

/**
 * Comment sorts. Reddit has no "Hot" and Lemmy no "Best" — each falls back to
 * the source's first option (Reddit Best, Lemmy Hot) — so the two are paired
 * and the sheet says what the other network does. Glyphs match the feed's
 * sort sheet ({@link sortIcon}).
 */
export const COMMENT_SORTS: readonly ChoiceOption<string>[] = [
  { id: "confidence", label: "Best", subtitle: "Hot on Lemmy" },
  { id: "hot", label: "Hot", subtitle: "Best on Reddit" },
  { id: "top", label: "Top" },
  { id: "new", label: "New" },
  { id: "old", label: "Old" },
  { id: "controversial", label: "Controversial" },
].map((o) => ({ ...o, icon: sortIcon(o.id) }));

export const JUMP_BUTTON_PLACES: readonly ChoiceOption<JumpButtonPlace>[] = [
  { id: "right", label: "Right" },
  { id: "left", label: "Left" },
  { id: "hidden", label: "Hidden" },
];

export const TIME_WINDOWS: readonly ChoiceOption<TimeWindow>[] = [
  { id: "hour", label: "Past hour" },
  { id: "day", label: "Today" },
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
  { id: "year", label: "This year" },
  { id: "all", label: "All time" },
];

export const FEED_MODES: readonly ChoiceOption<FeedMode>[] = [
  {
    id: "subscribed",
    label: "Subscribed",
    subtitle: "Falls back to All when signed out",
  },
  { id: "all", label: "All" },
  {
    id: "local",
    label: "Local (Lemmy)",
    subtitle: "Each instance's own communities",
  },
];

export const FEED_MIXES: readonly ChoiceOption<FeedMix>[] = [
  { id: "balanced", label: "Balanced" },
  { id: "reddit", label: "More Reddit" },
  { id: "lemmy", label: "More Lemmy" },
];

export const LAYOUTS: readonly ChoiceOption<PostLayout>[] = [
  { id: "compact", label: "Compact", icon: "reorder-four-outline" },
  { id: "comfortable", label: "Cards", icon: "reorder-two-outline" },
];

export const FEED_VIEWS: readonly ChoiceOption<FeedView>[] = [
  { id: "list", label: "List", icon: "list-outline" },
  { id: "gallery", label: "Gallery", icon: "grid-outline" },
];

export const APPEARANCES: readonly ChoiceOption<Appearance>[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

export const DATA_SAVER: readonly ChoiceOption<DataSaver>[] = [
  { id: "off", label: "Off" },
  { id: "cellular", label: "On cellular" },
  { id: "always", label: "Always" },
];

export const LINK_HANDLING: readonly ChoiceOption<LinkHandling>[] = [
  { id: "in-app", label: "Janus" },
  { id: "browser", label: "Browser" },
];

export const BROWSERS: readonly ChoiceOption<ExternalBrowser>[] = [
  { id: "default", label: "Safari (default)" },
  { id: "chrome", label: "Chrome" },
  { id: "firefox", label: "Firefox" },
];

export const SWIPE_ACTIONS: readonly ChoiceOption<SwipeActionId>[] = [
  { id: "none", label: "None", icon: "remove-circle-outline" },
  { id: "upvote", label: "Upvote", icon: "arrow-up" },
  { id: "downvote", label: "Downvote", icon: "arrow-down" },
  { id: "save", label: "Save", icon: "bookmark-outline" },
];

export const SWIPE_SLOTS: readonly {
  key: keyof SwipeConfig;
  label: string;
  icon: "arrow-forward" | "play-forward" | "arrow-back" | "play-back";
}[] = [
  { key: "rightShort", label: "Short right swipe", icon: "arrow-forward" },
  { key: "rightLong", label: "Long right swipe", icon: "play-forward" },
  { key: "leftShort", label: "Short left swipe", icon: "arrow-back" },
  { key: "leftLong", label: "Long left swipe", icon: "play-back" },
];

/** Same labels the AI Lens screen uses for its auto modes. */
export const AI_AUTO_LABELS: Record<AiAutoMode, string> = {
  off: "Off",
  posts: "Open post",
  threads: "Open thread",
  ahead: "Everywhere",
};

/** Same labels Plane Mode uses for auto-refresh. */
export { PACK_REFRESH_LABELS } from "../../../app/packPrefs";

/** Seven text-size stops (85%–140%), default 100%. */
export const TEXT_SIZE_STEPS = [0.85, 0.9, 1, 1.1, 1.2, 1.3, 1.4] as const;

/** Label for `value` in `options`, or the raw id. */
export function labelFor<T extends string>(
  options: readonly ChoiceOption<T>[],
  value: T,
): string {
  return options.find((o) => o.id === value)?.label ?? value;
}

/** "v0.5.22 (41)" — the root About row's value and the About page. */
export function versionLabel(): string {
  const v = Application.nativeApplicationVersion ?? "?";
  const b = Application.nativeBuildVersion;
  return b ? `v${v} (${b})` : `v${v}`;
}

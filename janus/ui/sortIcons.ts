/**
 * One glyph per sort, shared by every sort picker (the feed's sort sheet, the
 * Settings default-sort and comment-sort pickers) so they look alike.
 * Case-insensitive id match; unknown ids get a generic arrows glyph.
 */
import type { IoniconName } from "./components/IconButton";

const SORT_ICONS: Record<string, IoniconName> = {
  best: "ribbon-outline",
  confidence: "ribbon-outline", // Reddit's id for Best
  hot: "flame-outline",
  active: "pulse-outline",
  scaled: "analytics-outline",
  new: "sparkles-outline",
  rising: "trending-up-outline",
  top: "trophy-outline",
  controversial: "flash-outline",
  mostcomments: "chatbubbles-outline",
  newcomments: "chatbubble-ellipses-outline",
  old: "hourglass-outline",
  qa: "help-circle-outline",
};

export function sortIcon(id: string): IoniconName {
  return SORT_ICONS[id.toLowerCase()] ?? "swap-vertical-outline";
}

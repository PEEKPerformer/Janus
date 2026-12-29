import { recordCommunityVisit } from "../../../app/communityAffinity";
import type { FeedMode } from "../../feedSources";
import type { Community } from "../../../core/model";
import type { TimeWindow } from "../../../core/capabilities";
import { hnSectionUrl } from "../../../sources/hn/ids";

export function recordCommunity(c: Community): void {
  void recordCommunityVisit(
    {
      id: c.id,
      source: c.source,
      instance: c.instance,
      name: c.name,
      handle: c.handle,
      icon: c.icon,
      nsfw: c.isNSFW,
    },
    Date.now(),
  );
}

/** A community's canonical web URL (Reddit /r/…; Lemmy's federation actor id). */
export function communityShareUrl(c: Community): string {
  if (c.source === "reddit") return `https://www.reddit.com/r/${c.name}`;
  if (c.source === "hn") return hnSectionUrl(c.name);
  const apId = c.ext?.source === "lemmy" ? c.ext.apId : undefined;
  return apId ?? `https://${c.instance}/c/${c.name}`;
}

export const MODE_LABELS: Record<FeedMode, string> = {
  subscribed: "Subscribed",
  all: "All",
  local: "Local",
};

/** Compact window names for the header's sort button ("Top · Week"). */
export const SHORT_WINDOW_LABELS: Record<TimeWindow, string> = {
  hour: "Hour",
  day: "Today",
  week: "Week",
  month: "Month",
  year: "Year",
  all: "All time",
};

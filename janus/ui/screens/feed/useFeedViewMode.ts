import { useCallback, useEffect, useState } from "react";

import { track } from "../../../app/analytics";
import {
  getCommunityView,
  peekCommunityView,
  preloadCommunityPrefs,
  setCommunityView,
} from "../../../app/communityPrefs";
import type { JanusSettings } from "../../../app/settingsStore";
import type { SettingsPatch } from "../../SettingsContext";
import type { Community } from "../../../core/model";
import type { Density, Layout, ViewMode } from "./types";

/**
 * List vs gallery (G10) and card density.
 *
 * Each feed remembers the view picked in its ⋯ menu, else the global
 * `defaultFeedView`: a community, a multireddit or a custom feed (`feedKey`)
 * in the shared `communityPrefs` cache, home in the `homeFeedView` setting.
 * The `views` overrides are per instance (so two mounted feeds can disagree
 * until one remounts — preserved quirk).
 *
 * `applyView` is memoized on the feed; `chooseLayout` is a fresh closure
 * every render.
 */
export function useFeedViewMode({
  community,
  feedKey,
  postLayout,
  defaultFeedView,
  homeFeedView,
  set,
}: {
  community: Community | null;
  /** The custom feed or multireddit showing; omitted for home. */
  feedKey?: `group:${string}` | `multi:${string}`;
  postLayout: JanusSettings["postLayout"];
  defaultFeedView: JanusSettings["defaultFeedView"];
  homeFeedView: JanusSettings["homeFeedView"];
  set: (patch: SettingsPatch) => void;
}): {
  density: Density;
  viewMode: ViewMode;
  applyView: (next: ViewMode) => void;
  layout: Layout;
  chooseLayout: (next: Layout) => void;
} {
  // Card density is the live `postLayout` setting; the feed toggle writes it.
  const density: Density =
    postLayout === "comfortable" ? "comfortable" : "compact";

  // Where this feed's own choice is kept; null = home, a setting.
  const viewKey: string | null = community?.id ?? feedKey ?? null;
  const [views, setViews] = useState<Record<string, ViewMode>>({});
  // Re-render once the prefs cache is warm so the sync peek can answer.
  const [, setPrefsWarm] = useState(false);
  useEffect(() => {
    void preloadCommunityPrefs().then(() => setPrefsWarm(true));
  }, []);
  useEffect(() => {
    if (!viewKey) return;
    let alive = true;
    void getCommunityView(viewKey).then((v) => {
      if (alive && v)
        setViews((m) => (m[viewKey] ? m : { ...m, [viewKey]: v }));
    });
    return () => {
      alive = false;
    };
  }, [viewKey]);
  const own = viewKey
    ? (views[viewKey] ?? peekCommunityView(viewKey))
    : homeFeedView;
  // Hacker News has no pictures: its gallery would be an empty grid.
  const viewMode: ViewMode =
    community?.source === "hn" ? "list" : (own ?? defaultFeedView ?? "list");
  const applyView = useCallback(
    (next: ViewMode) => {
      if (viewKey) {
        setViews((m) => ({ ...m, [viewKey]: next }));
        void setCommunityView(viewKey, next);
      } else {
        set({ homeFeedView: next });
      }
    },
    [viewKey, set],
  );
  // One Layout choice in the ⋯ menu: Cards/Compact are the live `postLayout`
  // setting, Gallery is the view mode (remembered per feed). G26: side
  // effects stay outside state updaters (StrictMode-safe).
  const layout: Layout =
    viewMode === "gallery"
      ? "gallery"
      : density === "compact"
        ? "compact"
        : "cards";
  const chooseLayout = (next: Layout) => {
    if (next === layout) return;
    if (next === "gallery") {
      applyView("gallery");
    } else {
      set({ postLayout: next === "compact" ? "compact" : "comfortable" });
      if (viewMode !== "list") applyView("list");
    }
    track("feed_layout", {
      layout: next === "gallery" ? "gallery" : "list",
      density: next === "gallery" ? undefined : next,
    });
  };
  return { density, viewMode, applyView, layout, chooseLayout };
}

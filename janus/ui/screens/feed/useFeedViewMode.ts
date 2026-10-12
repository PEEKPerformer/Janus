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
 * A community's remembered view wins, else the global `defaultFeedView`.
 * Home keeps its own session choice, seeded from (and following) the setting.
 * Community choices persist via the shared `communityPrefs` cache; the
 * `communityViews` overrides are per instance (so two mounted feeds can
 * disagree until one remounts — preserved quirk).
 *
 * `applyView` is memoized on `[community?.id]`; `chooseLayout` is a fresh
 * closure every render.
 */
export function useFeedViewMode({
  community,
  postLayout,
  defaultFeedView,
  set,
}: {
  community: Community | null;
  postLayout: JanusSettings["postLayout"];
  defaultFeedView: JanusSettings["defaultFeedView"];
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

  const [homeView, setHomeView] = useState<ViewMode>(defaultFeedView ?? "list");
  useEffect(() => {
    setHomeView(defaultFeedView ?? "list");
  }, [defaultFeedView]);
  const [communityViews, setCommunityViews] = useState<
    Record<string, ViewMode>
  >({});
  // Re-render once the prefs cache is warm so the sync peek can answer.
  const [, setPrefsWarm] = useState(false);
  useEffect(() => {
    void preloadCommunityPrefs().then(() => setPrefsWarm(true));
  }, []);
  useEffect(() => {
    if (!community) return;
    let alive = true;
    const id = community.id;
    void getCommunityView(id).then((v) => {
      if (alive && v) setCommunityViews((m) => (m[id] ? m : { ...m, [id]: v }));
    });
    return () => {
      alive = false;
    };
  }, [community?.id]);
  const viewMode: ViewMode = community
    ? (communityViews[community.id] ??
      peekCommunityView(community.id) ??
      defaultFeedView ??
      "list")
    : homeView;
  const applyView = useCallback(
    (next: ViewMode) => {
      if (community) {
        const id = community.id;
        setCommunityViews((m) => ({ ...m, [id]: next }));
        void setCommunityView(id, next);
      } else {
        setHomeView(next);
      }
    },
    [community?.id],
  );
  // One Layout choice in the ⋯ menu: Cards/Compact are the live `postLayout`
  // setting, Gallery is the view mode (remembered per community). G26: side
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

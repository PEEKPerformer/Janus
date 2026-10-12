import { useCallback, useEffect, useState } from "react";

import type { LayoutClass } from "../../layout";
import type { SettingsPatch } from "../../SettingsContext";
import type { JanusSettings } from "../../../app/settingsStore";
import type { FeedRouteCaps } from "./feedRoute";

/**
 * iPad's persistent sidebar (I17): the root feed's community drawer as a
 * column beside the feed in the expanded window class, unless the user hid it
 * (persisted `settings.sidebarHidden`; the header's sidebar button toggles it).
 *
 * - `available`: the window could show it (root feed, expanded).
 * - `shown`: it's showing. The overlay drawer is then not rendered, its edge
 *   pan is off, and the feed title focuses the sidebar's jump field via
 *   `searchNonce` instead of opening the overlay.
 * - An overlay drawer left open when the window grows into the sidebar
 *   layout is closed (the sidebar replaces it).
 *
 * Per instance; holds no effects that touch shared state.
 */
export function useFeedSidebar({
  caps,
  layoutClass,
  hidden,
  set,
  drawerOpen,
  closeDrawer,
}: {
  caps: Pick<FeedRouteCaps, "hasDrawer">;
  layoutClass: LayoutClass;
  hidden: boolean;
  set: (patch: SettingsPatch) => void;
  drawerOpen: boolean;
  /** The drawer's stable onOpenChange. */
  closeDrawer: (open: boolean) => void;
}): {
  available: boolean;
  shown: boolean;
  toggle: () => void;
  focusSearch: () => void;
  searchNonce: number;
} {
  const available = caps.hasDrawer && layoutClass === "expanded";
  const shown = available && !hidden;
  const [searchNonce, setSearchNonce] = useState(0);
  useEffect(() => {
    if (shown && drawerOpen) closeDrawer(false);
  }, [shown, drawerOpen]);
  const toggle = useCallback(
    () => set((s: JanusSettings) => ({ sidebarHidden: !s.sidebarHidden })),
    [set],
  );
  const focusSearch = useCallback(() => setSearchNonce((n) => n + 1), []);
  return { available, shown, toggle, focusSearch, searchNonce };
}

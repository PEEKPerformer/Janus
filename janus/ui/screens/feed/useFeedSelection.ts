import { useCallback, useEffect, useRef, useState } from "react";

import { isOffline } from "../../../app/offline";
import type { CommunityVisit } from "../../../app/communityAffinity";
import type { FeedGroup } from "../../../app/feedGroups";
import { resolveCommunityRef } from "../../communityNav";
import type { FeedMode } from "../../feedSources";
import type { Community, Multireddit } from "../../../core/model";
import { recordCommunity } from "./constants";
import type { AdapterForEntity } from "./types";

export interface FeedSelection {
  community: Community | null;
  multi: Multireddit | null;
  group: FeedGroup | null;
  mode: FeedMode;
  /** Raw `setCommunity(null)` — does NOT bump the selection sequence. */
  clearCommunity: () => void;
  selectCommunity: (sel: Community | null | "subscribed") => void;
  selectMulti: (m: Multireddit) => void;
  selectFavorite: (f: CommunityVisit) => void;
  selectGroup: (g: FeedGroup) => void;
  selectScope: (m: FeedMode) => void;
}

/**
 * What the feed shows: a community, a multireddit, a group, or a scope mode.
 * The root feed's drawer drives it; a pushed Community screen keeps the same
 * state (it just never changes) so both routes have the same hook structure.
 *
 * Records the route's community as a visit on mount. The drawer callbacks are
 * stable (D4): the drawer is React.memo'd, and inline lambdas would re-render
 * its whole list on every feed render. A per-instance `selectionSeq` lets a
 * slow favorite hydration notice the user picked something else meanwhile.
 */
export function useFeedSelection({
  routeCommunity,
  defaultFeed,
  adapterForEntity,
}: {
  routeCommunity: Community | null;
  defaultFeed: FeedMode;
  adapterForEntity: AdapterForEntity;
}): FeedSelection {
  const [community, setCommunity] = useState<Community | null>(routeCommunity);
  useEffect(() => {
    if (routeCommunity) recordCommunity(routeCommunity);
  }, []);
  const [multi, setMulti] = useState<Multireddit | null>(null);
  const [group, setGroup] = useState<FeedGroup | null>(null);
  const [mode, setMode] = useState<FeedMode>(defaultFeed);

  // Bumped by every feed selection, so a slow favorite hydration can tell
  // the user has picked something else since and drop its late result.
  const selectionSeq = useRef(0);
  const selectCommunity = useCallback(
    (sel: Community | null | "subscribed") => {
      selectionSeq.current += 1;
      setGroup(null); // community/subscribed selection clears any active group
      setMulti(null);
      if (sel === "subscribed") {
        setCommunity(null);
        setMode("subscribed");
      } else {
        if (sel) recordCommunity(sel);
        setCommunity(sel);
      }
    },
    [],
  );

  const selectMulti = useCallback((m: Multireddit) => {
    selectionSeq.current += 1;
    setCommunity(null);
    setGroup(null);
    setMulti(m);
  }, []);

  // A pinned/frequent community you don't follow: hydrate the snapshot into a
  // full Community (capabilities, subscription state) on its own instance
  // (D10). Offline or on failure, fall back to the snapshot so it still opens.
  const selectFavorite = useCallback(
    (f: CommunityVisit) => {
      const snapshot = {
        id: f.id,
        source: f.source,
        instance: f.instance,
        name: f.name,
        handle: f.handle,
        icon: f.icon,
      } as unknown as Community;
      if (isOffline()) {
        selectCommunity(snapshot);
        return;
      }
      const seq = ++selectionSeq.current;
      void resolveCommunityRef(adapterForEntity, snapshot).then((full) => {
        // Picked another feed meanwhile? Don't yank them back here.
        if (selectionSeq.current !== seq) return;
        selectCommunity(full ?? snapshot);
      });
    },
    [adapterForEntity, selectCommunity],
  );

  const selectGroup = useCallback((g: FeedGroup) => {
    selectionSeq.current += 1;
    setCommunity(null);
    setMulti(null);
    setGroup(g);
  }, []);

  const selectScope = useCallback((m: FeedMode) => {
    selectionSeq.current += 1;
    setCommunity(null);
    setGroup(null);
    setMulti(null);
    setMode(m);
  }, []);

  return {
    community,
    multi,
    group,
    mode,
    clearCommunity: () => setCommunity(null),
    selectCommunity,
    selectMulti,
    selectFavorite,
    selectGroup,
    selectScope,
  };
}

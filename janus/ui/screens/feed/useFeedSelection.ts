import { useCallback, useEffect, useRef, useState } from "react";

import { isOffline } from "../../../app/offline";
import type { CommunityVisit } from "../../../app/communityAffinity";
import { rememberCommunity } from "../../../app/communityAbout";
import type { FeedGroup } from "../../../app/feedGroups";
import { runAtPriority } from "../../../core/requestBudget";
import {
  isCommunitySnapshot,
  openableCommunity,
  resolveCommunityRef,
} from "../../communityNav";
import { useOffline } from "../../hooks";
import type { FeedMode } from "../../feedSources";
import type { JanusId } from "../../../core/ids";
import type { Community, Multireddit } from "../../../core/model";
import { recordCommunity } from "./constants";
import type { AdapterForEntity } from "./types";

export interface FeedSelection {
  community: Community | null;
  multi: Multireddit | null;
  group: FeedGroup | null;
  mode: FeedMode;
  clearCommunity: () => void;
  selectCommunity: (sel: Community | null | "subscribed") => void;
  selectMulti: (m: Multireddit) => void;
  selectFavorite: (f: CommunityVisit) => void;
  selectGroup: (g: FeedGroup) => void;
  selectScope: (m: FeedMode) => void;
}

/** Offline there's no lookup to wait for, so what's known has to do. */
function recordVisit(c: Community): void {
  if (!isCommunitySnapshot(c) || isOffline()) recordCommunity(c);
}

/**
 * What the feed shows: a community, a multireddit, a group, or a scope mode.
 * The root feed's drawer drives it; a pushed Community screen keeps the same
 * state (it just never changes) so both routes have the same hook structure.
 *
 * Records the route's community as a visit on mount (a snapshot's once it's
 * looked up: a typed "r/askreddit" is r/AskReddit's visit). The drawer callbacks are
 * stable (D4): the drawer is React.memo'd, and inline lambdas would re-render
 * its whole list on every feed render.
 *
 * A community can arrive as a snapshot (a tapped name, a pin you don't
 * follow): its posts load right away, and the rest of it (subscription, size,
 * NSFW) is looked up here and swapped in, unless something else was picked
 * meanwhile. Offline, or if the lookup fails, the snapshot stays.
 */
export function useFeedSelection({
  routeCommunity,
  defaultFeed,
  adapterForEntity,
  groups,
}: {
  routeCommunity: Community | null;
  defaultFeed: FeedMode;
  adapterForEntity: AdapterForEntity;
  /** The stored custom feeds; undefined until they've been read. */
  groups?: readonly FeedGroup[];
}): FeedSelection {
  const [community, setCommunity] = useState<Community | null>(routeCommunity);
  useEffect(() => {
    if (routeCommunity) recordVisit(routeCommunity);
  }, []);
  // Whether you follow it was the last account's answer: once you've switched,
  // it's unknown again, and looked up below like any snapshot.
  const viewer = community ? adapterForEntity(community).account.id : null;
  const readAs = useRef({ id: community?.id, viewer });
  useEffect(() => {
    const last = readAs.current;
    readAs.current = { id: community?.id, viewer };
    if (community && last.id === community.id && last.viewer !== viewer)
      setCommunity({
        ...community,
        subscription: undefined,
      } as unknown as Community);
  }, [community?.id, viewer]);
  const offline = useOffline();
  const snapshotId =
    community && isCommunitySnapshot(community) ? community.id : null;
  useEffect(() => {
    if (!snapshotId || offline) return;
    let alive = true;
    // Behind the posts themselves in the request queue.
    void runAtPriority("visible", () =>
      resolveCommunityRef(adapterForEntity, { id: snapshotId }),
    ).then((full) => {
      if (!full) return;
      rememberCommunity(full);
      recordCommunity(full);
      if (alive) setCommunity((c) => (c?.id === snapshotId ? full : c));
    });
    return () => {
      alive = false;
    };
  }, [snapshotId, viewer, offline]);
  const [multi, setMulti] = useState<Multireddit | null>(null);
  const [picked, setGroup] = useState<FeedGroup | null>(null);
  // As it's stored now: back from its editor, the feed shows the communities
  // it has, and one that was deleted gives way to the default feed.
  const group =
    picked && groups
      ? (groups.find((g) => g.id === picked.id) ?? null)
      : picked;
  const [mode, setMode] = useState<FeedMode>(defaultFeed);

  const selectCommunity = useCallback(
    (sel: Community | null | "subscribed") => {
      setGroup(null); // community/subscribed selection clears any active group
      setMulti(null);
      if (sel === "subscribed") {
        setCommunity(null);
        setMode("subscribed");
      } else {
        if (sel) recordVisit(sel);
        setCommunity(sel);
      }
    },
    [],
  );

  const selectMulti = useCallback((m: Multireddit) => {
    setCommunity(null);
    setGroup(null);
    setMulti(m);
  }, []);

  // A pinned/frequent community you don't follow (D10): the drawer closes on
  // it at once; the effect above fills in what the pin doesn't store.
  const selectFavorite = useCallback(
    (f: CommunityVisit) =>
      selectCommunity(
        openableCommunity({
          id: f.id as JanusId,
          name: f.name,
          handle: f.handle,
          icon: f.icon,
        }),
      ),
    [selectCommunity],
  );

  const selectGroup = useCallback((g: FeedGroup) => {
    setCommunity(null);
    setMulti(null);
    setGroup(g);
  }, []);

  const selectScope = useCallback((m: FeedMode) => {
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

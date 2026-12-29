import { useEffect, useState } from "react";

import {
  getCommunityPostSort,
  peekCommunityPostSort,
  setCommunityPostSort,
  type RememberedPostSort,
} from "../../../app/communityPrefs";
import type { JanusSettings } from "../../../app/settingsStore";
import { track } from "../../../app/analytics";
import type { ActionItem } from "../../components/ActionSheet";
import { sortIcon } from "../../sortIcons";
import type { FeedScope } from "../../AdapterContext";
import type { FeedMode } from "../../feedSources";
import type { Community } from "../../../core/model";
import type { SortOption, TimeWindow } from "../../../core/capabilities";
import { TIME_WINDOWS, TIME_WINDOW_LABELS } from "../../../core/capabilities";
import { sortLabels } from "./feedLabels";

export interface FeedSortSheets {
  sortSheet: {
    visible: boolean;
    open: () => void;
    close: () => void;
    items: ActionItem[];
  };
  windowSheet: {
    visible: boolean;
    close: () => void;
    onDismissed: () => void;
    title: string;
    items: ActionItem[];
  };
}

export interface FeedSortState extends FeedSortSheets {
  /** Always a sort `feedSorts` offers (coerced at render). */
  sort: string;
  sortMeta: SortOption | undefined;
  /** Set only for a windowed sort (Top/Controversial). */
  timeWindow: TimeWindow | undefined;
  /** Header chip text ("Top · Week") and its spoken label. */
  label: string;
  a11yLabel: string;
}

/**
 * The feed's sort + time window, and the sort / window sheets.
 *
 * Per instance. Invariants (don't "fix" these):
 * - The default sort and window are read when a feed opens: changing them in
 *   Settings applies to the NEXT feed, never resets this one (S5).
 * - Which feed it is and what it opens with change in the SAME render (state
 *   keyed by the reset keys, adjusted while rendering — not an effect), so a
 *   switch is one request, never the old sort's page and then the new one's.
 *   Only a community opened before the remembered sorts have loaded waits
 *   for them in an effect.
 * - `sort` is coerced at render so a sort the context no longer offers is
 *   never sent or shown, not even for the render before the snap effect.
 * - What resets it is exactly the reset keys + rememberCommunitySort (NOT
 *   `feedSorts`, which only snaps a sort that's no longer offered).
 * - The window belongs to the feed, like the sort: a community reopens on the
 *   range last picked there, anything else on Settings' default.
 * - Sheet items are rebuilt every render.
 * - A Community screen still re-sorts when `feedScope`/`effectiveMode` change
 *   (preserved quirk).
 */
export function useFeedSort({
  feedSorts,
  community,
  resetKeys,
  settings,
}: {
  feedSorts: readonly SortOption[];
  community: Community | null;
  resetKeys: {
    feedScope: FeedScope;
    effectiveMode: FeedMode;
    communityId: string | undefined;
    multiId: string | undefined;
    groupId: string | undefined;
  };
  settings: Pick<
    JanusSettings,
    "defaultPostSort" | "rememberCommunitySort" | "topTimeWindow"
  >;
}): FeedSortState {
  // Honour the user's default sort when the current context supports it, else
  // fall back to the first available — so "default sort = Top" applies to both
  // sources without forking.
  const resolveSort = (opts: readonly SortOption[]): string =>
    opts.find((s) => s.id === settings.defaultPostSort)?.id ??
    opts[0]?.id ??
    "hot";
  const opensWith = (saved: RememberedPostSort | null) => ({
    sort: feedSorts.some((s) => s.id === saved?.sort)
      ? saved!.sort!
      : resolveSort(feedSorts),
    window: saved?.window ?? settings.topTimeWindow,
  });

  // For a community we honour its remembered sort and window (if enabled);
  // anything else opens on the user's defaults.
  const remembered =
    community && settings.rememberCommunitySort ? community.id : null;
  const feedKey = JSON.stringify([
    resetKeys.feedScope,
    resetKeys.effectiveMode,
    resetKeys.communityId,
    resetKeys.multiId,
    resetKeys.groupId,
    settings.rememberCommunitySort,
  ]);
  const open = () => ({
    feedKey,
    ...opensWith(remembered ? peekCommunityPostSort(remembered) : null),
  });
  const [stored, setChoice] = useState(open);
  let choice = stored;
  if (stored.feedKey !== feedKey) {
    choice = open();
    setChoice(choice);
  }
  useEffect(() => {
    // Already opened on it above, unless the store hadn't been read yet.
    if (!remembered || peekCommunityPostSort(remembered)) return;
    let alive = true;
    void getCommunityPostSort(remembered).then((saved) => {
      if (alive) setChoice({ feedKey, ...opensWith(saved) });
    });
    return () => {
      alive = false;
    };
  }, [feedKey]);

  // Always a sort this context offers. The sort set can change with the
  // POOL's composition alone — in Subscribed with only Reddit signed in,
  // signing into Lemmy makes the pool mixed and the sorts unified — and a sort
  // that's no longer offered (Rising) must never be sent to Lemmy or shown as
  // a raw id, not even for the one render before the effect below syncs it.
  const sort = feedSorts.some((s) => s.id === choice.sort)
    ? choice.sort
    : resolveSort(feedSorts);
  // Persist the snap (see `sort` above) so the choice doesn't silently come
  // back if the pool changes back.
  const feedSortsKey = feedSorts.map((s) => s.id).join(",");
  useEffect(() => {
    setChoice((cur) =>
      feedSorts.some((s) => s.id === cur.sort)
        ? cur
        : { ...cur, sort: resolveSort(feedSorts) },
    );
  }, [feedSortsKey]);

  const [sortSheetOpen, setSortSheetOpen] = useState(false);

  // Persist a community's choice so it sticks next time you open it.
  const chooseSort = (id: string, window?: TimeWindow) => {
    setChoice((cur) => ({ ...cur, sort: id, window: window ?? cur.window }));
    if (remembered) void setCommunityPostSort(remembered, id, window);
  };

  // Analytics: the sort id / window are fixed codes (never a community).
  const reportSort = (id: string, window?: TimeWindow) =>
    track("sort_changed", {
      surface: community ? "community" : "feed",
      sort: id,
      window,
    });

  const sortMeta = feedSorts.find((s) => s.id === sort);
  // "Top"/"Controversial" compose with a window — Reddit sends it as ?t=,
  // Lemmy folds it into TopHour/TopWeek/… — both cover the same six buckets.
  const timeWindow: TimeWindow | undefined = sortMeta?.needsTimeWindow
    ? choice.window
    : undefined;
  const [windowPickerOpen, setWindowPickerOpen] = useState(false);
  // A windowed sort (Top/Controversial) picked in the sort sheet but not yet
  // applied: the feed reloads once, when its window is chosen — not first as
  // "Top · Today" and again after. Dismissing the window sheet keeps the old sort.
  const [pendingSort, setPendingSort] = useState<string | null>(null);
  const sortItems: ActionItem[] = feedSorts.map((s) => ({
    label: s.label,
    icon: sortIcon(s.id),
    selected: s.id === sort,
    testID: `sort-option-${s.id}`,
    subtitle: s.needsTimeWindow ? "Choose a time window next" : undefined,
    onPress: () => {
      if (s.needsTimeWindow) {
        // Runs after the sheet has closed, so the window sheet can open (X5).
        setPendingSort(s.id);
        setWindowPickerOpen(true);
      } else {
        chooseSort(s.id);
        reportSort(s.id);
      }
    },
  }));
  const windowSortId = pendingSort ?? sort;
  const windowSortLabel =
    feedSorts.find((s) => s.id === windowSortId)?.label ?? "Top";
  const windowItems = TIME_WINDOWS.map(
    (w): ActionItem => ({
      label: TIME_WINDOW_LABELS[w],
      icon: "time-outline",
      // Checked only when re-picking the live sort's own window.
      selected: windowSortId === sort && w === timeWindow,
      testID: `sort-window-${w}`,
      onPress: () => {
        // Sort + window land in one render → one reload.
        chooseSort(windowSortId, w);
        reportSort(windowSortId, w);
        setPendingSort(null);
      },
    }),
  );

  const { label, a11yLabel } = sortLabels(sortMeta, sort, timeWindow);
  return {
    sort,
    sortMeta,
    timeWindow,
    label,
    a11yLabel,
    sortSheet: {
      visible: sortSheetOpen,
      open: () => setSortSheetOpen(true),
      close: () => setSortSheetOpen(false),
      items: sortItems,
    },
    windowSheet: {
      visible: windowPickerOpen,
      close: () => setWindowPickerOpen(false),
      onDismissed: () => setPendingSort(null),
      title: `${windowSortLabel} of…`,
      items: windowItems,
    },
  };
}

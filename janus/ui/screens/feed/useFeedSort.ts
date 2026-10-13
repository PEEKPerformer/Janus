import { useEffect, useRef, useState } from "react";

import {
  getCommunitySort,
  setCommunitySort,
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
 * - The default sort is read through a ref assigned during render: changing
 *   it in Settings applies to the NEXT feed, never resets this one (S5).
 * - `sort` is coerced at render so a sort the context no longer offers is
 *   never sent or shown, not even for the render before the snap effect.
 * - The reset effect's deps are exactly the reset keys + rememberCommunitySort
 *   (NOT `feedSorts`, read through the closure), and it is declared before
 *   the `feedSortsKey` snap effect.
 * - `topWindow` is seeded once from settings and doesn't follow them.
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
  // Read through a ref: changing the default sort in Settings applies to the
  // NEXT feed you open, it doesn't reset the one you're reading (S5).
  const defaultSortRef = useRef(settings.defaultPostSort);
  defaultSortRef.current = settings.defaultPostSort;
  const resolveSort = (opts: readonly SortOption[]): string =>
    opts.find((s) => s.id === defaultSortRef.current)?.id ??
    opts[0]?.id ??
    "hot";
  const [sortChoice, setSort] = useState<string>(() => resolveSort(feedSorts));
  // Always a sort this context offers. The sort set can change with the
  // POOL's composition alone — in Subscribed with only Reddit signed in,
  // signing into Lemmy makes the pool mixed and the sorts unified — and a sort
  // that's no longer offered (Rising) must never be sent to Lemmy or shown as
  // a raw id, not even for the one render before the effect below syncs it.
  const sort = feedSorts.some((s) => s.id === sortChoice)
    ? sortChoice
    : resolveSort(feedSorts);

  // When the scope/mode/community changes, the available sorts change too. For a
  // community we honour its remembered sort (if enabled); otherwise snap back to
  // the user's default (or the first valid sort).
  useEffect(() => {
    let alive = true;
    if (community && settings.rememberCommunitySort) {
      void getCommunitySort(community.id, "post").then((saved) => {
        if (!alive) return;
        setSort(
          saved && feedSorts.some((s) => s.id === saved)
            ? saved
            : resolveSort(feedSorts),
        );
      });
    } else {
      setSort(resolveSort(feedSorts));
    }
    return () => {
      alive = false;
    };
  }, [
    resetKeys.feedScope,
    resetKeys.effectiveMode,
    resetKeys.communityId,
    resetKeys.multiId,
    resetKeys.groupId,
    settings.rememberCommunitySort,
  ]);
  // Persist the snap (see `sort` above) so the choice doesn't silently come
  // back if the pool changes back.
  const feedSortsKey = feedSorts.map((s) => s.id).join(",");
  useEffect(() => {
    setSort((cur) =>
      feedSorts.some((s) => s.id === cur) ? cur : resolveSort(feedSorts),
    );
  }, [feedSortsKey]);

  const [sortSheetOpen, setSortSheetOpen] = useState(false);

  // Persist a community sort choice so it sticks next time you open it.
  const chooseSort = (id: string) => {
    setSort(id);
    if (community && settings.rememberCommunitySort) {
      void setCommunitySort(community.id, "post", id);
    }
  };

  // Analytics: the sort id / window are fixed codes (never a community).
  const reportSort = (id: string, window?: TimeWindow) =>
    track("sort_changed", {
      surface: community ? "community" : "feed",
      sort: id,
      window,
    });

  const sortMeta = feedSorts.find((s) => s.id === sort);
  // "Top"/"Controversial" compose with a window. We seed from the user's default
  // (Settings) but let them re-pick inline per view — Reddit sends it as ?t=,
  // Lemmy folds it into TopHour/TopWeek/… — both cover the same six buckets.
  const [topWindow, setTopWindow] = useState<TimeWindow>(
    settings.topTimeWindow,
  );
  const timeWindow: TimeWindow | undefined = sortMeta?.needsTimeWindow
    ? topWindow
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
      // Only check the live window when re-picking the live sort's.
      selected: pendingSort == null && w === topWindow,
      testID: `sort-window-${w}`,
      onPress: () => {
        // Sort + window land in one render → one reload.
        if (pendingSort) chooseSort(pendingSort);
        reportSort(pendingSort ?? sort, w);
        setTopWindow(w);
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

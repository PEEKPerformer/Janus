import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { NavigationContext } from "@react-navigation/native";
import type { ViewToken } from "@shopify/flash-list";

import {
  useScreenFocused,
  type FocusSource,
} from "./screens/post/useLiveThread";

/**
 * Who may play right now. A clip is "on stage" while its screen is the one in
 * front and, in a list, while its row is on screen. Lists keep scrolled-off
 * rows mounted for reuse and a covered screen stays mounted whole, so without
 * this a feed video keeps talking long after you've left it.
 *
 * Players call {@link useOnStage}. A list says which rows are on screen with
 * {@link useListStage}; in a list that doesn't (or outside one), only focus
 * counts.
 */

const NO_NAVIGATION: FocusSource = {};

/**
 * True while the surrounding screen is in front. Reads the context rather
 * than a prop, so rows needn't be handed `navigation`; true outside a
 * navigator (isolated tests).
 */
export function useMediaFocused(): boolean {
  return useScreenFocused(useContext(NavigationContext) ?? NO_NAVIGATION);
}

/** What one mounted list last said about its rows. */
interface Stage {
  /** Rows on screen; null until it says (or since its rows changed). */
  visible: ReadonlySet<string> | null;
  /**
   * Only the list in front is asked. A feed under a community may hold the
   * same post, scrolled somewhere else entirely.
   */
  focused: boolean;
}

const stages = new Set<Stage>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Has the list in front said this row is off screen? */
function isOffScreen(id: string): boolean {
  for (const s of stages)
    if (s.focused && s.visible && !s.visible.has(id)) return true;
  return false;
}

/**
 * A quarter of the row: a card's text alone doesn't start its clip, and
 * whatever play button you can reach belongs to a row that counts.
 */
const STAGE_VIEWABILITY = {
  itemVisiblePercentThreshold: 25,
  minimumViewTime: 100,
};

/**
 * Report this list's rows: pass the (stable) result to its
 * `viewabilityConfigCallbackPairs`. `data` changing forgets the last report:
 * the list only speaks up when the visible *positions* change, and other
 * posts may sit there now.
 */
export function useListStage<T>(
  data: readonly T[],
  keyOf: (item: T) => string,
): {
  viewabilityConfig: typeof STAGE_VIEWABILITY;
  onViewableItemsChanged: (e: { viewableItems: ViewToken<T>[] }) => void;
}[] {
  const focused = useMediaFocused();
  const stage = useRef<Stage>({ visible: null, focused }).current;
  const pairs = useRef([
    {
      viewabilityConfig: STAGE_VIEWABILITY,
      onViewableItemsChanged: (e: { viewableItems: ViewToken<T>[] }) => {
        stage.visible = new Set(
          e.viewableItems
            .filter((v) => v.item != null)
            .map((v) => keyOf(v.item)),
        );
        changed();
      },
    },
  ]).current;
  useEffect(() => {
    stages.add(stage);
    return () => {
      stages.delete(stage);
      changed();
    };
  }, [stage]);
  useEffect(() => {
    stage.focused = focused;
    changed();
  }, [stage, focused]);
  useEffect(() => {
    stage.visible = null;
    changed();
  }, [stage, data]);
  return pairs;
}

/** May the clip in row `id` play? (`id` omitted: not in a list.) */
export function useOnStage(id?: string): boolean {
  const focused = useMediaFocused();
  const read = () => !!id && isOffScreen(id);
  const off = useSyncExternalStore(subscribe, read, read);
  return focused && !off;
}

// --- One voice at a time -----------------------------------------------------

let speaking: { stop: () => void } | null = null;

/**
 * A clip with sound starts playing: whichever one was talking stops. Returns
 * the release, for when it stops by itself.
 */
export function takeVoice(stop: () => void): () => void {
  const me = { stop };
  const before = speaking;
  speaking = me;
  before?.stop();
  return () => {
    if (speaking === me) speaking = null;
  };
}

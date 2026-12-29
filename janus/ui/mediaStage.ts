import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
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

/** What a clip asks of the list around it. */
interface RowStage {
  /** Has the list said this row is off screen? */
  isOff(id: string): boolean;
  subscribe(fn: () => void): () => void;
}

export interface ListStage<T> extends RowStage {
  /** For the list's `viewabilityConfigCallbackPairs` (stable). */
  pairs: {
    viewabilityConfig: typeof STAGE_VIEWABILITY;
    onViewableItemsChanged: (e: { viewableItems: ViewToken<T>[] }) => void;
  }[];
}

/**
 * A quarter of the row: a card's text alone doesn't start its clip, and
 * whatever play button you can reach belongs to a row that counts.
 */
const STAGE_VIEWABILITY = {
  itemVisiblePercentThreshold: 25,
  minimumViewTime: 100,
};

export const ListStageContext = createContext<RowStage | null>(null);

/**
 * One list's stage. Wrap the list in `ListStageContext.Provider` and pass it
 * `stage.pairs`. `data` changing forgets the last report: the list only speaks
 * up when the visible *positions* change, and other posts may sit there now.
 */
export function useListStage<T>(
  data: readonly T[],
  keyOf: (item: T) => string,
): ListStage<T> {
  const ref = useRef<(ListStage<T> & { reset: () => void }) | null>(null);
  if (!ref.current) {
    let visible: ReadonlySet<string> | null = null;
    const listeners = new Set<() => void>();
    const set = (next: ReadonlySet<string> | null) => {
      visible = next;
      listeners.forEach((fn) => fn());
    };
    ref.current = {
      isOff: (id) => visible !== null && !visible.has(id),
      subscribe: (fn) => {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      reset: () => set(null),
      pairs: [
        {
          viewabilityConfig: STAGE_VIEWABILITY,
          onViewableItemsChanged: ({ viewableItems }) =>
            set(
              new Set(
                viewableItems
                  .filter((v) => v.item != null)
                  .map((v) => keyOf(v.item)),
              ),
            ),
        },
      ],
    };
  }
  const stage = ref.current;
  useEffect(() => stage.reset(), [data, stage]);
  return stage;
}

const noList = () => () => {};

/** May the clip in row `id` play? (`id` omitted: not in a list.) */
export function useOnStage(id?: string): boolean {
  const focused = useMediaFocused();
  const list = useContext(ListStageContext);
  const read = () => !!id && !!list?.isOff(id);
  const off = useSyncExternalStore(list?.subscribe ?? noList, read, read);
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

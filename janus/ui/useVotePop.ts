import { useEffect, useRef } from "react";
import {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { Vote } from "../core/vote";
import { SPRING } from "./motion";

/** How big the arrow is as the vote lands. */
const POPPED = 1.5;

/**
 * A small bounce as your vote lands on `dir` (either way when it's left out).
 * Taking a vote back doesn't bounce, nor does a recycled row that now shows
 * something else: `itemKey` says what it's showing. Reanimated skips it under
 * Reduce Motion.
 */
export function useVotePop(
  itemKey: string | undefined,
  vote: Vote,
  dir?: Vote.Up | Vote.Down,
) {
  const scale = useSharedValue(1);
  const last = useRef({ itemKey, vote });
  useEffect(() => {
    const was = last.current;
    last.current = { itemKey, vote };
    if (was.itemKey !== itemKey || was.vote === vote) return;
    if (vote === Vote.None || (dir !== undefined && vote !== dir)) return;
    scale.value = POPPED;
    scale.value = withSpring(1, SPRING.playful);
  }, [itemKey, vote, dir]);
  return useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
}

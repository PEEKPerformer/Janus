import React, { useEffect, useRef, useState } from "react";
import type { ViewProps } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { DURATION, SPRING } from "../motion";

/**
 * Something that comes and goes in place, without the blink: it fades in, and
 * out again when `shown` turns false, keeping what it last held until it's
 * gone. Reduce Motion skips straight to the end (Reanimated's own doing).
 *
 *   <Reveal shown={count > 0} slide={-12}><Chip … /></Reveal>
 *
 * Give small things floating over a list a `slide`: how far away they start,
 * in points (negative: from above). Glass (Glass.tsx) can't fade, so nothing
 * made of it may be inside while this comes or goes. `onShown` hears that it's
 * all the way in: what it came in over can go.
 */
export function Reveal({
  shown = true,
  still = false,
  slide = 0,
  onShown,
  style,
  children,
  ...view
}: ViewProps & {
  shown?: boolean;
  /** Already there the first time: nothing to show the arrival of. */
  still?: boolean;
  slide?: number;
  onShown?: () => void;
}) {
  const [present, setPresent] = useState(shown);
  if (shown && !present) setPresent(true);
  const held = useRef(children);
  if (shown) held.current = children;
  const at = useSharedValue(shown && still ? 1 : 0);
  useEffect(() => {
    const arrived = (done?: boolean) => {
      "worklet";
      if (done && onShown) runOnJS(onShown)();
    };
    at.value = shown
      ? slide
        ? withSpring(1, SPRING.snappy, arrived)
        : withTiming(1, { duration: DURATION.fade }, arrived)
      : withTiming(0, { duration: DURATION.fade }, (done) => {
          // Not when it was called back halfway out.
          if (done) runOnJS(setPresent)(false);
        });
  }, [shown, slide, at]);
  const look = useAnimatedStyle(() => ({
    opacity: Math.min(1, at.value),
    transform: [{ translateY: (1 - at.value) * slide }],
  }));
  if (!present) return null;
  return (
    <Animated.View
      {...view}
      style={[style, look]}
      pointerEvents={shown ? "box-none" : "none"}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
    >
      {held.current}
    </Animated.View>
  );
}

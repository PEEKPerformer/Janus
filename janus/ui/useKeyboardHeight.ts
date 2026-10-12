import { useEffect, useState } from "react";
import {
  Dimensions,
  Keyboard,
  Platform,
  type KeyboardEvent,
} from "react-native";
import {
  Easing,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

/**
 * Keyboard tracking for bottom-anchored composers.
 *
 * - {@link useKeyboardHeight} — the plain number (0 when hidden), re-rendering
 *   on change. Fine for spacers that don't animate (Sheet's KeyboardSpacer).
 * - {@link useKeyboardOffset} — a Reanimated shared value that animates WITH the
 *   keyboard (W8): on iOS `keyboardWillChangeFrame` carries the system
 *   animation's duration, and we replay it with the keyboard's own curve, so a
 *   composer bound via `useAnimatedStyle` moves in lockstep instead of popping
 *   into place a frame or two late.
 *
 * InputAccessoryView isn't an option for the toolbar: iOS doesn't support it
 * for multiline TextInputs.
 */

const SHOW_EVT =
  Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow";
const HIDE_EVT = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

/**
 * How much of the window's bottom edge the keyboard covers (0 when it's
 * leaving, off-screen, or undocked / floating on iPad). The raw `height` alone
 * would lift composers by a floating keyboard's height even though it covers
 * nothing at the bottom — `screenY` says where it actually sits.
 */
export function heightOf(
  e: KeyboardEvent | undefined,
  windowHeight: number = Dimensions.get("window").height,
): number {
  const end = e?.endCoordinates;
  const h = end?.height && end.height > 0 ? end.height : 0;
  if (!end || !h || typeof end.screenY !== "number" || !(windowHeight > 0))
    return h;
  // Floating / undocked: its bottom sits above the window's bottom edge.
  if (end.screenY + h < windowHeight - 1) return 0;
  return Math.max(0, Math.min(h, windowHeight - end.screenY));
}

export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener(SHOW_EVT, (e) => setHeight(heightOf(e)));
    const hide = Keyboard.addListener(HIDE_EVT, () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

/**
 * The keyboard height as an animated shared value (0 when hidden), driven with
 * the iOS keyboard curve and the event's own duration.
 */
export function useKeyboardOffset(): SharedValue<number> {
  const offset = useSharedValue(0);
  useEffect(() => {
    const animate = (to: number, e?: KeyboardEvent) => {
      const duration = e?.duration && e.duration > 0 ? e.duration : 250;
      // Approximation of UIKit's keyboard curve (private curve 7).
      offset.value = withTiming(to, {
        duration,
        easing: Easing?.bezier
          ? Easing.bezier(0.17, 0.59, 0.4, 0.77)
          : undefined,
      });
    };
    const show = Keyboard.addListener(SHOW_EVT, (e) => animate(heightOf(e), e));
    const hide = Keyboard.addListener(HIDE_EVT, (e) => animate(0, e));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [offset]);
  return offset;
}

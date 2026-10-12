import { useEffect, useState } from "react";
import {
  Dimensions,
  Keyboard,
  Platform,
  type KeyboardEvent,
} from "react-native";
import {
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";

/**
 * Keyboard tracking for bottom-anchored composers.
 *
 * - {@link useKeyboardOffset} — a Reanimated shared value (0 when hidden) that
 *   is FRAME-SYNCED with the keyboard: react-native-keyboard-controller tracks
 *   the keyboard view itself on the UI thread, so a composer bound via
 *   `useAnimatedStyle` moves in lockstep — including while the keyboard is
 *   dragged by an interactive dismissal (`keyboardDismissMode="interactive"`).
 *   Needs `<KeyboardProvider>` (JanusApp mounts it); outside one (unit tests,
 *   where the library is mocked) it reads 0.
 * - {@link useKeyboardHeight} — the plain number (0 when hidden), re-rendering
 *   when the keyboard's frame changes. For values that don't animate (the
 *   composer's expanded max height).
 *
 * For a view that should simply sit on the keyboard, prefer the library's
 * `KeyboardStickyView`; for a form, `KeyboardAwareScrollView`.
 */

const SHOW_EVT =
  Platform.OS === "ios" ? "keyboardWillChangeFrame" : "keyboardDidShow";
const HIDE_EVT = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

/**
 * How much of the window's bottom edge the keyboard covers (0 when it's
 * leaving, off-screen, or undocked / floating on iPad). The raw `height` alone
 * would lift composers by a floating keyboard's height even though it covers
 * nothing at the bottom — `screenY` says where it actually sits.
 *
 * The event's frame is in SCREEN coordinates, which differ from the window's
 * in an iPad Stage Manager window (shorter than the screen, at some origin):
 * - Floating vs docked is decided against the SCREEN: a docked keyboard
 *   always reaches the screen's bottom edge, whatever the window's size.
 * - The covered part is mapped into the window with `windowTop` (the window's
 *   top edge in screen points). JS can't read that origin, so it defaults to
 *   0 — exact for full-screen, Split View and Slide Over windows (all full
 *   height); a short Stage Manager window gets a best-effort figure, clamped
 *   to the keyboard's own height.
 */
export function heightOf(
  e: KeyboardEvent | undefined,
  windowHeight: number = Dimensions.get("window").height,
  screenHeight: number = Dimensions.get("screen").height,
  windowTop: number = 0,
): number {
  const end = e?.endCoordinates;
  const h = end?.height && end.height > 0 ? end.height : 0;
  if (!end || !h || typeof end.screenY !== "number" || !(windowHeight > 0))
    return h;
  const kbBottom = end.screenY + h;
  // Floating / undocked: its bottom sits above the screen's bottom edge (or
  // the window's, when the screen size is unknown).
  const bottomEdge = screenHeight > 0 ? screenHeight : windowHeight;
  if (kbBottom < bottomEdge - 1) return 0;
  const windowBottom = windowTop + windowHeight;
  return Math.max(0, Math.min(h, windowBottom - end.screenY));
}

/** True for a keyboard that has a size but covers nothing at the bottom edge. */
function isFloating(e: KeyboardEvent | undefined): boolean {
  const h = e?.endCoordinates?.height ?? 0;
  return h > 0 && heightOf(e) === 0;
}

/**
 * Is a keyboard ALREADY up and floating when a hook mounts? Seeds the floating
 * state from RN's last known metrics, so a screen opened over a floating iPad
 * keyboard doesn't assume "docked" until the next frame event.
 */
function floatingNow(): boolean {
  try {
    if (!Keyboard.isVisible?.()) return false;
    const m = Keyboard.metrics?.();
    return m ? isFloating({ endCoordinates: m } as KeyboardEvent) : false;
  } catch {
    return false;
  }
}

/**
 * True while the keyboard is up but undocked / floating (iPad), from RN's
 * frame events. keyboard-controller's own state reports the docked height
 * even then — gate anything that reads it on this.
 */
export function useKeyboardFloating(): boolean {
  const [floating, setFloating] = useState(floatingNow);
  useEffect(() => {
    const show = Keyboard.addListener(SHOW_EVT, (e) =>
      setFloating(isFloating(e)),
    );
    const hide = Keyboard.addListener(HIDE_EVT, () => setFloating(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return floating;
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
 * The keyboard's height as a frame-synced shared value (0 when hidden, and 0
 * for a floating iPad keyboard, which covers nothing at the bottom edge).
 */
export function useKeyboardOffset(): SharedValue<number> {
  const { height } = useReanimatedKeyboardAnimation();
  // keyboard-controller reports the docked keyboard's height even when it's
  // floating; the RN frame event says where it actually sits.
  const docked = useSharedValue(floatingNow() ? 0 : 1);
  useEffect(() => {
    const sub = Keyboard.addListener(SHOW_EVT, (e) => {
      docked.value = isFloating(e) ? 0 : 1;
    });
    return () => sub.remove();
  }, [docked]);
  return useDerivedValue(() => docked.value * Math.max(0, -height.value));
}

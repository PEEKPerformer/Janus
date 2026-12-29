/**
 * Glass — the surface of a control that floats over content (the compose and
 * jump buttons, the "N new posts" pill): Liquid Glass on iOS 26 and later,
 * the plain filled surface with a shadow everywhere else and under Reduce
 * Transparency.
 *
 * Only for small floating controls. Bars, sheets, cards and toasts stay
 * opaque: they hold text to read, and glass over a moving list isn't still.
 *
 * API:
 *   <Glass
 *     fill: string        // the surface's colour, solid without glass
 *     prominent?: boolean // glass takes the fill's colour (a call to action);
 *                         // otherwise it's clear, over a wash of the fill
 *     style?              // size, corners, layout — never a background
 *     testID?
 *   >{children}</Glass>
 *
 *   useGlass()            // is it glass here? (a glyph's colour can depend on it)
 *
 * It draws; the Pressable around it does the touch handling. Move it with
 * transforms: glass inside something with an opacity below 1 isn't drawn
 * right, so nothing around it may fade.
 */
import React, { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from "expo-glass-effect";
import { useTheme, withAlpha } from "../theme";
import { SHADOW_COLOR } from "../mediaColors";

/**
 * How much of the fill lies under the glass. Glass takes on what's behind it,
 * and over a white picture that isn't enough for a white glyph: this much
 * keeps the glyph at 3:1 over anything (Glass.test.tsx).
 */
const WASH = { prominent: 0.7, clear: 0.55 };

/** Can this phone draw it? Constant for the life of the app. */
let supported: boolean | undefined;
function glassSupported(): boolean {
  if (supported === undefined) {
    try {
      // The second is for early iOS 26 betas, which crash without the API.
      supported = isLiquidGlassAvailable() && isGlassEffectAPIAvailable();
    } catch {
      supported = false;
    }
  }
  return supported;
}

// Reduce Transparency, shared by every surface (as Reduce Motion is in
// motion.ts), so a new one doesn't start as glass and then change its mind.
let opaque = false;
let primed = false;
const listeners = new Set<(on: boolean) => void>();

function setOpaque(on: boolean): void {
  if (on === opaque) return;
  opaque = on;
  for (const l of listeners) l(on);
}

function prime(): void {
  if (primed) return;
  primed = true;
  void Promise.resolve(AccessibilityInfo.isReduceTransparencyEnabled?.())
    .then((on) => setOpaque(!!on))
    .catch(() => {});
  AccessibilityInfo.addEventListener?.("reduceTransparencyChanged", (on) =>
    setOpaque(!!on),
  );
}

/** Test hook: forget what the phone answered. */
export function __resetGlass(): void {
  supported = undefined;
  opaque = false;
  primed = false;
}

/** Whether floating controls are glass here. */
export function useGlass(): boolean {
  const [solid, setSolid] = useState(opaque);
  useEffect(() => {
    if (!glassSupported()) return;
    prime();
    setSolid(opaque);
    listeners.add(setSolid);
    return () => {
      listeners.delete(setSolid);
    };
  }, []);
  return glassSupported() && !solid;
}

export function Glass({
  fill,
  prominent = false,
  style,
  testID,
  children,
}: {
  fill: string;
  prominent?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children?: React.ReactNode;
}) {
  const t = useTheme();
  const glass = useGlass();
  if (!glass)
    return (
      <View
        style={[styles.raised, { backgroundColor: fill }, style]}
        testID={testID}
      >
        {children}
      </View>
    );
  return (
    <GlassView
      // The app's own light/dark setting, which can differ from the phone's.
      colorScheme={t.scheme}
      tintColor={prominent ? fill : undefined}
      pointerEvents="none"
      style={[
        {
          backgroundColor: withAlpha(
            fill,
            prominent ? WASH.prominent : WASH.clear,
          ),
        },
        style,
      ]}
      testID={testID}
    >
      {children}
    </GlassView>
  );
}

const styles = StyleSheet.create({
  raised: {
    shadowColor: SHADOW_COLOR,
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
});

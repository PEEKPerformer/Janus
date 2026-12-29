import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useTheme } from "../../theme";
import { rubberBand, SPRING } from "../../motion";
import { playHaptic } from "../../haptics";
import { a11yActionProps, announce } from "../../a11y";
import { Glass, useGlass } from "../../components/Glass";
import { PressableScale } from "../../components/PressableScale";

type Side = "left" | "right";

const SIZE = 48;
const EDGE = 18;
/** Travel before a touch is a drag, so a tap or a long-press isn't one. */
const DRAG_FROM = 10;
/** How far it gives past where it can go. */
const GIVE = 24;
/** A flick counts for where it would be this much later (seconds). */
const FLICK_S = 0.15;

/**
 * Jump between top-level comments relative to what's on screen (T8): tap for
 * the next one, long-press for the previous one (Voyager's JumpFab). It can
 * be dragged to the other side of the screen, and `onMove` is where it stays.
 */
export function JumpFab({
  bottom,
  side = "right",
  onNext,
  onPrev,
  onMove,
}: {
  bottom: number;
  side?: Side;
  onNext: () => void;
  onPrev: () => void;
  onMove?: (side: Side) => void;
}) {
  const t = useTheme();
  const glass = useGlass();
  // It comes with the comments, and back when the composer closes: grow in
  // rather than blink on over the text.
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(1, SPRING.snappy);
  }, [shown]);

  // Laid out on the side it came up on, and only ever moved from there, so
  // letting go of it on the other side is one motion.
  const [home] = useState(side);
  const [width, setWidth] = useState(0);
  const across =
    Math.max(0, width - 2 * EDGE - SIZE) * (home === "right" ? -1 : 1);
  const placeOf = (s: Side) => (s === home ? 0 : across);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const start = useSharedValue(0);
  const target = placeOf(side);
  const headed = useRef(0);
  useEffect(() => {
    if (headed.current === target) return;
    headed.current = target;
    x.value = withSpring(target, SPRING.snappy);
  }, [target, x]);

  const drop = (to: Side) => {
    headed.current = placeOf(to);
    if (to === side) return;
    playHaptic("light");
    onMove?.(to);
  };
  const away: Side = home === "right" ? "left" : "right";
  const pan = Gesture.Pan()
    .withTestId("jump-fab-drag")
    .enabled(!!onMove && across !== 0)
    .minDistance(DRAG_FROM)
    .onStart(() => {
      start.value = x.value;
    })
    .onUpdate((e) => {
      const to = start.value + e.translationX;
      const low = Math.min(0, across);
      const high = Math.max(0, across);
      if (to < low) x.value = low + rubberBand(to - low, GIVE);
      else if (to > high) x.value = high + rubberBand(to - high, GIVE);
      else x.value = to;
      // It lives at the bottom: it gives a little, and goes back.
      y.value = rubberBand(e.translationY, GIVE);
    })
    .onEnd((e, finished) => {
      const flung = x.value + e.velocityX * FLICK_S;
      // Cancelled (a call, a notification pulled down) isn't letting go.
      const over = finished
        ? Math.abs(flung) > Math.abs(across) / 2 && flung * across > 0
        : side !== home;
      x.value = withSpring(over ? across : 0, {
        ...SPRING.snappy,
        velocity: e.velocityX,
      });
      y.value = withSpring(0, SPRING.snappy);
      if (finished) runOnJS(drop)(over ? away : home);
    });

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.value },
      { translateY: y.value },
      { scale: shown.value },
    ],
  }));
  const other: Side = side === "right" ? "left" : "right";
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="box-none"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      testID="jump-fab-area"
    >
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.fab, { bottom, [home]: EDGE }, style]}>
          <PressableScale
            onPress={onNext}
            onLongPress={onPrev}
            accessibilityRole="button"
            accessibilityLabel="Jump to next comment"
            accessibilityHint="Long-press for the previous comment"
            {...a11yActionProps(
              [
                { name: "previous", label: "Previous comment" },
                ...(onMove
                  ? [{ name: "move", label: `Move to the ${other}` }]
                  : []),
              ],
              (name) => {
                if (name === "previous") onPrev();
                else if (name === "move") {
                  onMove?.(other);
                  announce(`Jump button on the ${other}`);
                }
              },
            )}
            testID="jump-fab"
          >
            {/* It sits on the text you're reading: as glass, it's clear. */}
            <Glass
              fill={glass ? t.colors.bgElevated : t.colors.accentActive}
              style={styles.disc}
            >
              <Ionicons
                name="chevron-down"
                size={22}
                color={glass ? t.colors.text : t.colors.onAccent}
              />
            </Glass>
          </PressableScale>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  fab: { position: "absolute" },
  disc: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});

import React, { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { Image } from "expo-image";
import { SPRING } from "../motion";
import { usePackImage } from "../usePackImage";
import { NotInPack, NOT_IN_PACK_LABEL } from "./NotInPack";

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DISMISS_DY = 120;
const DISMISS_VY = 800;

/**
 * One zoomable, pannable, swipe-to-dismiss image page — all on the UI thread via
 * react-native-reanimated + the modern Gesture API (120fps on ProMotion). Pinch,
 * pan, double-tap, and the dismiss-drag never touch the JS thread, so a heavy
 * feed never makes the lightbox stutter.
 *
 * Gestures:
 *  - pinch to zoom (1–4×), double-tap to toggle 1× / 2.5×
 *  - pan when zoomed (clamped to image bounds)
 *  - swipe in any direction at 1× to dismiss: the image tracks your finger, the
 *    backdrop fades proportionally, and on release a real throw flings it out
 *    (velocity-aware) while a short drag springs back
 *
 * At 1× the pan only claims vertical drags (failing horizontal ones) so a parent
 * paging ScrollView can move between gallery images; `onZoomChange` lets the
 * parent disable paging while zoomed. `backdrop` is a shared value owned by the
 * host screen so every page fades the one backdrop.
 *
 * `dismissible={false}` (the Reel) drops swipe-to-dismiss: at 1× the pan is
 * disabled outright so the host's vertical/horizontal pagers own every drag,
 * and only pinch / double-tap zoom remain. Pass `width`/`height` when the page
 * isn't the window (the Reel measures its own viewport).
 *
 * VoiceOver: the image is an `accessible` image element labelled
 * `accessibilityLabel` (alt text / "Image i of n"; default "Image").
 */
export function ZoomableImage({
  uri,
  placeholder,
  backdrop,
  onRequestClose,
  onZoomChange,
  dismissible = true,
  width: widthProp,
  height: heightProp,
  accessibilityLabel,
}: {
  uri: string;
  /** Low-res URI shown (blurred) until the full image loads. */
  placeholder?: string;
  /** Host-owned backdrop opacity, faded by the dismiss drag. */
  backdrop?: SharedValue<number>;
  onRequestClose?: () => void;
  onZoomChange?: (zoomed: boolean) => void;
  /** Swipe-to-dismiss at 1× (default true). False = zoom only. */
  dismissible?: boolean;
  width?: number;
  height?: number;
  accessibilityLabel?: string;
}) {
  const win = useWindowDimensions();
  // Offline: the pack's files, then the image cache, then "Not in your pack".
  const packImg = usePackImage(uri, placeholder);
  const width = widthProp ?? win.width;
  const height = heightProp ?? win.height;
  const [zoomed, setZoomedState] = useState(false);
  // Mirrors of the latest zoom flag / callback for the unmount report below.
  const zoomedRef = useRef(false);
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);

  const setZoomed = (z: boolean) => {
    if (zoomedRef.current === z) return;
    zoomedRef.current = z;
    setZoomedState(z);
    onZoomChangeRef.current?.(z);
  };

  // Unmounted while zoomed (the Reel re-blurs a revealed image, a page is
  // virtualized away): report it, or the host's pagers stay disabled forever.
  useEffect(
    () => () => {
      if (zoomedRef.current) {
        zoomedRef.current = false;
        onZoomChangeRef.current?.(false);
      }
    },
    [],
  );

  const reset = () => {
    "worklet";
    scale.value = withSpring(1, SPRING.snappy);
    savedScale.value = 1;
    tx.value = withSpring(0, SPRING.snappy);
    ty.value = withSpring(0, SPRING.snappy);
    savedTx.value = 0;
    savedTy.value = 0;
  };

  const gesture = useMemo(() => {
    const clamp = (v: number, lo: number, hi: number) => {
      "worklet";
      return Math.min(hi, Math.max(lo, v));
    };

    const pinch = Gesture.Pinch()
      .withTestId("zoom-pinch")
      // Claim zoom as soon as the pinch starts, not when it ends: the host
      // disables its pagers on the flag, so a pinch can't also page the Reel.
      .onStart(() => {
        if (savedScale.value <= 1.01) runOnJS(setZoomed)(true);
      })
      .onUpdate((e) => {
        scale.value = clamp(savedScale.value * e.scale, 1, MAX_SCALE);
      })
      .onEnd(() => {
        savedScale.value = scale.value;
        if (scale.value <= 1.01) {
          reset();
          runOnJS(setZoomed)(false);
        } else {
          runOnJS(setZoomed)(true);
        }
      });

    let pan = Gesture.Pan()
      .maxPointers(1)
      .onUpdate((e) => {
        if (savedScale.value > 1.01) {
          const maxX = Math.max(0, ((savedScale.value - 1) * width) / 2);
          const maxY = Math.max(0, ((savedScale.value - 1) * height) / 2);
          tx.value = clamp(savedTx.value + e.translationX, -maxX, maxX);
          ty.value = clamp(savedTy.value + e.translationY, -maxY, maxY);
        } else {
          // 1×: track the finger and fade the backdrop with the pull distance.
          ty.value = e.translationY;
          tx.value = e.translationX * 0.5;
          if (backdrop)
            backdrop.value = clamp(1 - Math.abs(e.translationY) / 400, 0.15, 1);
        }
      })
      .onEnd((e) => {
        if (savedScale.value > 1.01) {
          savedTx.value = tx.value;
          savedTy.value = ty.value;
          return;
        }
        const far = Math.abs(e.translationY) > DISMISS_DY;
        // A fling dismisses in either direction (an upward throw used to be
        // ignored even though a long upward drag closed).
        if (far || Math.abs(e.velocityY) > DISMISS_VY) {
          if (backdrop) backdrop.value = withTiming(0, { duration: 160 });
          const toward = far ? e.translationY : e.velocityY;
          const dir = toward >= 0 ? 1 : -1;
          ty.value = withTiming(dir * height, { duration: 200 }, (done) => {
            if (done && onRequestClose) runOnJS(onRequestClose)();
          });
        } else {
          tx.value = withSpring(0, SPRING.snappy);
          ty.value = withSpring(0, { ...SPRING.snappy, velocity: e.velocityY });
          if (backdrop) backdrop.value = withSpring(1, SPRING.gentle);
        }
      });
    // At 1× claim only vertical (dismiss), letting horizontal pass to the pager;
    // zoomed, claim both axes for panning.
    pan = zoomed
      ? pan.activeOffsetX([-5, 5]).activeOffsetY([-5, 5])
      : pan.activeOffsetY([-12, 12]).failOffsetX([-12, 12]);
    // Not dismissible: nothing to drag at 1×, so leave every drag to the host.
    if (!dismissible) pan = pan.enabled(zoomed);

    const doubleTap = Gesture.Tap()
      .withTestId("zoom-double-tap")
      .numberOfTaps(2)
      .maxDelay(260)
      .onEnd(() => {
        if (savedScale.value > 1.01) {
          reset();
          runOnJS(setZoomed)(false);
        } else {
          scale.value = withSpring(DOUBLE_TAP_SCALE, SPRING.snappy);
          savedScale.value = DOUBLE_TAP_SCALE;
          runOnJS(setZoomed)(true);
        }
      });

    return Gesture.Race(doubleTap, Gesture.Simultaneous(pinch, pan));
  }, [zoomed, width, height, uri, dismissible]);

  const imgStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[styles.page, { width, height }]}>
        <Animated.View style={[styles.fill, imgStyle]}>
          {packImg.missing ? (
            <NotInPack
              onMedia
              label={`${accessibilityLabel ?? "Image"}, ${NOT_IN_PACK_LABEL.replace(/^Image /, "")}`}
              style={styles.fill}
              testID="zoomable-not-in-pack"
            />
          ) : (
            <Image
              source={{ uri: packImg.uri }}
              placeholder={
                packImg.placeholder ? { uri: packImg.placeholder } : undefined
              }
              placeholderContentFit="contain"
              style={styles.fill}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={150}
              onError={packImg.onError}
              // expo-image is skipped by VoiceOver unless `accessible`. The
              // zoom/dismiss gestures aren't VoiceOver gestures, so no hint:
              // the host offers close via the escape gesture and a button.
              accessible
              accessibilityRole="image"
              accessibilityLabel={accessibilityLabel ?? "Image"}
            />
          )}
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  page: { alignItems: "center", justifyContent: "center" },
  fill: { flex: 1, width: "100%" },
});

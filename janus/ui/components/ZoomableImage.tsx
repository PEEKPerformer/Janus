import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { Image } from "expo-image";
import { SPRING } from "../motion";
import { useTheme } from "../theme";
import { usePackImage } from "../usePackImage";
import { peekImageAspect, rememberImageAspect } from "../imageAspectCache";
import {
  bandOffset,
  bandScale,
  doubleTapScale,
  fitSize,
  maxScale,
  offsetFor,
  panLimit,
} from "../zoomMath";
import { MediaError } from "./MediaError";
import { NotInPack, NOT_IN_PACK_LABEL } from "./NotInPack";

/** Pulled this far (pt) at 1×, letting go closes. */
const DISMISS_DY = 120;
/** Or thrown this fast (pt/s). */
const DISMISS_VY = 800;
/** How much the picture shrinks by the time it's been pulled a page away. */
const DISMISS_SHRINK = 0.35;
/** Longest side (px) worth decoding whole: past it the GPU can't hold it. */
const MAX_TEXTURE = 16384;
/** A spinner that shows for less than this reads as a flicker. */
const SPINNER_DELAY_MS = 300;
/** With the low-res copy up there's something to look at: wait longer. */
const SPINNER_DELAY_PREVIEW_MS = 900;

const clamp = (v: number, lo: number, hi: number) => {
  "worklet";
  return Math.min(hi, Math.max(lo, v));
};

/**
 * One zoomable, pannable, swipe-to-dismiss image page — all on the UI thread via
 * react-native-reanimated + the modern Gesture API (120fps on ProMotion). Pinch,
 * pan, double-tap, and the dismiss-drag never touch the JS thread, so a heavy
 * feed never makes the lightbox stutter.
 *
 * Gestures (the arithmetic is ui/zoomMath.ts):
 *  - pinch to zoom about the fingers, moving them pans; past either end it
 *    turns heavy and springs back
 *  - double-tap zooms in on the spot you tapped, again zooms out. A long
 *    screenshot zooms to the page's full width.
 *  - pan when zoomed: heavy past the picture's own edge (not the page's), and
 *    it glides on when thrown
 *  - pull at 1× to dismiss: the image follows your finger and shrinks, the
 *    backdrop fades with it, and on release a throw flings it out while a
 *    short drag, or one you turn around, springs back
 *  - a single tap is the host's (`onTap`): the viewer hides its buttons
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
 * Loading: `placeholder` shows until the image arrives, then a spinner if
 * it's slow; a failure says so and offers another try, over the placeholder
 * when there is one.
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
  onTap,
  dismissible = true,
  active = true,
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
  /** A single tap (never the first half of a double-tap). */
  onTap?: () => void;
  /** Swipe-to-dismiss at 1× (default true). False = zoom only. */
  dismissible?: boolean;
  /** It's the page on screen, not a neighbour kept ready (default true). */
  active?: boolean;
  width?: number;
  height?: number;
  accessibilityLabel?: string;
}) {
  const win = useWindowDimensions();
  const t = useTheme();
  // Offline: the pack's files, then the image cache, then "Not in your pack".
  const packImg = usePackImage(uri, placeholder);
  const width = widthProp ?? win.width;
  const height = heightProp ?? win.height;
  const [zoomed, setZoomedState] = useState(false);
  // Mirrors of the latest zoom flag / callbacks: the gestures below outlive
  // the render that built them.
  const zoomedRef = useRef(false);
  const latest = useRef({ onZoomChange, onRequestClose, onTap });
  latest.current = { onZoomChange, onRequestClose, onTap };

  // expo-image decodes to the size it's drawn at, and a zoom is only a
  // transform: magnified, that copy is a blur (a long screenshot, fitted, is
  // a few hundred pixels wide). Zooming swaps in the full-size pixels.
  const [sharp, setSharp] = useState(false);
  const canSharpen = useRef(true);

  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const waiting = !loaded && !packImg.failed && !packImg.missing;
  useEffect(() => setLoaded(false), [uri, packImg.attempt]);
  useEffect(() => {
    if (!waiting) return undefined;
    const id = setTimeout(
      () => setSlow(true),
      placeholder ? SPINNER_DELAY_PREVIEW_MS : SPINNER_DELAY_MS,
    );
    return () => {
      clearTimeout(id);
      setSlow(false);
    };
  }, [waiting, placeholder]);

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  // Where the last gesture settled (or is springing to): 1 = not zoomed.
  const savedScale = useSharedValue(1);
  // The picture's shape, 0 until known. Limits come from it, not the page.
  const [knownRatio] = useState(() => peekImageAspect(uri) ?? 0);
  const ratio = useSharedValue(knownRatio);
  // The pinch in progress: its start, and the fingers' last midpoint.
  const pinching = useSharedValue(false);
  const pinch0 = useSharedValue({ s: 1, tx: 0, ty: 0, fx: 0, fy: 0 });
  const focal = useSharedValue({ x: 0, y: 0 });
  // The pan's own running total, before any resistance, and the translation
  // it has already counted (a pinch joining in must not add up twice).
  const raw = useSharedValue({ x: 0, y: 0 });
  const seen = useSharedValue({ x: 0, y: 0 });
  // A pinch took part in this pan. Back at 1× the pinch has already sent the
  // picture home, and what `raw` has left of it isn't a pull to close.
  const pinched = useSharedValue(false);

  const setZoomed = (z: boolean) => {
    if (z && canSharpen.current) setSharp(true);
    if (zoomedRef.current === z) return;
    zoomedRef.current = z;
    setZoomedState(z);
    latest.current.onZoomChange?.(z);
  };
  const requestClose = () => latest.current.onRequestClose?.();
  const tap = () => latest.current.onTap?.();

  // Unmounted while zoomed (the Reel re-blurs a revealed image, a page is
  // virtualized away): report it, or the host's pagers stay disabled forever.
  useEffect(
    () => () => {
      if (zoomedRef.current) {
        zoomedRef.current = false;
        latest.current.onZoomChange?.(false);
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
    if (backdrop) backdrop.value = withSpring(1, SPRING.gentle);
  };

  // Rotation: the offsets were for the old page.
  const lastSize = useRef({ width, height });
  useEffect(() => {
    const was = lastSize.current;
    if (was.width === width && was.height === height) return;
    lastSize.current = { width, height };
    if (!zoomedRef.current) return;
    reset();
    setZoomed(false);
  }, [width, height]);

  const gesture = useMemo(() => {
    /** Spring to `to`× about (fx, fy), inside the picture's edges. */
    const settle = (to: number, fx: number, fy: number) => {
      "worklet";
      const fit = fitSize(ratio.value, width, height);
      const lx = panLimit(fit.width, to, width);
      const ly = panLimit(fit.height, to, height);
      const s = scale.value;
      tx.value = withSpring(
        clamp(offsetFor(fx, fx, tx.value, s, to), -lx, lx),
        SPRING.snappy,
      );
      ty.value = withSpring(
        clamp(offsetFor(fy, fy, ty.value, s, to), -ly, ly),
        SPRING.snappy,
      );
      scale.value = withSpring(to, SPRING.snappy);
      savedScale.value = to;
    };

    const pinch = Gesture.Pinch()
      .withTestId("zoom-pinch")
      // Claim zoom as soon as the pinch starts, not when it ends: the host
      // disables its pagers on the flag, so a pinch can't also page the Reel.
      .onStart((e) => {
        cancelAnimation(scale);
        cancelAnimation(tx);
        cancelAnimation(ty);
        pinching.value = true;
        pinched.value = true;
        const fx = e.focalX - width / 2;
        const fy = e.focalY - height / 2;
        pinch0.value = { s: scale.value, tx: tx.value, ty: ty.value, fx, fy };
        focal.value = { x: fx, y: fy };
        if (savedScale.value <= 1.01) runOnJS(setZoomed)(true);
      })
      .onUpdate((e) => {
        // One finger lifted: the "midpoint" jumps to the other one.
        if (e.numberOfPointers < 2) return;
        const p = pinch0.value;
        const s = bandScale(
          p.s * e.scale,
          maxScale(ratio.value, width, height),
        );
        const fx = e.focalX - width / 2;
        const fy = e.focalY - height / 2;
        scale.value = s;
        tx.value = offsetFor(p.fx, fx, p.tx, p.s, s);
        ty.value = offsetFor(p.fy, fy, p.ty, p.s, s);
        focal.value = { x: fx, y: fy };
      })
      .onEnd(() => {
        pinching.value = false;
        const to = clamp(scale.value, 1, maxScale(ratio.value, width, height));
        if (to <= 1.01) {
          reset();
          runOnJS(setZoomed)(false);
        } else {
          settle(to, focal.value.x, focal.value.y);
          runOnJS(setZoomed)(true);
        }
      });

    let pan = Gesture.Pan()
      .withTestId("zoom-pan")
      .maxPointers(1)
      .onStart((e) => {
        // Catch a glide under the finger.
        cancelAnimation(tx);
        cancelAnimation(ty);
        raw.value = { x: tx.value, y: ty.value };
        seen.value = { x: e.translationX, y: e.translationY };
        pinched.value = pinching.value;
      })
      .onUpdate((e) => {
        const dx = e.translationX - seen.value.x;
        const dy = e.translationY - seen.value.y;
        seen.value = { x: e.translationX, y: e.translationY };
        if (pinching.value) {
          raw.value = { x: tx.value, y: ty.value };
          return;
        }
        const x = raw.value.x + dx;
        const y = raw.value.y + dy;
        raw.value = { x, y };
        const s = savedScale.value;
        if (s > 1.01) {
          const fit = fitSize(ratio.value, width, height);
          tx.value = bandOffset(x, panLimit(fit.width, s, width), width);
          ty.value = bandOffset(y, panLimit(fit.height, s, height), height);
        } else if (!pinched.value) {
          // 1×: track the finger, and shrink and fade with the pull.
          tx.value = x;
          ty.value = y;
          scale.value = 1 - DISMISS_SHRINK * clamp(Math.abs(y) / height, 0, 1);
          if (backdrop) backdrop.value = clamp(1 - Math.abs(y) / 400, 0.15, 1);
        }
      })
      .onEnd((e) => {
        if (pinching.value) return;
        const { x, y } = raw.value;
        const s = savedScale.value;
        if (s > 1.01) {
          const fit = fitSize(ratio.value, width, height);
          const glide = (v: number, limit: number, velocity: number) => {
            "worklet";
            return Math.abs(v) >= limit
              ? withSpring(clamp(v, -limit, limit), {
                  ...SPRING.snappy,
                  velocity,
                })
              : withDecay({ velocity, clamp: [-limit, limit] });
          };
          tx.value = glide(x, panLimit(fit.width, s, width), e.velocityX);
          ty.value = glide(y, panLimit(fit.height, s, height), e.velocityY);
          return;
        }
        if (pinched.value) return;
        const thrown = Math.abs(e.velocityY) > DISMISS_VY;
        const far = Math.abs(y) > DISMISS_DY;
        // Flicked back the way it came: a change of mind, however far it got.
        const turned = y * e.velocityY < 0 && Math.abs(e.velocityY) > 300;
        // A fling dismisses in either direction (an upward throw used to be
        // ignored even though a long upward drag closed).
        if ((far || thrown) && !turned) {
          if (backdrop) backdrop.value = withTiming(0, { duration: 160 });
          const dir = (far ? y : e.velocityY) >= 0 ? 1 : -1;
          tx.value = withTiming(x + e.velocityX * 0.2, { duration: 200 });
          ty.value = withTiming(dir * height, { duration: 200 }, (done) => {
            if (done) runOnJS(requestClose)();
          });
        } else {
          tx.value = withSpring(0, {
            ...SPRING.snappy,
            velocity: e.velocityX,
          });
          ty.value = withSpring(0, { ...SPRING.snappy, velocity: e.velocityY });
          scale.value = withSpring(1, SPRING.snappy);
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
      .onEnd((e) => {
        if (savedScale.value > 1.01) {
          reset();
          runOnJS(setZoomed)(false);
        } else {
          settle(
            doubleTapScale(ratio.value, width, height),
            e.x - width / 2,
            e.y - height / 2,
          );
          runOnJS(setZoomed)(true);
        }
      });
    const singleTap = Gesture.Tap()
      .withTestId("zoom-tap")
      .maxDuration(250)
      .onEnd((_e, ok) => {
        if (ok) runOnJS(tap)();
      });

    return Gesture.Race(
      // Only wait out a possible second tap where a first one does something.
      onTap ? Gesture.Exclusive(doubleTap, singleTap) : doubleTap,
      Gesture.Simultaneous(pinch, pan),
    );
  }, [zoomed, width, height, uri, dismissible, !!onTap]);

  const imgStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value },
      { scale: scale.value },
    ],
  }));

  return (
    <View style={{ width, height }}>
      <GestureDetector gesture={gesture}>
        <Animated.View style={[styles.page, { width, height }]}>
          <Animated.View
            style={[styles.fill, imgStyle]}
            testID="zoomable-content"
          >
            {packImg.missing ? (
              <NotInPack
                onMedia
                label={`${accessibilityLabel ?? "Image"}, ${NOT_IN_PACK_LABEL.replace(/^Image /, "")}`}
                style={styles.fill}
                testID="zoomable-not-in-pack"
              />
            ) : (
              <Image
                key={packImg.attempt}
                source={{ uri: packImg.uri }}
                placeholder={
                  packImg.placeholder ? { uri: packImg.placeholder } : undefined
                }
                placeholderContentFit="contain"
                style={styles.fill}
                contentFit="contain"
                cachePolicy="memory-disk"
                transition={150}
                allowDownscaling={!sharp}
                onLoad={(e) => {
                  const { width: w, height: h, isAnimated } = e?.source ?? {};
                  if (w && h) {
                    ratio.value = w / h;
                    rememberImageAspect(uri, w, h);
                  }
                  // A reload would start an animation over.
                  canSharpen.current =
                    !isAnimated && Math.max(w ?? 0, h ?? 0) <= MAX_TEXTURE;
                  setLoaded(true);
                }}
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
      {/* Beside the gestures, not under them: a tap on the button is only that. */}
      {packImg.failed ? (
        <MediaError
          message="Couldn't load this image."
          onRetry={packImg.retry}
          announce={active}
        />
      ) : waiting && slow ? (
        <View style={styles.spinner} pointerEvents="none">
          <ActivityIndicator
            color={t.colors.onMedia}
            accessibilityLabel="Loading image"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { alignItems: "center", justifyContent: "center" },
  fill: { flex: 1, width: "100%" },
  spinner: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});

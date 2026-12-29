import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView as RNScrollView,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { ScrollView } from "react-native-gesture-handler";
import { Image } from "expo-image";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { ZoomableImage } from "../components/ZoomableImage";
import { MediaCaption } from "../components/MediaCaption";
import { shareImage, saveImageToLibrary } from "../shareMedia";
import { MEDIA_BLACK } from "../mediaColors";
import { spacing, useTheme } from "../theme";
import { IconButton } from "../components/IconButton";
import { showToast, ToastHost } from "../components/Toast";
import { announce, useScreenReader } from "../a11y";
import { useDataSaver } from "../dataSaver";
import { DURATION } from "../motion";
import { isPadDevice } from "../layout";
import { isWritten } from "../imageViewer";
import { noteUsage } from "../../app/usageStats";

type Props = NativeStackScreenProps<RootStackParamList, "ImageViewer">;

// How many pages either side of the current one stay mounted. A big gallery used
// to eager-mount every full-res page; we keep a small window and let the rest be
// cheap spacers, preloading the immediate neighbours so paging still feels instant.
const WINDOW = 1;

// The least a notch or a Dynamic Island takes at the top. Anywhere else (an
// iPad, an iPhone with a Home button) what's up there is the status bar, 20 to
// 40pt of it.
const NOTCH = 42;

/**
 * Full-screen in-app image viewer (lightbox). Pinch / double-tap to zoom, pan
 * when zoomed, swipe to dismiss, and page horizontally through a gallery. The
 * share button sends the actual image file (see {@link shareImage}) so it can go
 * straight into a chat. The poster's caption and link sit under the picture; a
 * tap on the picture puts the buttons and caption away, and they fade with the
 * backdrop as you pull it to close.
 *
 * VoiceOver: each page is an image element labelled with its alt text, what
 * the text around it calls it, or "Image i of n"; a page turn announces the
 * new position; the two-finger escape (Z) gesture closes. Presented as a
 * transparentModal, which covers the app's toast layer, so it mounts its own
 * ToastHost for the Save outcome. Rotation re-anchors the pager on the current
 * page (I9).
 */
export function ImageViewerScreen({ route, navigation }: Props) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const ink = t.colors.onMedia;
  const {
    images,
    index = 0,
    placeholders,
    labels,
    alts,
    captions,
    links,
  } = route.params;
  const n = images.length;
  const nameOf = (i: number) => alts?.[i]?.trim() || labels?.[i]?.trim();
  const pageLabel = (i: number) =>
    nameOf(i) || (n > 1 ? `Image ${i + 1} of ${n}` : "Image");
  const captionAt = (i: number) =>
    captions?.[i]?.trim() ||
    (isWritten(labels?.[i]) ? labels![i].trim() : undefined);
  const placeholderAt = (i: number) => {
    const p = placeholders?.[i];
    return p && p !== images[i] ? p : undefined;
  };
  const start = Math.min(Math.max(index, 0), Math.max(0, images.length - 1));

  const backdrop = useSharedValue(1);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));
  // Buttons and caption: a tap on the picture hides them, so they never sit
  // on what you're trying to read. Never under VoiceOver, whose activation of
  // the image lands as a tap.
  const [chrome, setChrome] = useState(true);
  const screenReader = useScreenReader();
  const shown = chrome || screenReader;
  // Without a notch, hiding the clock takes away the space it stood in: these
  // buttons would jump up as they fade, and the screen behind would move, then
  // move back when you pull the picture away. There it stays.
  const clockCanGo = insets.top >= NOTCH && !isPadDevice();
  const chromeOpacity = useSharedValue(1);
  useEffect(() => {
    chromeOpacity.value = withTiming(shown ? 1 : 0, {
      duration: DURATION.fade,
    });
  }, [shown, chromeOpacity]);
  const chromeStyle = useAnimatedStyle(() => ({
    // Gone well before the picture is: 1 → 0 over the first half of the pull.
    opacity: chromeOpacity.value * Math.max(0, backdrop.value * 2 - 1),
  }));
  const toggleChrome = () => setChrome((v) => !v);
  const [current, setCurrent] = useState(start);
  // "Your Janus": each distinct image you land on counts once per open.
  const viewed = useRef(new Set<number>());
  useEffect(() => {
    if (viewed.current.has(current)) return;
    viewed.current.add(current);
    noteUsage("imagesViewed");
  }, [current]);
  const [zoomed, setZoomed] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">(
    "idle",
  );

  const close = () => navigation.goBack();
  const pager = useRef<RNScrollView>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    },
    [],
  );
  // Rotation / window resize: page width changed, so the old offset now
  // points between pages. Re-anchor on the current page.
  const lastWidth = useRef(width);
  useEffect(() => {
    if (lastWidth.current === width) return;
    lastWidth.current = width;
    pager.current?.scrollTo({ x: current * width, y: 0, animated: false });
    // only on width changes (the ref/index reads are deliberately the latest values)
  }, [width]);

  // Warm the immediate neighbours so a page-turn lands on a decoded image.
  // Under the data saver a page shows its small copy until you turn to it.
  const saver = useDataSaver();
  const [turnedTo, setTurnedTo] = useState<ReadonlySet<number>>(
    () => new Set([start]),
  );
  const ahead = (i: number) => saver && !turnedTo.has(i);
  useEffect(() => {
    if (saver) return;
    for (const i of [current - 1, current + 1]) {
      if (i >= 0 && i < images.length) void Image.prefetch(images[i]);
    }
  }, [current, images, saver]);

  const onScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i !== current) {
      setCurrent(i);
      setTurnedTo((was) => new Set(was).add(i));
      announce(nameOf(i) ? `${nameOf(i)}, ${i + 1} of ${n}` : pageLabel(i));
    }
  };

  const onShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      if (!(await shareImage(images[current])))
        showToast({
          message: "Couldn't share the image.",
          tone: "warning",
          icon: "alert-circle",
        });
    } finally {
      setSharing(false);
    }
  };

  const onSave = async () => {
    if (saveState === "saving") return;
    setSaveState("saving");
    const result = await saveImageToLibrary(images[current]);
    if (result === "saved") {
      setSaveState("saved");
      showToast({
        message: "Saved to Photos",
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaveState("idle"), 1800);
    } else {
      setSaveState("idle");
      showToast({
        message:
          result === "denied"
            ? "Allow Photos access in Settings to save images."
            : "Couldn't save the image.",
        tone: "warning",
        icon: result === "denied" ? "images-outline" : "alert-circle",
        action:
          result === "denied"
            ? {
                label: "Settings",
                onPress: () => void Linking.openSettings().catch(() => {}),
              }
            : undefined,
      });
    }
  };

  return (
    <View
      style={styles.fill}
      accessibilityViewIsModal
      onAccessibilityEscape={close}
    >
      {/* Light on the black whatever the theme, and out of the way with the
          buttons where it can be. */}
      <StatusBar
        style="light"
        animated
        hidden={!shown && clockCanGo}
        hideTransitionAnimation="fade"
      />
      <Animated.View
        style={[styles.backdrop, backdropStyle]}
        pointerEvents="none"
      />

      {images.length > 1 ? (
        <ScrollView
          ref={pager as never}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed}
          showsHorizontalScrollIndicator={false}
          contentOffset={{ x: start * width, y: 0 }}
          onMomentumScrollEnd={onScrollEnd}
        >
          {images.map((uri, i) =>
            Math.abs(i - current) <= WINDOW &&
            (!ahead(i) || placeholderAt(i)) ? (
              <ZoomableImage
                key={`${uri}-${i}`}
                uri={ahead(i) ? placeholderAt(i)! : uri}
                active={i === current}
                placeholder={placeholderAt(i)}
                backdrop={backdrop}
                onRequestClose={close}
                onZoomChange={setZoomed}
                onTap={toggleChrome}
                accessibilityLabel={pageLabel(i)}
              />
            ) : (
              <View key={`${uri}-${i}`} style={{ width }} />
            ),
          )}
        </ScrollView>
      ) : (
        <ZoomableImage
          uri={images[0]}
          placeholder={placeholderAt(0)}
          backdrop={backdrop}
          onRequestClose={close}
          onZoomChange={setZoomed}
          onTap={toggleChrome}
          accessibilityLabel={pageLabel(0)}
        />
      )}

      <Animated.View
        style={[styles.topBar, { paddingTop: insets.top + 4 }, chromeStyle]}
        pointerEvents={shown ? "box-none" : "none"}
        testID="image-viewer-bar"
      >
        <IconButton
          icon="close"
          glyphSize={26}
          tone="onMedia"
          backdrop
          label="Close image viewer"
          onPress={close}
          testID="image-viewer-close"
        />

        {n > 1 ? (
          <View style={styles.counter}>
            <View
              style={[
                styles.counterPill,
                {
                  backgroundColor: t.colors.mediaScrim,
                  borderRadius: t.radius.pill,
                  paddingHorizontal: t.spacing.md,
                  paddingVertical: t.spacing.xs,
                },
              ]}
              accessible
              accessibilityLabel={`Image ${current + 1} of ${n}`}
            >
              <Text
                style={[t.type.label, { color: ink }]}
                maxFontSizeMultiplier={t.maxFontScale.label}
              >
                {current + 1} / {n}
              </Text>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1 }} />
        )}

        {saveState === "saving" ? (
          <View
            style={styles.iconBtn}
            accessible
            accessibilityRole="button"
            accessibilityLabel="Saving image"
            accessibilityState={{ busy: true, disabled: true }}
          >
            <ActivityIndicator color={ink} />
          </View>
        ) : (
          <IconButton
            icon={saveState === "saved" ? "checkmark" : "download-outline"}
            tone="onMedia"
            backdrop
            label={
              saveState === "saved" ? "Saved to Photos" : "Save image to Photos"
            }
            onPress={onSave}
            testID="image-viewer-save"
          />
        )}

        {sharing ? (
          <View
            style={styles.iconBtn}
            accessible
            accessibilityRole="button"
            accessibilityLabel="Sharing image"
            accessibilityState={{ busy: true, disabled: true }}
          >
            <ActivityIndicator color={ink} />
          </View>
        ) : (
          <IconButton
            icon="share-outline"
            tone="onMedia"
            backdrop
            label="Share image"
            onPress={onShare}
            testID="image-viewer-share"
          />
        )}
      </Animated.View>

      {/* Outside the pages, so its taps and scrolling aren't the zoom's. */}
      <Animated.View
        style={[
          styles.caption,
          { bottom: insets.bottom + t.spacing.md },
          chromeStyle,
        ]}
        pointerEvents={shown ? "box-none" : "none"}
      >
        <MediaCaption
          key={current}
          caption={captionAt(current)}
          captionIsLabel={captionAt(current) === pageLabel(current)}
          linkUrl={links?.[current]}
          alt={alts?.[current]?.trim()}
        />
      </Animated.View>
      {/* The transparentModal covers the app's toast layer. */}
      <ToastHost />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "transparent" },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: MEDIA_BLACK,
  },
  topBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.sm,
  },
  caption: { position: "absolute", left: spacing.md, right: spacing.md },
  iconBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  counter: { flex: 1, alignItems: "center" },
  counterPill: { alignItems: "center", justifyContent: "center" },
});

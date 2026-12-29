/**
 * Sheet — the shared bottom-sheet chrome (base of ActionSheet; QuickSwitch,
 * ModActionSheet and UserTagEditor should port onto it).
 *
 * Motion (Reanimated, UI thread): springs up with SPRING.gentle; drag down to
 * dismiss (a short drag snaps back with your release velocity, a long drag or
 * firm flick throws it closed); the scrim fades with the drag; slide-out is a
 * DURATION.dismiss timing. Closing is a single path: every dismisser calls
 * `onClose`, the caller flips `visible` false, the slide-out plays, THEN
 * `onDismissed` fires — run follow-up work there (presenting an Alert or
 * another modal mid-dismiss gets dropped on iOS).
 *
 * API:
 *   <Sheet
 *     visible: boolean
 *     onClose: () => void              // scrim tap, drag-dismiss, VoiceOver escape, Android back
 *     onDismissed?: () => void         // after the slide-out finished AND the Modal unmounted (a later commit)
 *     title?: string                   // small header line under the grip (2 lines max); a VoiceOver
 *                                      // heading, first in the tree and focused on open (A22/A23)
 *     header?: ReactNode               // custom header (replaces title), stays pinned above the scroll
 *     maxHeight?: number               // fraction of window height (default 0.8)
 *     scrollable?: boolean             // wrap children in a ScrollView when taller than maxHeight (default true)
 *     keyboardAware?: boolean          // ride the keyboard, frame-synced (sheets with a TextInput)
 *     scrollRef?: Ref<ScrollView>      // the body ScrollView (e.g. scroll a focused input into view)
 *     dismissLabel?: string            // a11y label of the scrim (default "Dismiss")
 *     accessibilityLabel?: string      // label for the sheet container
 *     testID?
 *   >{children}</Sheet>
 *
 * Drag-to-dismiss: always from the grip/header; from the body too unless the
 * content is actually scrolling (so scroll and drag don't fight). A body that
 * scrolls closes when it's pulled down past its top.
 * A11y: accessibilityViewIsModal + onAccessibilityEscape (two-finger Z) → onClose.
 *
 * iPad (any non-compact window, I6): a floating card instead of a full-width
 * bottom sheet — at most WIDE_SHEET_MAX_WIDTH (540) wide, centered, lifted
 * off the bottom edge, all four corners rounded; same slide-up motion.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type Text,
} from "react-native";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { JText } from "./JText";
import { useTheme } from "../theme";
import { DURATION, SPRING } from "../motion";
import { noteSheetClosed } from "../present";
import { useKeyboardOffset } from "../useKeyboardHeight";
import { useLayoutClass } from "../layout";
import { focusOn } from "../a11y";

/** The widest a sheet gets on iPad (a centered card, not a full-width sheet). */
export const WIDE_SHEET_MAX_WIDTH = 540;
/** A wide sheet's minimum gap above the window's bottom edge. */
const WIDE_SHEET_BOTTOM_GAP = 24;

// Past this drag (or with enough downward flick velocity) on release, dismiss.
const DISMISS_DY = 110;
const DISMISS_VY = 800;
// A body that scrolls resists being pulled past its top, so less of a pull
// means the same.
const DISMISS_OVERSCROLL = 60;

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  onDismissed?: () => void;
  title?: string;
  header?: React.ReactNode;
  maxHeight?: number;
  scrollable?: boolean;
  keyboardAware?: boolean;
  /** The body ScrollView (when `scrollable`), e.g. to reveal a focused input. */
  scrollRef?: React.Ref<ScrollView>;
  dismissLabel?: string;
  accessibilityLabel?: string;
  testID?: string;
  children?: React.ReactNode;
}

/**
 * Grows with the keyboard, frame-synced on the UI thread (keyboard-controller),
 * so a keyboardAware sheet rides up WITH the keyboard instead of jumping after
 * it. The sheet already pads the home-indicator inset, which the keyboard
 * covers — subtract it so the gap above the keyboard stays `spacing.sm`.
 */
function KeyboardSpacer({ bottomInset }: { bottomInset: number }) {
  const kb = useKeyboardOffset();
  const style = useAnimatedStyle(() => ({
    height: Math.max(0, kb.value - bottomInset),
  }));
  return <Animated.View style={style} testID="sheet-keyboard-spacer" />;
}

export function Sheet({
  visible,
  onClose,
  onDismissed,
  title,
  header,
  maxHeight = 0.8,
  scrollable = true,
  keyboardAware,
  scrollRef,
  dismissLabel = "Dismiss",
  accessibilityLabel,
  testID,
  children,
}: SheetProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height: winH, width: winW } = useWindowDimensions();
  // iPad: a centered floating card (I6).
  const wide = useLayoutClass() !== "compact";
  const wideW = Math.min(winW - 48, WIDE_SHEET_MAX_WIDTH);
  const wideBottom = Math.max(insets.bottom, WIDE_SHEET_BOTTOM_GAP);
  // The slide-out must clear the gap below a lifted card too.
  const liftRef = useRef(0);
  liftRef.current = wide ? wideBottom : 0;
  // Stay mounted through the close animation so the slide-out can play.
  const [mounted, setMounted] = useState(visible);
  // Until it's been laid out, a sheet waits a window's height down: however
  // tall it turns out to be, none of it shows.
  const translateY = useSharedValue(winH);
  const sheetH = useSharedValue(winH);
  // Opened, and not laid out yet.
  const opening = useRef(visible);
  const [viewportH, setViewportH] = useState(0);
  const [contentH, setContentH] = useState(0);
  const needsScroll = scrollable && contentH > viewportH + 1;

  // Latest callbacks, read when the animation completes.
  const dismissedRef = useRef(onDismissed);
  dismissedRef.current = onDismissed;

  // onDismissed runs in an effect AFTER the commit that unmounts the Modal,
  // not in the same one: a follow-up that presents another Modal (the add-
  // account chooser, an Alert) in the same commit as this one's native
  // dismissal can be silently refused by iOS.
  const dismissPending = useRef(false);
  const finishClose = () => {
    dismissPending.current = true;
    setMounted(false);
  };
  useEffect(() => {
    if (!mounted && dismissPending.current) {
      dismissPending.current = false;
      // iOS is still taking the modal down: a system screen waits for it.
      noteSheetClosed();
      dismissedRef.current?.();
    }
  }, [mounted]);

  // A23: iOS orders a container's elements by position, so the tree order
  // alone may still land VoiceOver on the grip above the title — move focus
  // to the title once the sheet has slid in.
  const titleRef = useRef<Text>(null);
  const hasTitle = !header && !!title;
  useEffect(() => {
    if (!visible || !hasTitle) return;
    return focusOn(titleRef, 350);
  }, [visible, hasTitle]);

  useEffect(() => {
    if (visible && !mounted) {
      // Not from the height it had the last time: the drawer and the feed
      // each show all their menus in one sheet, and a longer one would start
      // with its top already on screen.
      sheetH.value = winH;
      translateY.value = winH;
      opening.current = true;
      setMounted(true); // comes back here, to rise
    } else if (visible) {
      // From wherever it is: called back on its way out, that's partway down.
      translateY.value = withSpring(0, SPRING.gentle);
    } else if (mounted) {
      opening.current = false;
      translateY.value = withTiming(
        sheetH.value,
        { duration: DURATION.dismiss },
        (done) => {
          if (done) runOnJS(finishClose)();
        },
      );
    }
    // finishClose reads refs/setters only; winH is only where an opening
    // starts, and turning the phone isn't one.
  }, [visible, mounted, translateY, sheetH]);

  const makePan = () =>
    Gesture.Pan()
      .withTestId("sheet-drag")
      .activeOffsetY(8)
      .onUpdate((e) => {
        translateY.value = Math.max(0, e.translationY);
      })
      .onEnd((e, finished) => {
        // Cancelled (a call, a notification pulled down) isn't letting go.
        if (
          finished &&
          (e.translationY > DISMISS_DY || e.velocityY > DISMISS_VY)
        ) {
          runOnJS(onClose)(); // visible → false drives the slide-out
        } else {
          translateY.value = withSpring(0, {
            ...SPRING.snappy,
            velocity: e.velocityY,
          });
        }
      });
  const headerPan = makePan();
  const bodyPan = makePan().enabled(!needsScroll);

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => {
    const h = sheetH.value || 1;
    const progress = 1 - Math.min(1, Math.max(0, translateY.value / h));
    return { opacity: progress };
  });

  if (!mounted) return null;

  const body = scrollable ? (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      scrollEnabled={needsScroll}
      bounces={needsScroll}
      showsVerticalScrollIndicator={needsScroll}
      keyboardShouldPersistTaps="handled"
      onLayout={(e) => setViewportH(e.nativeEvent.layout.height)}
      onContentSizeChange={(_w, h) => setContentH(h)}
      onScrollEndDrag={(e) => {
        if (e.nativeEvent.contentOffset.y < -DISMISS_OVERSCROLL) onClose();
      }}
    >
      {children}
    </ScrollView>
  ) : (
    <View>{children}</View>
  );

  return (
    <Modal
      visible
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* A Modal mounts in its own native hierarchy, outside the app's root. */}
      <GestureHandlerRootView style={styles.fill}>
        <View style={styles.fill}>
          <Animated.View
            style={[
              styles.backdropFill,
              { backgroundColor: t.colors.scrim },
              backdropStyle,
            ]}
            pointerEvents="none"
          />
          {/* Scrim: tap to close. Not a VoiceOver element — the sheet is
              accessibilityViewIsModal, so VO reaches "dismiss" via the grip
              button or the escape (two-finger Z) gesture instead. */}
          <Pressable
            style={styles.fill}
            onPress={onClose}
            accessible={false}
            testID={testID ? `${testID}-scrim` : "sheet-scrim"}
          />
          <Animated.View
            testID={testID}
            accessibilityViewIsModal
            onAccessibilityEscape={onClose}
            accessibilityLabel={accessibilityLabel}
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              if (!h) return;
              const own = h + liftRef.current;
              sheetH.value = own;
              // The slide in began a window's height down. Start it at the
              // sheet's own edge, or a short menu spends the first half of
              // the spring getting to the screen.
              if (opening.current) {
                translateY.value = own;
                translateY.value = withSpring(0, SPRING.gentle);
              }
              opening.current = false;
            }}
            style={[
              styles.sheet,
              sheetStyle,
              wide
                ? {
                    left: (winW - wideW) / 2,
                    width: wideW,
                    bottom: wideBottom,
                    maxHeight: (winH - insets.top - wideBottom) * maxHeight,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderRadius: t.radius.sheet,
                    paddingBottom: t.spacing.sm,
                  }
                : {
                    left: 0,
                    right: 0,
                    bottom: 0,
                    maxHeight: winH * maxHeight,
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopLeftRadius: t.radius.sheet,
                    borderTopRightRadius: t.radius.sheet,
                    paddingBottom: insets.bottom + t.spacing.sm,
                  },
              {
                backgroundColor: t.colors.bgElevated,
                borderColor: t.colors.border,
                paddingHorizontal: t.spacing.sm,
              },
            ]}
          >
            <GestureDetector gesture={headerPan}>
              {/* A23: the title comes FIRST in the tree (VoiceOver opens on
                  it, not on "Dismiss"); column-reverse keeps the grip drawn
                  on top. */}
              <View
                style={styles.headerStack}
                testID={testID ? `${testID}-header` : "sheet-header"}
              >
                {header ??
                  (title ? (
                    <JText
                      ref={titleRef}
                      variant="label"
                      tone="tertiary"
                      numberOfLines={2}
                      // A22: a heading for the rotor.
                      accessibilityRole="header"
                      testID={testID ? `${testID}-title` : "sheet-title"}
                      style={{
                        paddingHorizontal: t.spacing.lg,
                        paddingBottom: t.spacing.sm,
                      }}
                    >
                      {title}
                    </JText>
                  ) : null)}
                <View
                  style={[styles.handle, { paddingVertical: t.spacing.sm }]}
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={dismissLabel}
                  onAccessibilityTap={onClose}
                  testID={testID ? `${testID}-grip` : "sheet-grip"}
                >
                  <View
                    style={[styles.grip, { backgroundColor: t.colors.border }]}
                  />
                </View>
              </View>
            </GestureDetector>
            <GestureDetector gesture={bodyPan}>
              <View style={styles.bodyWrap}>{body}</View>
            </GestureDetector>
            {keyboardAware ? (
              <KeyboardSpacer bottomInset={wide ? wideBottom : insets.bottom} />
            ) : null}
          </Animated.View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  backdropFill: { ...StyleSheet.absoluteFillObject },
  sheet: { position: "absolute" },
  headerStack: { flexDirection: "column-reverse" },
  handle: { alignItems: "center" },
  grip: { width: 38, height: 5, borderRadius: 3 },
  bodyWrap: { flexShrink: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
});

import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { readableOn, useTheme } from "../theme";
import { Vote } from "../../core/vote";
import { DEFAULT_THRESHOLDS, swipeSides } from "../swipeVote";
import {
  DEFAULT_SWIPE,
  type CommentSwipeActionId,
} from "../../app/settingsStore";
import { SPRING, rubberBand } from "../motion";
import { playHaptic } from "../haptics";
import { Icon } from "./Icon";

// Horizontal travel before the swipe claims the gesture. Because this runs on
// react-native-gesture-handler, once the swipe activates it OWNS the touch — the
// parent list can no longer steal it with a micro vertical scroll. Vertical-first
// drags never reach activeOffsetX, so scrolling stays smooth.
const ACTIVATE_X = 14;
const { t1, t2 } = DEFAULT_THRESHOLDS;
const MAX_TRAVEL = t2 + 36;
// Extra give past MAX_TRAVEL, heavily damped — the row gets "heavy" rather than
// sliding free, signalling you've armed the strongest action.
const RUBBER_GIVE = 80;
// The backing is fully there once the row has moved this far; at rest it's
// invisible, so it never shows around a card's rounded corners.
const BACKING_IN = 16;
// An icon that isn't armed yet waits at this size, then springs to full.
const UNARMED_SCALE = 0.75;

/** Any slot action: the feed's (vote/save) plus the comment-only ones. */
export type RowSwipeAction = CommentSwipeActionId;

/** Four graduated slots — the feed's SwipeConfig or a CommentSwipeConfig. */
export interface RowSwipeConfig {
  rightShort: RowSwipeAction;
  rightLong: RowSwipeAction;
  leftShort: RowSwipeAction;
  leftLong: RowSwipeAction;
}

/** The tier (−2..2) a horizontal offset arms. */
export function swipeTier(dx: number): number {
  if (dx >= t2) return 2;
  if (dx >= t1) return 1;
  if (dx <= -t2) return -2;
  if (dx <= -t1) return -1;
  return 0;
}

/** tier → the action that slot commits, honouring the downvote permission. */
export function tierAction(
  tier: number,
  config: RowSwipeConfig,
  allowDownvote: boolean,
): RowSwipeAction {
  let a: RowSwipeAction = "none";
  if (tier === 2) a = config.rightLong;
  else if (tier === 1) a = config.rightShort;
  else if (tier === -2) a = config.leftLong;
  else if (tier === -1) a = config.leftShort;
  if (a === "downvote" && !allowDownvote) a = "upvote";
  return a;
}

/**
 * Wraps a feed card or comment row with Apollo/Voyager-style swipe-to-act, built on the shared
 * motion vocabulary ({@link SPRING}, {@link rubberBand}) and escalating
 * {@link playHaptic} haptics. The four slots (right/left × short/long) come from
 * the user's SwipeConfig (posts) or CommentSwipeConfig (comments, which can
 * also reply / collapse). Committed actions go to `onAction`; the feed's
 * `onUpvote`/`onDownvote`/`onSave` callbacks still work for the vote/save ones.
 *
 * The feel comes from three things working together, all on the UI thread:
 *  - the finger tracks 1:1, then rubber-bands past the last threshold;
 *  - the haptic fires the instant a tier *arms* (not on release) and escalates
 *    — a selection tick for a short throw, a medium impact for a long one;
 *  - on release the snap-back spring inherits the finger's velocity, so motion
 *    continues your throw instead of restarting.
 * The action commits only on release past a real threshold; a short drag snaps
 * back and does nothing.
 *
 * What's uncovered says which: a neutral backing with the first action's icon
 * from the start of the drag, flooded with that action's colour (orange up,
 * blue down) the moment letting go would do it.
 */
export function SwipeableVoteRow({
  children,
  enabled,
  allowDownvote,
  saved,
  config = DEFAULT_SWIPE,
  haptics = true,
  edgeBackInset = 0,
  backing,
  onUpvote,
  onDownvote,
  onSave,
  onAction,
}: {
  children: React.ReactNode;
  enabled: boolean;
  allowDownvote: boolean;
  userVote: Vote;
  saved: boolean;
  config?: RowSwipeConfig;
  /** @deprecated haptics are gated globally (Settings → Haptics). */
  haptics?: boolean;
  /**
   * Px of the left screen edge to leave for the OS back-swipe (so swiping back
   * out of a pushed screen isn't captured as a vote). 0 = capture full width
   * (the feed, which has no back gesture).
   */
  edgeBackInset?: number;
  /** The row's own margins and corners, so the backing matches a card. */
  backing?: { horizontal: number; vertical: number; radius: number };
  onUpvote?: () => void;
  onDownvote?: () => void;
  onSave?: () => void;
  /** Every committed action (after the specific callbacks above). */
  onAction?: (action: RowSwipeAction) => void;
}) {
  const t = useTheme();
  // Motion lives on the UI thread; armedTier (a sentinel −2..2) is shared so the
  // pan worklet can debounce tier crossings without a JS round-trip per frame.
  const translateX = useSharedValue(0);
  const armedTier = useSharedValue(0);
  const iconScale = useSharedValue(UNARMED_SCALE);
  const [armed, setArmed] = useState<RowSwipeAction>("none");
  // The side being uncovered: 1 = left (dragging right), -1 = right.
  const [dir, setDir] = useState(0);

  // tier sentinel → the action that tier would commit, honouring the user's slot
  // mapping and the instance's downvote permission.
  const tierToAction = (tier: number): RowSwipeAction =>
    tierAction(tier, config, allowDownvote);

  // Runs on the JS thread when a new tier arms (or disarms): colour the backing
  // and fire the escalating haptic at the moment of the crossing. A slot set
  // to nothing arms nothing: no colour, no tick.
  const onTierChange = (tier: number, side: number) => {
    const action = tierToAction(tier);
    setDir(side);
    setArmed(action);
    iconScale.value = withSpring(
      action === "none" ? UNARMED_SCALE : 1,
      SPRING.snappy,
    );
    if (action !== "none")
      playHaptic(Math.abs(tier) === 2 ? "medium" : "selection", haptics);
  };
  const resetReveal = () => {
    setArmed("none");
    setDir(0);
    iconScale.value = UNARMED_SCALE;
  };
  const commit = (dx: number) => {
    const action = tierToAction(swipeTier(dx));
    if (action === "none") return;
    if (action === "upvote") onUpvote?.();
    else if (action === "downvote") onDownvote?.();
    else if (action === "save") onSave?.();
    onAction?.(action);
  };

  // Which side was last reported, so turning back mid-drag swaps the icon.
  const shownSide = useSharedValue(0);
  // A side with nothing on it isn't the row's to drag.
  const { left, right } = swipeSides(config);
  let pan = Gesture.Pan()
    .withTestId("swipe-row")
    .onUpdate((e) => {
      const x = Math.max(
        left ? -Infinity : 0,
        Math.min(right ? Infinity : 0, e.translationX),
      );
      // 1:1 to the last threshold, then rubber-band the excess.
      if (Math.abs(x) <= MAX_TRAVEL) translateX.value = x;
      else {
        const sign = x < 0 ? -1 : 1;
        translateX.value =
          sign * MAX_TRAVEL + rubberBand(x - sign * MAX_TRAVEL, RUBBER_GIVE);
      }
      // Debounced tier crossing — only hop to JS when the armed tier changes,
      // so haptics fire once per crossing, never per frame.
      let tier = 0;
      if (x >= t2) tier = 2;
      else if (x >= t1) tier = 1;
      else if (x <= -t2) tier = -2;
      else if (x <= -t1) tier = -1;
      const side = x > 0 ? 1 : x < 0 ? -1 : 0;
      if (tier !== armedTier.value || side !== shownSide.value) {
        armedTier.value = tier;
        shownSide.value = side;
        runOnJS(onTierChange)(tier, side);
      }
    })
    .onEnd((e, finished) => {
      // Cancelled (a call, a notification pulled down) isn't letting go.
      if (finished) runOnJS(commit)(e.translationX);
      // Reset the tier here (not via a reaction) so the snap-back spring crossing
      // thresholds on its way home doesn't re-fire haptics.
      armedTier.value = 0;
      shownSide.value = 0;
      // The colour stays until the row is home: it's what just happened.
      translateX.value = withSpring(
        0,
        { ...SPRING.snappy, velocity: e.velocityX },
        (home) => {
          if (home) runOnJS(resetReveal)();
        },
      );
    });
  // Going the other way first fails it, so whatever else wants that drag
  // (iOS's swipe back) gets it.
  pan = right ? pan.activeOffsetX(ACTIVATE_X) : pan.failOffsetX(ACTIVATE_X);
  pan = left ? pan.activeOffsetX(-ACTIVATE_X) : pan.failOffsetX(-ACTIVATE_X);
  // Leave the OS back-swipe zone untouched on pushed screens.
  if (edgeBackInset > 0) pan = pan.hitSlop({ left: -edgeBackInset });

  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const backingStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.abs(translateX.value) / BACKING_IN),
  }));
  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
  }));

  if (!enabled || !(left || right)) return <>{children}</>;

  const iconFor = (a: RowSwipeAction): keyof typeof Ionicons.glyphMap => {
    if (a === "downvote") return "arrow-down";
    if (a === "save") return saved ? "bookmark" : "bookmark-outline";
    if (a === "reply") return "arrow-undo";
    if (a === "collapse") return "chevron-collapse-outline";
    if (a === "collapseThread") return "contract-outline";
    return "arrow-up";
  };
  // Same tokens as VoteControl so the swipe and the buttons agree: upvote warm
  // (orange), downvote cool (blue), the rest the app accent.
  const fillFor = (a: RowSwipeAction): string =>
    a === "none"
      ? t.colors.cardPressed
      : a === "downvote"
        ? t.colors.downvote
        : a === "upvote"
          ? t.colors.upvote
          : t.colors.accentActive;
  // Before anything arms, the icon is the first thing this side can do.
  const next =
    armed !== "none" || dir === 0
      ? armed
      : tierToAction(dir) !== "none"
        ? tierToAction(dir)
        : tierToAction(2 * dir);
  const fill = fillFor(armed);

  return (
    <View>
      {/* What the row uncovers. */}
      <Animated.View
        style={[
          styles.backing,
          {
            backgroundColor: fill,
            left: backing?.horizontal ?? 0,
            right: backing?.horizontal ?? 0,
            top: backing?.vertical ?? 0,
            bottom: backing?.vertical ?? 0,
            borderRadius: backing?.radius ?? 0,
            justifyContent: dir < 0 ? "flex-end" : "flex-start",
          },
          backingStyle,
        ]}
        pointerEvents="none"
        testID="swipe-backing"
      >
        {next !== "none" ? (
          <Animated.View style={iconStyle} testID={`swipe-icon-${next}`}>
            <Icon
              name={iconFor(next)}
              size={t.iconSize.lg}
              color={
                armed === "none" ? t.colors.textTertiary : readableOn(fill)
              }
            />
          </Animated.View>
        ) : null}
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={cardStyle}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  backing: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 24,
  },
});

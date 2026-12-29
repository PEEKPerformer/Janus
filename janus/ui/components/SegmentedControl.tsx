/**
 * SegmentedControl — 2–4 mutually exclusive short options in one pill
 * (Theme: System/Light/Dark; scope: All sources/Reddit/Lemmy). 36pt visual,
 * hitSlop to 44. Each segment is a button with accessibilityState.selected.
 *
 * API:
 *   <SegmentedControl<T extends string>
 *     options: { id: T; label: string; icon?: IoniconName; accessibilityLabel?: string }[]
 *     value: T
 *     onChange: (id: T) => void
 *     label?: string        // a11y prefix ("Theme" → "Theme: Dark")
 *     haptic?: Haptic|false // default "selection"
 *     disabled?, testID?, style?
 *   />
 *
 * Example:
 *   <SegmentedControl label="Sources" value={scope} onChange={setScope}
 *     options={[{id:"all",label:"All sources"},{id:"reddit",label:"Reddit"},{id:"lemmy",label:"Lemmy"}]} />
 */
import React, { useEffect, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { useTheme } from "../theme";
import { SPRING } from "../motion";
import { playHaptic, type Haptic } from "../haptics";

const AnimatedText = Animated.createAnimatedComponent(JText);
const AnimatedIcon = Animated.createAnimatedComponent(Ionicons);

export interface SegmentOption<T extends string> {
  id: T;
  label: string;
  icon?: IoniconName;
  accessibilityLabel?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (id: T) => void;
  label?: string;
  haptic?: Haptic | false;
  disabled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  haptic = "selection",
  disabled,
  testID,
  style,
}: SegmentedControlProps<T>) {
  const t = useTheme();
  const c = t.colors;
  const index = options.findIndex((o) => o.id === value);
  const [width, setWidth] = useState(0);
  const inset = t.spacing.xxs;
  const segment =
    (width - 2 * (inset + StyleSheet.hairlineWidth)) / options.length;
  // The fill slides to the segment you pick. Until the control has a size,
  // and with nothing picked, there's no fill to slide.
  const slides = width > 0 && index >= 0;
  const at = useSharedValue(index);
  const was = useRef(index);
  useEffect(() => {
    if (was.current === index) return;
    // From nothing picked, it's just there.
    at.value = was.current < 0 ? index : withSpring(index, SPRING.snappy);
    was.current = index;
  }, [index, at]);
  return (
    <View
      testID={testID}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[
        styles.track,
        {
          backgroundColor: c.bgElevated,
          borderColor: c.border,
          borderRadius: t.radius.md,
          padding: inset,
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
    >
      {slides ? <Thumb at={at} segment={segment} inset={inset} /> : null}
      {options.map((o, i) => {
        const active = o.id === value;
        const name = o.accessibilityLabel ?? o.label;
        return (
          <Pressable
            key={o.id}
            disabled={disabled}
            onPress={() => {
              if (active) return;
              if (haptic) playHaptic(haptic);
              onChange(o.id);
            }}
            // 36pt segment + 4pt slop each way = a 44pt target.
            hitSlop={{ top: 4, bottom: 4 }}
            accessibilityRole="button"
            accessibilityLabel={label ? `${label}: ${name}` : name}
            accessibilityState={{ selected: active, disabled: !!disabled }}
            style={[
              styles.segment,
              {
                borderRadius: t.radius.md - 2,
                backgroundColor:
                  active && !slides ? c.accentActive : "transparent",
                paddingHorizontal: t.spacing.sm,
              },
            ]}
          >
            <SegmentLabel
              label={o.label}
              icon={o.icon}
              active={active}
              at={at}
              index={i}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The fill. A component of its own, so that it first asks for its style once
 * the control has a width: Reanimated draws a view's first frame with the
 * first style function its hook was given, and one from before the layout
 * put the fill over the leftmost segment, whatever was picked.
 */
function Thumb({
  at,
  segment,
  inset,
}: {
  at: SharedValue<number>;
  segment: number;
  inset: number;
}) {
  const t = useTheme();
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: at.value * segment }],
  }));
  return (
    <Animated.View
      testID="segment-thumb"
      pointerEvents="none"
      style={[
        styles.thumb,
        {
          top: inset,
          bottom: inset,
          left: inset,
          width: segment,
          borderRadius: t.radius.md - 2,
          backgroundColor: t.colors.accentActive,
        },
        slide,
      ]}
    />
  );
}

/** Its ink turns with the fill's arrival, so it's never white on white. */
function SegmentLabel({
  label,
  icon,
  active,
  at,
  index,
}: {
  label: string;
  icon?: IoniconName;
  active: boolean;
  at: SharedValue<number>;
  index: number;
}) {
  const t = useTheme();
  const on = t.colors.onAccent;
  const off = t.colors.textSecondary;
  const ink = useAnimatedStyle(() => ({
    color: interpolateColor(
      Math.min(1, Math.abs(at.value - index)),
      [0, 1],
      [on, off],
    ),
  }));
  const color = active ? on : off;
  return (
    <>
      {icon ? (
        <AnimatedIcon
          name={icon}
          size={t.iconSize.xs}
          style={[{ color, marginRight: t.spacing.xs }, ink]}
        />
      ) : null}
      <AnimatedText
        variant="label"
        numberOfLines={1}
        // Large text: shrink to fit the segment rather than "All sour…".
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        style={[{ color, flexShrink: 1 }, ink]}
      >
        {label}
      </AnimatedText>
    </>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", borderWidth: StyleSheet.hairlineWidth },
  thumb: { position: "absolute" },
  segment: {
    flex: 1,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
});

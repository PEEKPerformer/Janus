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
import React from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { useTheme } from "../theme";
import { playHaptic, type Haptic } from "../haptics";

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
  return (
    <View
      testID={testID}
      style={[
        styles.track,
        {
          backgroundColor: c.bgElevated,
          borderColor: c.border,
          borderRadius: t.radius.md,
          padding: t.spacing.xxs,
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
    >
      {options.map((o) => {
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
                backgroundColor: active ? c.accentActive : "transparent",
                paddingHorizontal: t.spacing.sm,
              },
            ]}
          >
            {o.icon ? (
              <Ionicons
                name={o.icon}
                size={t.iconSize.xs}
                color={active ? c.onAccent : c.textSecondary}
                style={{ marginRight: t.spacing.xs }}
              />
            ) : null}
            <JText
              variant="label"
              numberOfLines={1}
              // Large text: shrink to fit the segment rather than "All sour…".
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={{
                color: active ? c.onAccent : c.textSecondary,
                flexShrink: 1,
              }}
            >
              {o.label}
            </JText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", borderWidth: StyleSheet.hairlineWidth },
  segment: {
    flex: 1,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
});

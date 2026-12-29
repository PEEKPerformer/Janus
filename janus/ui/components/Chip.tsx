/**
 * Chip — compact pill for filters / choices / tags. 32pt visual height, touch
 * target padded to 44pt with hitSlop. Selected chips fill with the tone's
 * active colour and use contrast-safe ink (readableOn).
 *
 * API:
 *   <Chip
 *     label: string
 *     onPress?: () => void
 *     selected?: boolean
 *     icon?: IoniconName            // leading glyph
 *     trailingIcon?: IoniconName    // e.g. "chevron-down" for a menu chip, "close" for removable
 *     count?: number                // trailing count ("lemmy.world 12")
 *     loading?: boolean
 *     disabled?: boolean
 *     tone?="neutral"|"accent"|"reddit"|"lemmy"|"hn"   // selected fill (neutral/accent → accentActive)
 *     role?="button"|"radio"|"checkbox"|"tab"     // a11y role (default "button"; "radio" inside a radiogroup)
 *     haptic?: Haptic|false        // default "selection"
 *     accessibilityLabel?, hint?, testID?, style?
 *   />
 *
 * Example: <Chip label="Top" selected={sort==="top"} onPress={() => setSort("top")} />
 */
import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PressableScale } from "./PressableScale";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { readableOn, useTheme } from "../theme";
import { sourceFill } from "../sourceLook";
import type { SourceKind } from "../../core/ids";
import { playHaptic, type Haptic } from "../haptics";

export type ChipTone = "neutral" | "accent" | SourceKind;

export interface ChipProps {
  label: string;
  onPress?: () => void;
  selected?: boolean;
  icon?: IoniconName;
  trailingIcon?: IoniconName;
  count?: number;
  loading?: boolean;
  disabled?: boolean;
  tone?: ChipTone;
  role?: "button" | "radio" | "checkbox" | "tab";
  haptic?: Haptic | false;
  accessibilityLabel?: string;
  hint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function Chip({
  label,
  onPress,
  selected = false,
  icon,
  trailingIcon,
  count,
  loading,
  disabled,
  tone = "neutral",
  role = "button",
  haptic = "selection",
  accessibilityLabel,
  hint,
  testID,
  style,
}: ChipProps) {
  const t = useTheme();
  const c = t.colors;
  const fill =
    tone === "neutral" || tone === "accent"
      ? c.accentActive
      : sourceFill(c, tone);
  const bg = selected ? fill : c.bgElevated;
  const ink = selected
    ? tone === "neutral" || tone === "accent"
      ? c.onAccent
      : readableOn(fill)
    : c.textSecondary;
  const checkable = role === "radio" || role === "checkbox";
  return (
    <PressableScale
      onPress={
        onPress
          ? () => {
              if (haptic) playHaptic(haptic);
              onPress();
            }
          : undefined
      }
      disabled={disabled || loading}
      testID={testID}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
      accessibilityRole={role}
      accessibilityLabel={
        accessibilityLabel ?? (count != null ? `${label}, ${count}` : label)
      }
      accessibilityHint={hint}
      accessibilityState={
        checkable
          ? { checked: selected, disabled: !!disabled, busy: !!loading }
          : { selected, disabled: !!disabled, busy: !!loading }
      }
      style={[
        styles.chip,
        {
          backgroundColor: bg,
          borderColor: selected ? fill : c.border,
          borderRadius: t.radius.pill,
          paddingHorizontal: t.spacing.md,
          opacity: disabled ? 0.45 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={ink}
          style={{ marginRight: t.spacing.xs }}
        />
      ) : icon ? (
        <Ionicons
          name={icon}
          size={t.iconSize.xs}
          color={ink}
          style={{ marginRight: t.spacing.xs }}
        />
      ) : null}
      <JText variant="label" numberOfLines={1} style={{ color: ink }}>
        {label}
      </JText>
      {count != null ? (
        <JText
          variant="meta"
          maxScale={t.maxFontScale.label}
          numberOfLines={1}
          style={{
            color: selected ? ink : c.textTertiary,
            marginLeft: t.spacing.xs,
          }}
        >
          {count}
        </JText>
      ) : null}
      {trailingIcon ? (
        <Ionicons
          name={trailingIcon}
          size={t.iconSize.xs}
          color={ink}
          style={{ marginLeft: t.spacing.xs }}
        />
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 32,
    borderWidth: StyleSheet.hairlineWidth,
  },
});

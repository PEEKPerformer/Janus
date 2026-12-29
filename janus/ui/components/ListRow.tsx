/**
 * ListRow — the one row for Settings, the drawer, pickers and ActionSheet.
 * Whole row is the press target (min 44pt), with a pressed background.
 *
 * API:
 *   <ListRow
 *     title: string
 *     subtitle?: string             // second line (also the default accessibilityHint)
 *     icon?: IoniconName            // leading glyph (iconTint overrides colour)
 *     iconTint?: string
 *     leading?: ReactNode           // custom leading node (avatar, community icon) — replaces icon
 *     value?: string                // trailing secondary text ("Hot", "3 accounts")
 *     valueLabel?: string           // spoken form of `value` (e.g. "12.6 thousand monthly users" for "12.6k")
 *     accessory?: "chevron" | "check" | "toggle" | ReactNode
 *        "chevron" → disclosure arrow; "check" → checkmark shown while `selected`;
 *        "toggle"  → Switch; the WHOLE ROW becomes role="switch" with checked
 *                    state and toggles on tap; the inner Switch is hidden from a11y.
 *     toggleValue?: boolean          // with accessory="toggle"
 *     onToggle?: (next: boolean) => void
 *     selected?: boolean             // accessibilityState.selected (+ check accessory)
 *     expanded?: boolean             // accessibilityState.expanded (a row that opens a picker/menu)
 *     destructive?: boolean          // danger-coloured title/icon
 *     disabled?: boolean
 *     onPress?, onLongPress?
 *     position?: "first" | "middle" | "last" | "only"
 *        Inside an inset-grouped card: rounds the outer corners and draws an
 *        inset hairline separator below every row except last/only. ListGroup
 *        injects this automatically. Omit for a free-standing row (no
 *        separator, no rounding).
 *     surface?: "card" | "none"      // row background (default "card"; "none" inside sheets)
 *     haptic?: Haptic | false        // default false ("selection" for toggles)
 *     role?: "button" | "link" | "radio" | "checkbox" | "menuitem"   // a11y role (default "button"); radio/checkbox report `checked` from `selected`
 *     titleLines?: number            // default 1
 *     subtitleLines?: number         // default 2; 0 = all of it (an explanation, not a preview)
 *     accessibilityLabel?, hint?, testID?, style?
 *   />
 *
 * Example:
 *   <ListRow icon="moon-outline" title="True black" accessory="toggle"
 *            toggleValue={s.oledBlack} onToggle={(v) => set({ oledBlack: v })} />
 */
import React from "react";
import {
  Pressable,
  StyleSheet,
  Switch,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { useTheme, withAlpha } from "../theme";
import { held, playHaptic, type Haptic } from "../haptics";
import { useSettingsHighlight } from "./settingsHighlight";

export type RowPosition = "first" | "middle" | "last" | "only";

export interface ListRowProps {
  title: string;
  subtitle?: string;
  /** Lines the subtitle may take (default 2); 0 shows all of it. */
  subtitleLines?: number;
  icon?: IoniconName;
  iconTint?: string;
  leading?: React.ReactNode;
  value?: string;
  /** Spoken form of `value` (VoiceOver reads "12.6k" as "12.6 k"). */
  valueLabel?: string;
  accessory?: "chevron" | "check" | "toggle" | React.ReactNode;
  toggleValue?: boolean;
  onToggle?: (next: boolean) => void;
  selected?: boolean;
  /** accessibilityState.expanded — for a row that opens a menu/picker. */
  expanded?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  position?: RowPosition;
  surface?: "card" | "none";
  haptic?: Haptic | false;
  role?: "button" | "link" | "radio" | "checkbox" | "menuitem";
  titleLines?: number;
  accessibilityLabel?: string;
  hint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

const LEADING_W = 28;
/** Unscaled body font size, to read the in-app text scale off the theme. */
const BODY_SIZE = 15;

export function ListRow({
  title,
  subtitle,
  subtitleLines = 2,
  icon,
  iconTint,
  leading,
  value,
  valueLabel,
  accessory,
  toggleValue,
  onToggle,
  selected,
  expanded,
  destructive,
  disabled,
  onPress,
  onLongPress,
  position,
  surface = "card",
  haptic,
  role = "button",
  titleLines = 1,
  accessibilityLabel,
  hint,
  testID,
  style,
}: ListRowProps) {
  const t = useTheme();
  const c = t.colors;
  // Settings search lands here: scroll into view + a brief tint.
  const hl = useSettingsHighlight(title);
  // At large text (in-app size × iOS Dynamic Type ≥ 130%) a trailing value
  // squeezes the title to "Sensitive Co…"; stack it under the title instead,
  // like iOS Settings does at accessibility sizes.
  const { fontScale } = useWindowDimensions();
  const stackValue =
    !!value && (t.type.body.fontSize / BODY_SIZE) * (fontScale || 1) >= 1.3;
  const isToggle = accessory === "toggle";
  const isCheckable = role === "radio" || role === "checkbox";
  const titleColor = disabled
    ? c.textTertiary
    : destructive
      ? c.danger
      : c.text;
  const hasLeading = !!leading || !!icon;
  const r = t.radius.md;
  const corners: ViewStyle | null =
    position === "first"
      ? { borderTopLeftRadius: r, borderTopRightRadius: r }
      : position === "last"
        ? { borderBottomLeftRadius: r, borderBottomRightRadius: r }
        : position === "only"
          ? { borderRadius: r }
          : null;
  const separator = position === "first" || position === "middle";
  const separatorInset =
    t.spacing.lg + (hasLeading ? LEADING_W + t.spacing.md : 0);

  // Toggles tick by default; plain rows are silent unless asked.
  const toggleHaptic: Haptic | false =
    haptic === undefined ? "selection" : haptic;
  const handlePress = isToggle
    ? () => {
        if (disabled) return;
        if (toggleHaptic) playHaptic(toggleHaptic);
        onToggle?.(!toggleValue);
      }
    : onPress
      ? () => {
          if (haptic) playHaptic(haptic);
          onPress();
        }
      : undefined;
  const interactive = !!handlePress || !!onLongPress;

  let trailing: React.ReactNode = null;
  if (isToggle) {
    trailing = (
      <Switch
        value={!!toggleValue}
        onValueChange={(v) => {
          if (toggleHaptic) playHaptic(toggleHaptic);
          onToggle?.(v);
        }}
        disabled={disabled}
        trackColor={{ true: c.accentActive, false: c.border }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        testID={testID ? `${testID}-switch` : undefined}
      />
    );
  } else if (accessory === "chevron") {
    trailing = (
      <Ionicons
        name="chevron-forward"
        size={t.iconSize.sm}
        color={c.textTertiary}
      />
    );
  } else if (accessory === "check") {
    trailing = selected ? (
      <Ionicons name="checkmark" size={t.iconSize.md} color={c.accentText} />
    ) : (
      <View style={{ width: t.iconSize.md }} />
    );
  } else if (accessory != null) {
    trailing = accessory;
  }

  const a11yState = {
    ...(isToggle
      ? { checked: !!toggleValue, disabled: !!disabled }
      : isCheckable
        ? { checked: !!selected, disabled: !!disabled }
        : { selected: !!selected, disabled: !!disabled }),
    ...(expanded !== undefined ? { expanded } : null),
  };

  const content = (
    <>
      {leading ? (
        <View style={[styles.leading, { marginRight: t.spacing.md }]}>
          {leading}
        </View>
      ) : icon ? (
        <View style={[styles.leading, { marginRight: t.spacing.md }]}>
          <Ionicons
            name={icon}
            size={t.iconSize.md}
            color={
              disabled
                ? c.textTertiary
                : destructive
                  ? c.danger
                  : (iconTint ?? c.textSecondary)
            }
          />
        </View>
      ) : null}
      <View style={styles.text}>
        <JText
          variant="body"
          numberOfLines={titleLines}
          style={{ color: titleColor }}
        >
          {title}
        </JText>
        {subtitle ? (
          <JText
            variant="small"
            tone="tertiary"
            numberOfLines={subtitleLines}
            style={{ marginTop: t.spacing.xxs }}
          >
            {subtitle}
          </JText>
        ) : null}
        {stackValue ? (
          <JText
            variant="body"
            tone="secondary"
            numberOfLines={2}
            style={{ marginTop: t.spacing.xxs }}
          >
            {value}
          </JText>
        ) : null}
      </View>
      {value && !stackValue ? (
        <JText
          variant="body"
          tone="secondary"
          numberOfLines={1}
          style={[styles.value, { marginLeft: t.spacing.sm }]}
        >
          {value}
        </JText>
      ) : null}
      {trailing ? (
        <View style={{ marginLeft: isToggle ? t.spacing.md : t.spacing.sm }}>
          {trailing}
        </View>
      ) : null}
      {separator ? (
        <View
          pointerEvents="none"
          style={[
            styles.separator,
            { left: separatorInset, backgroundColor: c.border },
          ]}
        />
      ) : null}
    </>
  );

  const base: StyleProp<ViewStyle> = [
    styles.row,
    {
      minHeight: t.hit,
      paddingHorizontal: t.spacing.lg,
      paddingVertical: t.spacing.sm + 2,
    },
    corners,
  ];
  const bgFor = (pressed: boolean) =>
    pressed && interactive && !disabled
      ? c.cardPressed
      : hl.highlighted
        ? withAlpha(c.accent, 0.18)
        : surface === "card"
          ? c.card
          : "transparent";

  if (!interactive) {
    return (
      <View
        ref={hl.ref}
        onLayout={hl.onLayout}
        testID={testID}
        accessible
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityHint={hint ?? subtitle}
        accessibilityValue={value ? { text: valueLabel ?? value } : undefined}
        accessibilityState={a11yState}
        style={[base, { backgroundColor: bgFor(false) }, style]}
      >
        {content}
      </View>
    );
  }

  return (
    <Pressable
      ref={hl.ref}
      onLayout={hl.onLayout}
      testID={testID}
      onPress={handlePress}
      onLongPress={held(onLongPress)}
      delayLongPress={300}
      disabled={disabled}
      accessibilityRole={isToggle ? "switch" : role}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={hint ?? subtitle}
      accessibilityValue={value ? { text: valueLabel ?? value } : undefined}
      accessibilityState={a11yState}
      style={({ pressed }) => [
        base,
        { backgroundColor: bgFor(pressed) },
        style,
      ]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  leading: { width: LEADING_W, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, minWidth: 0 },
  value: { flexShrink: 1, maxWidth: "45%", textAlign: "right" },
  separator: {
    position: "absolute",
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});

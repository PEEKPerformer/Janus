/**
 * Settings rows — thin, presentational wrappers over {@link ListRow} /
 * {@link SegmentedControl} / {@link ActionSheet} so every Settings page speaks
 * one vocabulary (value + onChange in, nothing persisted here). All accept the
 * `position` that {@link SettingsGroup} injects, so they draw inside an
 * inset-grouped card with correct corners and inset separators.
 *
 *   ToggleRow     label/hint + Switch; the whole row toggles (role="switch").
 *   SegmentedRow  label/hint above a full-width segmented control (≤3 short options).
 *   PickerRow     label · current value · chevron-expand; opens an ActionSheet
 *                 with the selected option checkmarked (sorts, windows, slots).
 *   ChoiceRow     legacy API: SegmentedRow for ≤3 options, PickerRow otherwise.
 *   StepperRow    −/value/+ (or discrete `steps`), role="adjustable" with
 *                 increment/decrement actions for VoiceOver.
 *   NavRow        pushes a page: icon · title · value · chevron.
 *   ActionRow     performs something (no chevron); `destructive`, `loading`.
 *   SettingRowShell  the card cell itself, for custom content (swatches, preview).
 */
import React, { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { radius, useTheme, withAlpha } from "../theme";
import { useSettingsHighlight } from "./settingsHighlight";
import { JText } from "./JText";
import { ListRow, type RowPosition } from "./ListRow";
import { SegmentedControl } from "./SegmentedControl";
import { ActionSheet, type ActionItem } from "./ActionSheet";
import type { IoniconName } from "./IconButton";
import { playHaptic } from "../haptics";
import { a11yActionProps } from "../a11y";

interface PositionProps {
  /** Injected by SettingsGroup; omit for a free-standing row. */
  position?: RowPosition;
}

/**
 * One card cell: card background, rounded outer corners for first/last/only,
 * and an inset hairline below every row but the last — the same geometry
 * ListRow draws, for rows whose content isn't a ListRow.
 */
export function SettingRowShell({
  position,
  children,
  style,
  testID,
  separatorInset,
  highlightKey,
}: PositionProps & {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** Left inset of the separator (default 16). */
  separatorInset?: number;
  /** The row's label, so a Settings search hit can scroll to + tint it. */
  highlightKey?: string;
}) {
  const t = useTheme();
  const hl = useSettingsHighlight(highlightKey);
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
  return (
    <View
      ref={hl.ref}
      onLayout={hl.onLayout}
      testID={testID}
      style={[
        {
          backgroundColor: hl.highlighted
            ? withAlpha(t.colors.accent, 0.18)
            : t.colors.card,
          paddingHorizontal: t.spacing.lg,
          paddingVertical: t.spacing.md,
          minHeight: t.hit,
        },
        corners,
        style,
      ]}
    >
      {children}
      {separator ? (
        <View
          pointerEvents="none"
          style={[
            styles.separator,
            {
              left: separatorInset ?? t.spacing.lg,
              backgroundColor: t.colors.border,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

export function ToggleRow({
  label,
  hint,
  value,
  onChange,
  disabled,
  icon,
  iconTint,
  testID,
  position,
}: PositionProps & {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  icon?: IoniconName;
  iconTint?: string;
  testID?: string;
}) {
  return (
    <ListRow
      title={label}
      subtitle={hint}
      subtitleLines={0}
      icon={icon}
      iconTint={iconTint}
      accessory="toggle"
      toggleValue={value}
      onToggle={onChange}
      disabled={disabled}
      position={position}
      titleLines={2}
      testID={testID}
    />
  );
}

export interface ChoiceOption<T extends string> {
  id: T;
  label: string;
  /** Second line in the picker sheet ("Hot on Lemmy"). */
  subtitle?: string;
  icon?: IoniconName;
  disabled?: boolean;
}

export function SegmentedRow<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  disabled,
  testID,
  position,
}: PositionProps & {
  label: string;
  hint?: string;
  value: T;
  options: readonly ChoiceOption<T>[];
  onChange: (v: T) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <SettingRowShell position={position} testID={testID} highlightKey={label}>
      {/* Not a VoiceOver stop: every segment already reads "Label: Option". */}
      <JText
        variant="body"
        accessible={false}
        style={{ color: disabled ? t.colors.textTertiary : t.colors.text }}
      >
        {label}
      </JText>
      {hint ? (
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginTop: t.spacing.xxs }}
        >
          {hint}
        </JText>
      ) : null}
      <SegmentedControl
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        disabled={disabled}
        style={{ marginTop: t.spacing.sm }}
      />
    </SettingRowShell>
  );
}

export function PickerRow<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  sheetTitle,
  icon,
  iconTint,
  disabled,
  testID,
  position,
}: PositionProps & {
  label: string;
  hint?: string;
  value: T;
  options: readonly ChoiceOption<T>[];
  onChange: (v: T) => void;
  /** Sheet heading (defaults to the label). */
  sheetTitle?: string;
  icon?: IoniconName;
  iconTint?: string;
  disabled?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.id === value);
  const items: ActionItem[] = options.map((o) => ({
    label: o.label,
    // ListRow skips a falsy icon; ActionItem's type insists on one.
    icon: (o.icon ?? "") as IoniconName,
    subtitle: o.subtitle,
    disabled: o.disabled,
    selected: o.id === value,
    role: "radio" as const,
    onPress: () => {
      if (o.id !== value) onChange(o.id);
    },
  }));
  return (
    <>
      <ListRow
        title={label}
        subtitle={hint}
        subtitleLines={0}
        icon={icon}
        iconTint={iconTint}
        value={current?.label ?? String(value)}
        accessory={
          <Ionicons
            name="chevron-expand"
            size={t.iconSize.sm}
            color={t.colors.textTertiary}
          />
        }
        disabled={disabled}
        expanded={open}
        onPress={() => setOpen(true)}
        hint={hint ? `${hint} Opens a menu.` : "Opens a menu."}
        position={position}
        titleLines={2}
        testID={testID}
      />
      <ActionSheet
        visible={open}
        title={sheetTitle ?? label}
        items={items}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/**
 * Back-compat picker: a segmented control for up to three options, a picker
 * sheet beyond that (chip walls are gone).
 */
export function ChoiceRow<T extends string>(
  props: PositionProps & {
    label: string;
    hint?: string;
    value: T;
    options: readonly ChoiceOption<T>[];
    onChange: (v: T) => void;
    disabled?: boolean;
    testID?: string;
  },
) {
  return props.options.length <= 3 ? (
    <SegmentedRow {...props} />
  ) : (
    <PickerRow {...props} />
  );
}

export function StepperRow({
  label,
  hint,
  value,
  display,
  min,
  max,
  step,
  steps,
  onChange,
  testID,
  position,
}: PositionProps & {
  label: string;
  hint?: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  /** Discrete stops (ascending); when set, −/+ move to the adjacent stop. */
  steps?: readonly number[];
  onChange: (v: number) => void;
  testID?: string;
}) {
  const t = useTheme();
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const round = (n: number) => Math.round(n * 100) / 100;
  const nextValue = (dir: 1 | -1): number | null => {
    if (steps?.length) {
      const eps = 1e-6;
      const cand =
        dir > 0
          ? steps.find((s) => s > value + eps)
          : [...steps].reverse().find((s) => s < value - eps);
      return cand ?? null;
    }
    const n = round(clamp(value + dir * step));
    return n === value ? null : n;
  };
  const up = nextValue(1);
  const down = nextValue(-1);
  const go = (n: number | null) => {
    if (n == null) return;
    playHaptic("selection");
    onChange(n);
  };
  const onAction = (name: string) => {
    if (name === "increment") go(up);
    if (name === "decrement") go(down);
  };
  const btn = (n: number | null, icon: "remove" | "add", a11y: string) => (
    <Pressable
      onPress={() => go(n)}
      disabled={n == null}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled: n == null }}
      hitSlop={6}
      style={({ pressed }) => [
        styles.stepBtn,
        {
          borderColor: t.colors.border,
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.bgElevated,
          opacity: n == null ? 0.35 : 1,
        },
      ]}
    >
      <Ionicons name={icon} size={t.iconSize.md} color={t.colors.text} />
    </Pressable>
  );
  return (
    <SettingRowShell position={position} testID={testID} highlightKey={label}>
      <View
        style={styles.row}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityValue={{ text: display }}
        {...a11yActionProps(
          [
            { name: "increment", label: `Increase ${label}` },
            { name: "decrement", label: `Decrease ${label}` },
          ],
          onAction,
        )}
      >
        <View style={styles.rowText}>
          <JText variant="body">{label}</JText>
          {hint ? (
            <JText
              variant="small"
              tone="tertiary"
              style={{ marginTop: t.spacing.xxs }}
            >
              {hint}
            </JText>
          ) : null}
        </View>
        <View style={[styles.stepper, { gap: t.spacing.sm }]}>
          {btn(down, "remove", `Decrease ${label}`)}
          <JText variant="headline" style={styles.stepValue}>
            {display}
          </JText>
          {btn(up, "add", `Increase ${label}`)}
        </View>
      </View>
    </SettingRowShell>
  );
}

export function NavRow({
  title,
  subtitle,
  value,
  icon,
  iconTint,
  leading,
  onPress,
  accessibilityLabel,
  testID,
  position,
}: PositionProps & {
  title: string;
  subtitle?: string;
  value?: string;
  icon?: IoniconName;
  iconTint?: string;
  leading?: React.ReactNode;
  onPress: () => void;
  accessibilityLabel?: string;
  testID?: string;
}) {
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      value={value}
      icon={icon}
      iconTint={iconTint}
      leading={leading}
      accessory="chevron"
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      position={position}
      testID={testID}
    />
  );
}

export function ActionRow({
  title,
  subtitle,
  value,
  icon,
  iconTint,
  onPress,
  destructive,
  disabled,
  loading,
  accessibilityLabel,
  hint,
  testID,
  position,
}: PositionProps & {
  title: string;
  subtitle?: string;
  value?: string;
  icon?: IoniconName;
  iconTint?: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** Spinner in the trailing slot; the row ignores taps meanwhile. */
  loading?: boolean;
  accessibilityLabel?: string;
  hint?: string;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      value={value}
      icon={icon}
      iconTint={iconTint ?? (destructive ? undefined : t.colors.accentText)}
      destructive={destructive}
      disabled={disabled || loading}
      accessory={
        loading ? (
          <ActivityIndicator
            size="small"
            color={t.colors.textSecondary}
            accessibilityLabel="Working"
          />
        ) : undefined
      }
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      hint={hint}
      position={position}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  rowText: { flex: 1, marginRight: 12 },
  stepper: { flexDirection: "row", alignItems: "center" },
  stepBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  stepValue: { minWidth: 48, textAlign: "center" },
  separator: {
    position: "absolute",
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});

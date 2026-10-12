import React, { useState } from "react";
import { Alert, Platform, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useSettings } from "../../SettingsContext";
import { clampHex, palettes, readableOn, useTheme } from "../../theme";
import { SettingsGroup } from "../../components/ListGroup";
import { JText } from "../../components/JText";
import {
  PickerRow,
  SegmentedRow,
  SettingRowShell,
  StepperRow,
  ToggleRow,
} from "../../components/SettingRows";
import { playHaptic } from "../../haptics";
import type { PostLayout } from "../../../app/settingsStore";
import {
  APP_ICON_CHOICES,
  applyAppIcon,
  canChangeAppIcon,
  currentAppIcon,
} from "../../../app/appIcon";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { APPEARANCES, FEED_VIEWS, LAYOUTS, TEXT_SIZE_STEPS } from "./options";

/**
 * Named accent presets (S14): distinct hues only — no copy of the default
 * violet, one orange — and a gold dark enough to carry text in light mode
 * (S13). Ink on any fill comes from `readableOn`, never a literal white.
 */
export const ACCENT_PRESETS: readonly { hex: string; name: string }[] = [
  { hex: "", name: "Default" },
  { hex: "#ff4500", name: "Orange" },
  { hex: "#e5484d", name: "Red" },
  { hex: "#e84393", name: "Pink" },
  { hex: "#e1a100", name: "Gold" },
  { hex: "#00bc8c", name: "Green" },
  { hex: "#0fa3b1", name: "Teal" },
  { hex: "#3d6aff", name: "Blue" },
];

const SWATCH = 34;

function Swatch({
  fill,
  name,
  selected,
  dashed,
  icon,
  onPress,
  testID,
}: {
  fill: string;
  name: string;
  selected: boolean;
  dashed?: boolean;
  icon?: "color-palette-outline";
  onPress: () => void;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={5}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      testID={testID}
      style={({ pressed }) => [
        styles.swatch,
        {
          backgroundColor: fill,
          borderColor: selected ? t.colors.text : t.colors.border,
          borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
          borderStyle: dashed ? "dashed" : "solid",
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      {selected ? (
        <Ionicons
          name="checkmark"
          size={t.iconSize.sm}
          color={fill === "transparent" ? t.colors.text : readableOn(fill)}
        />
      ) : icon ? (
        <Ionicons
          name={icon}
          size={t.iconSize.sm}
          color={t.colors.textSecondary}
        />
      ) : null}
    </Pressable>
  );
}

function AccentPicker({
  position,
}: {
  position?: "first" | "middle" | "last" | "only";
}) {
  const t = useTheme();
  const { settings, set } = useSettings();
  const current = clampHex(settings.themeAccent) ?? "";
  const isPreset = ACCENT_PRESETS.some((p) => p.hex === current);
  const custom = !isPreset && current ? current : null;
  const defaultFill =
    t.scheme === "light" ? palettes.light.accent : palettes.dark.accent;
  const choose = (hex: string) => {
    playHaptic("selection");
    set({ themeAccent: hex });
  };
  const promptCustom = () =>
    Alert.prompt?.(
      "Custom accent",
      "A 6-digit hex colour, e.g. #ff6600.",
      (raw) => {
        const hex = clampHex(raw ?? "");
        if (hex) choose(hex);
        else if ((raw ?? "").trim())
          Alert.alert(
            "Not a colour",
            `"${raw}" isn't a 6-digit hex colour. Try something like #ff6600.`,
          );
      },
      "plain-text",
      custom ?? "",
    );
  return (
    <SettingRowShell position={position}>
      <JText variant="body">Accent color</JText>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Accent color"
        style={[
          styles.swatches,
          { marginTop: t.spacing.md, gap: t.spacing.md },
        ]}
      >
        {ACCENT_PRESETS.map((p) => (
          <Swatch
            key={p.name}
            name={p.hex ? p.name : "Default accent"}
            fill={p.hex || defaultFill}
            selected={current === p.hex}
            onPress={() => choose(p.hex)}
            testID={`accent-${p.name.toLowerCase()}`}
          />
        ))}
        <Swatch
          name={custom ? `Custom accent ${custom}` : "Custom accent color"}
          fill={custom ?? "transparent"}
          selected={!!custom}
          dashed={!custom}
          icon="color-palette-outline"
          onPress={promptCustom}
          testID="accent-custom"
        />
      </View>
    </SettingRowShell>
  );
}

const PREVIEW_TITLE =
  "A post title shows like this — long enough to wrap onto a second and third line, so you can see where it stops";

/**
 * A static sample post drawn from the live theme: layout, title lines, text
 * size, accent (score + a filled chip with its ink) and True black all show
 * here the moment they change (S27).
 */
function PreviewCard({
  layout,
  titleLines,
}: {
  layout: PostLayout;
  titleLines: number;
}) {
  const t = useTheme();
  const c = t.colors;
  const compact = layout === "compact";
  const meta = (
    <View
      style={[styles.metaRow, { marginTop: t.spacing.sm, gap: t.spacing.md }]}
    >
      <View style={styles.metaItem}>
        <Ionicons name="arrow-up" size={t.iconSize.xs} color={c.accentText} />
        <JText variant="meta" tone="accent" style={{ marginLeft: 2 }}>
          1.2k
        </JText>
      </View>
      <View style={styles.metaItem}>
        <Ionicons
          name="chatbubble-outline"
          size={t.iconSize.xs}
          color={c.textTertiary}
        />
        <JText variant="meta" tone="tertiary" style={{ marginLeft: 3 }}>
          248
        </JText>
      </View>
      <View
        style={[
          styles.pill,
          { backgroundColor: c.accentActive, borderRadius: t.radius.pill },
        ]}
      >
        <JText variant="micro" tone="onAccent">
          Joined
        </JText>
      </View>
    </View>
  );
  const media = (size: "thumb" | "full") => (
    <View
      style={[
        size === "thumb" ? styles.thumb : styles.media,
        {
          backgroundColor: c.bgElevated,
          borderRadius: t.radius.sm,
          borderColor: c.border,
        },
      ]}
    >
      <Ionicons
        name="image-outline"
        size={t.iconSize.lg}
        color={c.textTertiary}
      />
    </View>
  );
  return (
    <View
      accessible
      accessibilityLabel={`Preview: ${compact ? "compact" : "card"} layout, ${titleLines} title ${titleLines === 1 ? "line" : "lines"}`}
      style={{
        backgroundColor: c.bg,
        borderRadius: t.radius.md,
        padding: t.spacing.md,
      }}
    >
      <JText variant="small" tone="tertiary">
        r/janus · 3h
      </JText>
      {compact ? (
        <View style={[styles.compactRow, { marginTop: t.spacing.xs }]}>
          <View style={styles.flex}>
            <JText variant="headline" numberOfLines={titleLines}>
              {PREVIEW_TITLE}
            </JText>
            {meta}
          </View>
          <View style={{ marginLeft: t.spacing.md }}>{media("thumb")}</View>
        </View>
      ) : (
        <>
          <JText
            variant="headline"
            numberOfLines={titleLines}
            style={{ marginTop: t.spacing.xs }}
          >
            {PREVIEW_TITLE}
          </JText>
          <View style={{ marginTop: t.spacing.sm }}>{media("full")}</View>
          {meta}
        </>
      )}
    </View>
  );
}

/** Appearance — theme, accent, text, layout, with a live preview on top. */
export function AppearancePage({ navigation }: SettingsPageProps) {
  const t = useTheme();
  const { settings, set } = useSettings();
  // Tracked locally so the row updates after a change (S21).
  const [appIcon, setAppIconState] = useState<string>(
    () => currentAppIcon() ?? "default",
  );
  const showAppIcon = canChangeAppIcon && APP_ICON_CHOICES.length > 1;

  return (
    <SettingsPageLayout title="Appearance" navigation={navigation}>
      <SettingsGroup first header="Preview">
        <SettingRowShell>
          <PreviewCard
            layout={settings.postLayout}
            titleLines={settings.titleMaxLines}
          />
        </SettingRowShell>
      </SettingsGroup>

      <SettingsGroup header="Theme">
        <SegmentedRow
          label="Theme"
          value={settings.appearance}
          options={APPEARANCES}
          onChange={(v) => set({ appearance: v })}
        />
        <AccentPicker />
        {t.scheme === "dark" ? (
          <ToggleRow
            label="True black"
            hint="Pure-black backgrounds for OLED screens."
            value={settings.oledBlack}
            onChange={(v) => set({ oledBlack: v })}
            testID="toggle-oled"
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        header="Text"
        footer="Text size is on top of iOS's own text size (Settings → Accessibility → Display & Text Size)."
      >
        <StepperRow
          label="Text size"
          value={settings.fontScale}
          display={`${Math.round(settings.fontScale * 100)}%`}
          min={TEXT_SIZE_STEPS[0]}
          max={TEXT_SIZE_STEPS[TEXT_SIZE_STEPS.length - 1]}
          step={0.05}
          steps={TEXT_SIZE_STEPS}
          onChange={(v) => set({ fontScale: v })}
        />
        <StepperRow
          label="Title lines"
          hint="How many lines a title shows before it's cut off."
          value={settings.titleMaxLines}
          display={`${settings.titleMaxLines}`}
          min={1}
          max={6}
          step={1}
          onChange={(v) => set({ titleMaxLines: v })}
        />
      </SettingsGroup>

      <SettingsGroup
        header="Layout"
        footer="The feed's layout button changes these too. A community you switch to Gallery remembers it."
      >
        <SegmentedRow
          label="Post layout"
          value={settings.postLayout}
          options={LAYOUTS}
          onChange={(v) => set({ postLayout: v })}
        />
        <SegmentedRow
          label="Default feed view"
          value={settings.defaultFeedView}
          options={FEED_VIEWS}
          onChange={(v) => set({ defaultFeedView: v })}
        />
        {Platform.OS === "ios" && Platform.isPad ? (
          <ToggleRow
            label="Split view"
            hint="Show the feed and the open post side by side."
            value={settings.splitView}
            onChange={(v) => set({ splitView: v })}
          />
        ) : null}
      </SettingsGroup>

      {showAppIcon ? (
        <SettingsGroup>
          <PickerRow
            label="App icon"
            value={appIcon}
            options={APP_ICON_CHOICES.map((c) => ({
              id: c.id ?? "default",
              label: c.label,
            }))}
            onChange={(v) => {
              void applyAppIcon(v === "default" ? null : v).then((ok) => {
                if (ok) setAppIconState(v);
              });
            }}
          />
        </SettingsGroup>
      ) : null}
    </SettingsPageLayout>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  swatches: { flexDirection: "row", flexWrap: "wrap" },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  metaRow: { flexDirection: "row", alignItems: "center" },
  metaItem: { flexDirection: "row", alignItems: "center" },
  pill: { paddingHorizontal: 8, paddingVertical: 3 },
  compactRow: { flexDirection: "row", alignItems: "flex-start" },
  thumb: {
    width: 64,
    height: 64,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  media: {
    width: "100%",
    aspectRatio: 16 / 9,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
});

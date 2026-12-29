import React, { useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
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
import { PostCard } from "../../components/PostCard";
import type { Post } from "../../../core/model";
import { Vote } from "../../../core/vote";
import { buildId, dedupKey } from "../../../core/ids";
import type { PostLayout } from "../../../app/settingsStore";
import {
  APP_ICON_CHOICES,
  applyAppIcon,
  canChangeAppIcon,
  currentAppIcon,
} from "../../../app/appIcon";
import { isPadDevice } from "../../layout";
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

/** Visual diameter; each swatch's press frame fills its slot, 44pt tall. */
const SWATCH = 30;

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
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      testID={testID}
      // The slot (an equal share of the row × 44pt) is the target; the
      // circle is drawn inside it, so nine swatches fit one row.
      style={({ pressed }) => [
        styles.swatchSlot,
        { minHeight: t.hit, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <View
        style={[
          styles.swatch,
          {
            backgroundColor: fill,
            borderColor: selected ? t.colors.text : t.colors.border,
            borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
            borderStyle: dashed ? "dashed" : "solid",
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
      </View>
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
      "A 6-digit hex color, e.g. #ff6600.",
      (raw) => {
        const hex = clampHex(raw ?? "");
        if (hex) choose(hex);
        else if ((raw ?? "").trim())
          Alert.alert(
            "Not a color",
            `"${raw}" isn't a 6-digit hex color. Try something like #ff6600.`,
          );
      },
      "plain-text",
      custom ?? "",
    );
  return (
    <SettingRowShell position={position} highlightKey="Accent color">
      <JText variant="body">Accent color</JText>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Accent color"
        style={[styles.swatches, { marginTop: t.spacing.xs }]}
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

const PREVIEW_INSTANCE = "lemmy.world";
const previewId = (kind: "post" | "community" | "user", n: string) =>
  buildId({ source: "lemmy", instance: PREVIEW_INSTANCE, kind, nativeId: n });

/**
 * The sample the preview renders through the REAL {@link PostCard}, so the
 * preview is exactly what the feed draws (header + origin tag, title lines,
 * body, meta) in Cards or Compact. A text post: no network image needed.
 */
export const PREVIEW_POST: Post = {
  id: previewId("post", "preview"),
  dedupKey: dedupKey("janus:preview-post"),
  source: "lemmy",
  instance: PREVIEW_INSTANCE,
  title:
    "A post title shows like this — long enough to wrap onto a second and third line, so you can see where it stops",
  author: {
    id: previewId("user", "janus"),
    username: "janus",
    handle: "janus",
  },
  community: {
    id: previewId("community", "preview"),
    name: "janus",
    handle: "janus",
  },
  createdAt: Date.now() - 3 * 3_600_000,
  score: 1234,
  scoreHidden: false,
  userVote: Vote.Up,
  commentCount: 248,
  saved: false,
  isNSFW: false,
  isSpoiler: false,
  isStickied: false,
  canModerate: false,
  isRemoved: false,
  interactionStatus: null,
  body: {
    text: "Post text previews under the title in the Cards layout. Text size, accent and True black all apply here as you change them.",
  },
  media: [],
  permalinkRoute: { source: "lemmy", kind: "post", params: { id: "preview" } },
  ext: { source: "lemmy", apId: "janus:preview-post", local: true },
};

/**
 * A live preview: the real feed card (Cards or Compact per the setting) with
 * sample data, under the live theme — layout, title lines, text size, accent
 * and True black all show the moment they change (S27). Not interactive.
 */
function PreviewCard({
  layout,
  titleLines,
}: {
  layout: PostLayout;
  titleLines: number;
}) {
  const t = useTheme();
  const compact = layout === "compact";
  // PostCard caps compact titles at 2 lines; say what's actually shown.
  const lines = compact ? Math.min(2, titleLines) : titleLines;
  return (
    <View
      accessible
      accessibilityLabel={`Preview: ${compact ? "compact" : "card"} layout, ${lines} title ${lines === 1 ? "line" : "lines"}`}
      pointerEvents="none"
      style={{
        backgroundColor: t.colors.bg,
        borderRadius: t.radius.md,
        overflow: "hidden",
        paddingVertical: compact ? 0 : t.spacing.xs,
      }}
      testID="appearance-preview"
    >
      <PostCard
        post={PREVIEW_POST}
        onPress={noop}
        compact={compact}
        showSource
      />
    </View>
  );
}

const noop = () => {};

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
        footer="The feed's ⋯ menu changes these too. A feed you switch to or from Gallery there remembers it; Default feed view is for the rest."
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
          // Home follows this row again, whatever its menu said before:
          // it's the feed you're looking at when you change it.
          onChange={(v) => set({ defaultFeedView: v, homeFeedView: null })}
        />
        {isPadDevice() ? (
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
  swatches: { flexDirection: "row", marginHorizontal: -4 },
  swatchSlot: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});

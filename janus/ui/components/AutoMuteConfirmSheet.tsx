/**
 * AutoMuteConfirmSheet — the "fair warning" before AI Lens auto-mute turns on.
 * Auto-mute is the one place a detector verdict acts on its own, so turning
 * it on is a deliberate, informed step: what it does, that it is Janus-only,
 * that the detector can be wrong (probabilistic, English-only), the strike
 * rule, the rate limit, and how to review and undo.
 *
 * API:
 *   <AutoMuteConfirmSheet
 *     visible: boolean
 *     strikes: number            // the policy's strike count (2)
 *     onConfirm: () => void      // "Turn on auto-mute" (the caller enables + closes)
 *     onClose: () => void        // "Not now", scrim, drag, VoiceOver escape
 *   />
 */
import React from "react";
import { StyleSheet, View } from "react-native";

import { Sheet } from "./Sheet";
import { JText } from "./JText";
import { Icon } from "./Icon";
import { Button } from "./Button";
import type { IoniconName } from "./IconButton";
import { useTheme } from "../theme";
import { AUTO_MUTE_MAX_PER_DAY } from "../../app/aiLensAutoMute";

export const AUTO_MUTE_SHEET_TITLE = "Auto-mute repeat AI posters?";

/** The sheet's points, in order (exported so tests pin the copy). */
export function autoMuteWarningPoints(
  strikes: number,
): { icon: IoniconName; title: string; body: string }[] {
  return [
    {
      icon: "volume-mute-outline",
      title: "What it does",
      body: `When AI Lens judges ${strikes} separate posts or comments from the same person fully AI-generated — at 90% confidence or more, each long enough to judge fairly (about 90 words) — Janus mutes that person.`,
    },
    {
      icon: "phone-portrait-outline",
      title: "Janus-only",
      body: "Muting hides their posts and folds their comments, here on this device. It never blocks, reports or unfollows anyone on Reddit or Lemmy.",
    },
    {
      icon: "alert-circle-outline",
      title: "The detector can be wrong",
      body: "Verdicts are probabilities, not proof, and the model only reads English. Short texts, other languages, your own accounts, AutoModerator and bots, and moderator notices never count.",
    },
    {
      icon: "arrow-undo-outline",
      title: "Always reversible",
      body: "Every auto-mute shows a toast with Undo, and Settings → AI Lens → Auto-muted lists each one with its evidence. Unmute someone and AI Lens never auto-mutes them again.",
    },
    {
      icon: "speedometer-outline",
      title: "Rate-limited",
      body: `At most ${AUTO_MUTE_MAX_PER_DAY} auto-mutes a day. After that, AI Lens only suggests — you decide.`,
    },
  ];
}

export function AutoMuteConfirmSheet({
  visible,
  strikes,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  strikes: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useTheme();
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={AUTO_MUTE_SHEET_TITLE}
      maxHeight={0.9}
      testID="automute-confirm"
    >
      <View style={{ paddingHorizontal: t.spacing.lg }}>
        {autoMuteWarningPoints(strikes).map((p) => (
          <View
            key={p.title}
            style={[styles.point, { marginTop: t.spacing.md }]}
            accessible
            accessibilityLabel={`${p.title}. ${p.body}`}
          >
            <Icon
              name={p.icon}
              size={t.iconSize.md}
              color={t.colors.accentText}
              style={{ marginRight: t.spacing.md, marginTop: t.spacing.xxs }}
            />
            <View style={styles.text}>
              <JText variant="headline">{p.title}</JText>
              <JText variant="meta" tone="secondary">
                {p.body}
              </JText>
            </View>
          </View>
        ))}
        <Button
          title="Turn on auto-mute"
          icon="volume-mute-outline"
          fullWidth
          haptic="warning"
          onPress={onConfirm}
          testID="automute-confirm-on"
          style={{ marginTop: t.spacing.xl }}
        />
        <Button
          title="Not now"
          variant="ghost"
          fullWidth
          onPress={onClose}
          testID="automute-confirm-cancel"
          style={{ marginTop: t.spacing.sm, marginBottom: t.spacing.lg }}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  point: { flexDirection: "row", alignItems: "flex-start" },
  text: { flex: 1 },
});

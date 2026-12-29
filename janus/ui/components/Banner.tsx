/**
 * Banner — an inline card for offline notices, approvals, the AI Lens promo
 * and tips. The text block, each action and the dismiss button are SEPARATE
 * accessibility elements (no nested pressables), so VoiceOver reaches all.
 *
 * API:
 *   <Banner
 *     tone?="info"|"success"|"warning"|"promo"   (default "info"; promo = accent-tinted card)
 *     icon?: IoniconName                // leading glyph, tinted by tone (default per tone)
 *     title?: string
 *     message: string
 *     onPress?: () => void              // whole text block tappable (e.g. "Offline — reading from your pack ›")
 *     primaryAction?: { label: string; onPress: () => void }    // filled Button (sm)
 *     secondaryAction?: { label: string; onPress: () => void }  // ghost Button (sm)
 *     onDismiss?: () => void            // shows a separate 44pt close IconButton
 *     dismissLabel?: string             // default "Dismiss <title>" ("Dismiss" without a title)
 *     compact?: boolean                 // single-line strip: no card margin/radius (pinned strips)
 *     testID?, style?
 *   />
 *
 * Example:
 *   <Banner tone="success" icon="checkmark-circle" title="You're approved"
 *     message="r/foo accepted your request." primaryAction={{ label: "Open", onPress: open }}
 *     onDismiss={dismiss} />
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
import { Button } from "./Button";
import { IconButton, type IoniconName } from "./IconButton";
import { JText } from "./JText";
import { useTheme, withAlpha, type Palette } from "../theme";

export type BannerTone = "info" | "success" | "warning" | "promo";

export interface BannerAction {
  label: string;
  onPress: () => void;
}

export interface BannerProps {
  tone?: BannerTone;
  icon?: IoniconName;
  title?: string;
  message: string;
  /** Lines the message may take (default 4, one when compact); 0 = all. */
  messageLines?: number;
  onPress?: () => void;
  primaryAction?: BannerAction;
  secondaryAction?: BannerAction;
  onDismiss?: () => void;
  dismissLabel?: string;
  compact?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

const DEFAULT_ICON: Record<BannerTone, IoniconName> = {
  info: "information-circle-outline",
  success: "checkmark-circle-outline",
  warning: "warning-outline",
  promo: "sparkles-outline",
};

function toneColor(c: Palette, tone: BannerTone): string {
  switch (tone) {
    case "success":
      return c.success;
    case "warning":
      return c.warning;
    case "promo":
    case "info":
      return c.accentText;
  }
}

export function Banner({
  tone = "info",
  icon,
  title,
  message,
  messageLines,
  onPress,
  primaryAction,
  secondaryAction,
  onDismiss,
  dismissLabel: dismissLabelProp,
  compact,
  testID,
  style,
}: BannerProps) {
  const t = useTheme();
  // Name what is being dismissed when there are several banners on screen.
  const dismissLabel =
    dismissLabelProp ?? (title ? `Dismiss ${title}` : "Dismiss");
  const c = t.colors;
  const accent = toneColor(c, tone);
  const tinted = tone === "promo";
  const a11yText = title ? `${title}. ${message}` : message;

  const text = (
    <>
      <Ionicons
        name={icon ?? DEFAULT_ICON[tone]}
        size={t.iconSize.md}
        color={accent}
        style={{ marginRight: t.spacing.md, marginTop: title ? 1 : 0 }}
      />
      <View style={styles.flex}>
        {title ? (
          <JText variant="headline" numberOfLines={2}>
            {title}
          </JText>
        ) : null}
        <JText
          variant={compact ? "meta" : "body"}
          tone={title ? "secondary" : "primary"}
          numberOfLines={messageLines ?? (compact ? 1 : 4)}
        >
          {message}
        </JText>
      </View>
      {onPress && compact ? (
        <Ionicons
          name="chevron-forward"
          size={t.iconSize.sm}
          color={c.textTertiary}
          style={{ marginLeft: t.spacing.xs }}
        />
      ) : null}
    </>
  );

  return (
    <View
      testID={testID}
      style={[
        compact
          ? {
              backgroundColor: c.bgElevated,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderColor: c.border,
            }
          : {
              backgroundColor: tinted ? withAlpha(c.accent, 0.12) : c.card,
              borderColor: tinted ? withAlpha(c.accent, 0.35) : c.border,
              borderWidth: StyleSheet.hairlineWidth,
              borderRadius: t.radius.lg,
              marginHorizontal: t.spacing.md,
              marginVertical: t.spacing.sm,
            },
        style,
      ]}
    >
      <View style={[styles.top, compact ? styles.center : null]}>
        {onPress ? (
          <Pressable
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={a11yText}
            style={({ pressed }) => [
              styles.textBlock,
              compact ? styles.center : null,
              {
                padding: compact ? t.spacing.sm : t.spacing.md,
                paddingLeft: compact ? t.spacing.lg : t.spacing.md,
                minHeight: compact ? 28 : t.hit,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            {text}
          </Pressable>
        ) : (
          <View
            accessible
            accessibilityLabel={a11yText}
            style={[
              styles.textBlock,
              compact ? styles.center : null,
              {
                padding: compact ? t.spacing.sm : t.spacing.md,
                paddingLeft: compact ? t.spacing.lg : t.spacing.md,
              },
            ]}
          >
            {text}
          </View>
        )}
        {onDismiss ? (
          <IconButton
            icon="close"
            size="sm"
            tone="tertiary"
            label={dismissLabel}
            onPress={onDismiss}
            testID={testID ? `${testID}-dismiss` : undefined}
          />
        ) : null}
      </View>
      {primaryAction || secondaryAction ? (
        <View
          style={[
            styles.actions,
            {
              paddingHorizontal: t.spacing.md,
              paddingBottom: t.spacing.md,
              paddingLeft: t.spacing.md + t.iconSize.md + t.spacing.md,
              gap: t.spacing.sm,
            },
          ]}
        >
          {primaryAction ? (
            <Button
              size="sm"
              title={primaryAction.label}
              onPress={primaryAction.onPress}
            />
          ) : null}
          {secondaryAction ? (
            <Button
              size="sm"
              variant="ghost"
              title={secondaryAction.label}
              onPress={secondaryAction.onPress}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  top: { flexDirection: "row", alignItems: "flex-start" },
  textBlock: { flex: 1, flexDirection: "row", alignItems: "flex-start" },
  center: { alignItems: "center" },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap" },
});

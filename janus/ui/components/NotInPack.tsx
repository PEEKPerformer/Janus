/**
 * NotInPack — the quiet stand-in for an image that isn't available offline
 * (not in the Plane-mode pack and not in the image cache). A small glyph and
 * "Not in your pack" on the slot's own skeleton surface, sized by the caller's
 * `style` so the layout doesn't jump. Only ever drawn offline (see
 * usePackImage).
 *
 * API:
 *   <NotInPack style? compact? onMedia? label? testID? />
 *     compact  — glyph only (thumbnail-sized slots); the label is still spoken
 *     onMedia  — light ink for black media surfaces (Reel, image viewer)
 *
 * VoiceOver: an image labelled "Image not in your pack". Inside a Pressable
 * that's already an accessibility element, the caller folds that wording into
 * its own label instead.
 */
import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "../theme";
import { Icon } from "./Icon";
import { JText } from "./JText";

export const NOT_IN_PACK_LABEL = "Image not in your pack";

export function NotInPack({
  style,
  compact = false,
  onMedia = false,
  label = NOT_IN_PACK_LABEL,
  testID = "not-in-pack",
}: {
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
  onMedia?: boolean;
  /** VoiceOver label (default "Image not in your pack"). */
  label?: string;
  testID?: string;
}) {
  const t = useTheme();
  const ink = onMedia ? t.colors.onMedia : t.colors.textTertiary;
  return (
    <View
      style={[
        styles.box,
        { backgroundColor: onMedia ? undefined : t.colors.skeleton },
        style,
      ]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      testID={testID}
    >
      <Icon
        name="cloud-offline-outline"
        size={compact ? t.iconSize.sm : t.iconSize.md}
        color={ink}
      />
      {compact ? null : (
        <JText
          variant="small"
          tone={onMedia ? "onMedia" : "tertiary"}
          style={{ marginTop: t.spacing.xs }}
          numberOfLines={1}
        >
          Not in your pack
        </JText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
});

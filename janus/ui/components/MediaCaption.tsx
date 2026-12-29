/**
 * MediaCaption — what the poster wrote about one picture, over the picture:
 * its caption (three lines, tap for all of it), where it links to, and an
 * "ALT" chip that opens its description. Draws nothing when there's nothing.
 *
 * API:
 *   <MediaCaption caption? captionIsLabel? linkUrl? alt? style? />
 *     captionIsLabel — the picture's VoiceOver label already says it
 *
 * Key it by picture: an opened caption belongs to the one you opened.
 * VoiceOver: the description is already the image's own label, so the chip is
 * for people looking.
 */
import React, { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useTheme } from "../theme";
import { hostname, isHttpUrl, openExternal } from "../links";
import { Chip } from "./Chip";
import { JText } from "./JText";

export function MediaCaption({
  caption,
  captionIsLabel = false,
  linkUrl,
  alt,
  style,
}: {
  caption?: string;
  captionIsLabel?: boolean;
  linkUrl?: string;
  alt?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [showAlt, setShowAlt] = useState(false);
  const words = showAlt ? alt : caption;
  const link = isHttpUrl(linkUrl) ? linkUrl : undefined;
  if (!caption && !alt && !link) return null;
  const expanded = open || showAlt;
  const unspoken = captionIsLabel && !showAlt;
  return (
    <View style={style} pointerEvents="box-none">
      {words ? (
        <Pressable
          onPress={() => (showAlt ? setShowAlt(false) : setOpen(!open))}
          accessibilityRole="button"
          accessibilityLabel={words}
          accessibilityHint={expanded ? "Shows less" : "Shows all of it"}
          accessibilityElementsHidden={unspoken}
          importantForAccessibility={unspoken ? "no-hide-descendants" : "auto"}
          testID="media-caption"
          style={{
            backgroundColor: t.colors.mediaScrim,
            borderRadius: t.radius.md,
            maxHeight: height * 0.4,
          }}
        >
          <ScrollView
            scrollEnabled={expanded}
            contentContainerStyle={{ padding: t.spacing.md }}
          >
            {/* The scroll view would swallow a tap that isn't on the text. */}
            <JText
              variant="body"
              tone="onMedia"
              numberOfLines={expanded ? undefined : 3}
              onPress={() => (showAlt ? setShowAlt(false) : setOpen(!open))}
              suppressHighlighting
            >
              {words}
            </JText>
          </ScrollView>
        </Pressable>
      ) : null}
      {link || alt ? (
        <View style={[styles.chips, { gap: t.spacing.sm }]}>
          {link ? (
            <Chip
              label={hostname(link)}
              icon="open-outline"
              haptic={false}
              onPress={() => void openExternal(link)}
              accessibilityLabel={`Open link: ${hostname(link)}`}
              testID="media-caption-link"
              style={{ marginTop: t.spacing.sm }}
            />
          ) : null}
          {alt ? (
            <Chip
              label="ALT"
              selected={showAlt}
              onPress={() => setShowAlt(!showAlt)}
              accessibilityLabel="Image description"
              testID="media-caption-alt"
              style={{ marginTop: t.spacing.sm }}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap" },
});

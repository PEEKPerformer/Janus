/**
 * MediaError — a picture or clip that wouldn't load, over black or over the
 * low-res copy that did: what happened, and a way to try again.
 *
 * API:
 *   <MediaError message onRetry detail? testID? />
 *
 * Fills its parent without catching touches outside the button, so the zoom,
 * paging and dismiss gestures under it keep working. VoiceOver hears it.
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme";
import { useAnnounce } from "../a11y";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { JText } from "./JText";

export function MediaError({
  message,
  detail,
  onRetry,
  testID = "media-error",
}: {
  message: string;
  detail?: string;
  onRetry: () => void;
  testID?: string;
}) {
  const t = useTheme();
  useAnnounce(detail ? `${message} ${detail}` : message);
  return (
    <View style={styles.fill} pointerEvents="box-none" testID={testID}>
      <View
        style={[
          styles.card,
          {
            backgroundColor: t.colors.mediaScrim,
            borderRadius: t.radius.lg,
            padding: t.spacing.lg,
          },
        ]}
      >
        <Icon
          name="alert-circle-outline"
          size={t.iconSize.lg}
          color={t.colors.onMedia}
        />
        <JText
          variant="headline"
          tone="onMedia"
          style={[styles.text, { marginTop: t.spacing.sm }]}
        >
          {message}
        </JText>
        {detail ? (
          <JText
            variant="small"
            tone="onMedia"
            style={[styles.text, { marginTop: t.spacing.xs }]}
          >
            {detail}
          </JText>
        ) : null}
        <Button
          title="Try again"
          variant="secondary"
          onPress={onRetry}
          style={{ marginTop: t.spacing.md }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  card: { alignItems: "center", maxWidth: 280 },
  text: { textAlign: "center" },
});

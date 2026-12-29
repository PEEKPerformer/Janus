/**
 * MediaError — a picture or clip that wouldn't load, over black or over the
 * low-res copy that did: what happened, and a way to try again.
 *
 * API:
 *   <MediaError message onRetry detail? announce? testID? />
 *     announce — VoiceOver hears it as it appears (default true). False for
 *                media kept ready off screen, whose trouble isn't yours yet.
 *
 * Fills its parent without catching touches outside the button, so the zoom,
 * paging and dismiss gestures under it keep working. Where the card is taller
 * than its parent (a banner, a wide clip in the feed, large text) it becomes
 * one row, so the button is never cut off.
 */
import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme";
import { useAnnounce } from "../a11y";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { JText } from "./JText";

/** The card sits over a picture of fixed size: its text only grows so far. */
const MAX_SCALE = 1.3;

export function MediaError({
  message,
  detail,
  onRetry,
  announce = true,
  testID = "media-error",
}: {
  message: string;
  detail?: string;
  onRetry: () => void;
  announce?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  const spoken = detail ? `${message} ${detail}` : message;
  useAnnounce(spoken, { enabled: announce });
  const [room, setRoom] = useState(Infinity);
  // The whole card's height, last time it was drawn.
  const [needed, setNeeded] = useState(0);
  const scrim = {
    backgroundColor: t.colors.mediaScrim,
    borderRadius: t.radius.lg,
  };
  return (
    <View
      style={styles.fill}
      pointerEvents="box-none"
      onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
      testID={testID}
    >
      {needed > room ? (
        <View
          style={[
            styles.row,
            scrim,
            {
              marginHorizontal: t.spacing.sm,
              paddingHorizontal: t.spacing.md,
              paddingVertical: t.spacing.sm,
              gap: t.spacing.md,
            },
          ]}
          testID={`${testID}-row`}
        >
          <JText
            variant="label"
            tone="onMedia"
            maxScale={MAX_SCALE}
            numberOfLines={2}
            accessibilityLabel={spoken}
            style={styles.rowText}
          >
            {message}
          </JText>
          <Button
            title="Try again"
            variant="secondary"
            size="sm"
            onPress={onRetry}
          />
        </View>
      ) : (
        <View
          onLayout={(e) => setNeeded(e.nativeEvent.layout.height)}
          style={[styles.card, scrim, { padding: t.spacing.lg }]}
          testID={`${testID}-card`}
        >
          <Icon
            name="alert-circle-outline"
            size={t.iconSize.lg}
            color={t.colors.onMedia}
          />
          <JText
            variant="headline"
            tone="onMedia"
            maxScale={MAX_SCALE}
            style={[styles.text, { marginTop: t.spacing.sm }]}
          >
            {message}
          </JText>
          {detail ? (
            <JText
              variant="small"
              tone="onMedia"
              maxScale={MAX_SCALE}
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
      )}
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
  row: { flexDirection: "row", alignItems: "center" },
  rowText: { flexShrink: 1 },
});

import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { spacing, useTheme } from "../../theme";
import { Button } from "../../components/Button";
import type { ConnectivityEmptyCopy } from "../../../app/firstRunFeed";

/**
 * A neutral "can't reach" state (not the red ErrorView) for a feed whose
 * source is simply unreachable — e.g. a guest's home instance is down on the
 * first load. Laid out like EmptyView, with Retry and (Lemmy-only feeds)
 * "Try another instance".
 */
export function ConnectivityEmptyView({
  copy,
  onRetry,
  onSwitchInstance,
}: {
  copy: ConnectivityEmptyCopy;
  onRetry: () => void;
  onSwitchInstance: () => void;
}) {
  const t = useTheme();
  return (
    <View style={styles.center} testID="feed-unreachable">
      <Ionicons name={copy.icon} size={40} color={t.colors.textTertiary} />
      <Text
        style={[
          t.type.title,
          {
            color: t.colors.text,
            marginTop: t.spacing.md,
            textAlign: "center",
          },
        ]}
      >
        {copy.title}
      </Text>
      <Text
        style={[
          t.type.body,
          {
            color: t.colors.textSecondary,
            marginTop: t.spacing.xs,
            textAlign: "center",
            maxWidth: 300,
          },
        ]}
      >
        {copy.detail}
      </Text>
      <Button
        title={copy.retryLabel}
        variant="secondary"
        onPress={onRetry}
        style={{ marginTop: t.spacing.xl }}
      />
      {copy.switchLabel ? (
        <Button
          title={copy.switchLabel}
          variant="ghost"
          onPress={onSwitchInstance}
          style={{ marginTop: t.spacing.sm }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.xxl,
  },
});

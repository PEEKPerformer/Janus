import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { spacing, useTheme } from "../../theme";
import { Button } from "../../components/Button";
import type { GatedContentError } from "../../../core/errors";

/**
 * A quarantined/gated community returns a warning instead of a feed; the user
 * must accept (`onContinue` opts in, then refetches) before it loads.
 */
export function GatedCommunityView({
  error,
  onContinue,
}: {
  error: GatedContentError;
  onContinue: () => void;
}) {
  const t = useTheme();
  return (
    <View style={styles.gated}>
      <Ionicons name="warning-outline" size={40} color={t.colors.accentText} />
      <Text
        style={[
          t.type.title,
          { color: t.colors.text, marginTop: 14, textAlign: "center" },
        ]}
      >
        {error.optInKind === "quarantine"
          ? "Quarantined community"
          : "Sensitive community"}
      </Text>
      <Text
        style={[
          t.type.body,
          {
            color: t.colors.textSecondary,
            marginTop: spacing.sm,
            textAlign: "center",
          },
        ]}
      >
        {error.warning}
      </Text>
      <Button
        title="Continue"
        onPress={onContinue}
        accessibilityLabel="Continue to community"
        style={styles.gatedBtn}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  gated: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xxl,
  },
  gatedBtn: { marginTop: 22 },
});

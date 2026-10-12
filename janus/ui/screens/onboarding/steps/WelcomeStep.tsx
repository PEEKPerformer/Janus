import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { spacing, useTheme } from "../../../theme";
import { JText } from "../../../components/JText";
import { Button } from "../../../components/Button";
import type { IoniconName } from "../../../components/IconButton";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

const VALUES: { icon: IoniconName; text: string }[] = [
  { icon: "swap-horizontal", text: "Both networks, merged and de-duplicated" },
  { icon: "scan-outline", text: "AI Lens: spot AI-written posts, on device" },
  { icon: "airplane-outline", text: "Offline packs for flights" },
];

/** Step 1. No network: nothing here fetches anything. */
export function WelcomeStep({ next, finish }: StepProps) {
  const t = useTheme();
  return (
    <StepScaffold
      title="Reddit and Lemmy, in one feed."
      testID="onboarding-step-welcome"
      hero={
        <View style={[styles.hero, { marginBottom: t.spacing.xl }]}>
          <Image
            source={require("../../../../../assets/images/icon.png")}
            style={[styles.icon, { borderRadius: t.radius.sheet }]}
            accessibilityIgnoresInvertColors
            accessible={false}
          />
        </View>
      }
      footer={
        <>
          <Button
            title="Get started"
            fullWidth
            haptic="light"
            onPress={() => next()}
            testID="onboarding-start"
          />
          <Button
            title="Skip setup"
            variant="ghost"
            fullWidth
            hint="Starts with both networks, as a guest, and analytics off"
            onPress={() => finish("skipped")}
            testID="onboarding-skip"
          />
        </>
      }
    >
      <View
        accessible
        accessibilityLabel={VALUES.map((v) => v.text).join(". ")}
        style={{ marginTop: t.spacing.xl, gap: t.spacing.lg }}
      >
        {VALUES.map((v) => (
          <View key={v.icon} style={styles.row}>
            <Ionicons
              name={v.icon}
              size={t.iconSize.lg}
              color={t.colors.accentText}
              style={{ marginRight: t.spacing.md }}
            />
            <JText style={styles.rowText}>{v.text}</JText>
          </View>
        ))}
      </View>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", marginTop: spacing.xl },
  icon: { width: 88, height: 88 },
  row: { flexDirection: "row", alignItems: "center" },
  rowText: { flex: 1 },
});

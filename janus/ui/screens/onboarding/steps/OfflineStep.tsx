import React from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { radius, spacing, useTheme, withAlpha } from "../../../theme";
import { JText } from "../../../components/JText";
import { Button } from "../../../components/Button";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

/**
 * Offline reading, offered on (it's the default if the flow is skipped): Janus
 * keeps a small Plane Mode pack of your feed and favorites, built and
 * refreshed on Wi-Fi while you browse (PackPrefs.keepPack). Real packs run
 * ~0.2 MB a thread, so the default scope is about 50 MB.
 */
export function OfflineStep({ next, noteSkipped }: StepProps) {
  const t = useTheme();
  return (
    <StepScaffold
      title="Something to read offline"
      testID="onboarding-step-offline"
      hero={
        <View
          style={[
            styles.badge,
            {
              backgroundColor: withAlpha(t.colors.accentActive, 0.14),
              marginBottom: t.spacing.lg,
            },
          ]}
        >
          <Ionicons
            name="airplane-outline"
            size={36}
            color={t.colors.accentText}
          />
        </View>
      }
      footer={
        <>
          <Button
            title="Keep a pack on my phone"
            fullWidth
            onPress={() => next({ offlinePack: true })}
            testID="onboarding-offline-keep"
          />
          <Button
            title="Not now"
            variant="ghost"
            fullWidth
            onPress={() => {
              noteSkipped("offline");
              next({ offlinePack: false });
            }}
            testID="onboarding-offline-no"
          />
        </>
      }
    >
      <JText style={{ marginTop: t.spacing.md }}>
        Janus keeps your feed and favorite communities on your phone, with
        comments and images, so a flight or a dead zone still has something to
        read.
      </JText>
      <JText tone="secondary" style={{ marginTop: t.spacing.md }}>
        About 50 MB. It packs on Wi-Fi in the background while you browse and
        stays fresh on its own. Change it any time in Plane Mode.
      </JText>
    </StepScaffold>
  );
}

const styles = StyleSheet.create({
  badge: {
    width: 72,
    height: 72,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.lg,
  },
});

import React from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { radius, spacing, useTheme, withAlpha } from "../../../theme";
import { JText } from "../../../components/JText";
import { Button } from "../../../components/Button";
import { markHintSeen } from "../../../../app/hints";
import type { AiLensChoice } from "../../../../app/firstRun";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

/**
 * Step 6 (devices that can run it): the AI Lens pitch, with no heavy work —
 * no token entry, no download. "Set it up after this" opens AI Lens once the
 * flow ends; "Maybe later" lets the feed's hero return after a few launches;
 * "No thanks" retires it.
 */
export function AiLensStep({ next, noteSkipped }: StepProps) {
  const t = useTheme();
  const choose = (aiLens: AiLensChoice) => {
    if (aiLens !== "later") markHintSeen("aiLens.hero");
    if (aiLens !== "setup") noteSkipped("aiLens");
    next({ aiLens });
  };
  return (
    <StepScaffold
      title="Know what's AI before you tap"
      testID="onboarding-step-ailens"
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
          <Ionicons name="scan-outline" size={36} color={t.colors.accentText} />
        </View>
      }
      footer={
        <>
          <Button
            title="Set it up after this"
            fullWidth
            onPress={() => choose("setup")}
            testID="onboarding-ailens-setup"
          />
          <Button
            title="Maybe later"
            variant="ghost"
            fullWidth
            onPress={() => choose("later")}
            testID="onboarding-ailens-later"
          />
          <Button
            title="No thanks"
            variant="ghost"
            fullWidth
            onPress={() => choose("no")}
            testID="onboarding-ailens-no"
          />
        </>
      }
    >
      <JText style={{ marginTop: t.spacing.md }}>
        AI Lens labels AI-written posts and comments with Open Pangram by
        Pangram Labs, entirely on your iPhone. Nothing you read leaves it.
      </JText>
      <JText tone="secondary" style={{ marginTop: t.spacing.md }}>
        Setup takes a free Hugging Face account, approval from Pangram (it can
        take days), and a 1.4 GB download.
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

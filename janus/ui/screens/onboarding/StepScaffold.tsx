import React, { createContext, useContext, useEffect, useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../../theme";
import { JText } from "../../components/JText";
import { focusOn } from "../../a11y";

/** Content column cap (iPad): onboarding reads as a narrow, centred column. */
export const ONBOARDING_MAX_WIDTH = 560;

/**
 * Where the current step sits in the flow (OnboardingScreen provides it), so
 * the title VoiceOver lands on can say "Step 2 of 7" (A35).
 */
export const StepProgressContext = createContext<{
  index: number;
  total: number;
} | null>(null);

/**
 * One onboarding step's layout: a scrolling body that opens with the step's
 * large title, and a footer pinned to the bottom (primary action full width,
 * ghost actions under it). On mount VoiceOver focus moves to the title, so a
 * step change is announced by what the new step is about.
 */
export function StepScaffold({
  title,
  subtitle,
  hero,
  footer,
  children,
  testID,
}: {
  title: string;
  subtitle?: string;
  /** Optional art above the title (Welcome's icon, AI Lens' glyph). */
  hero?: React.ReactNode;
  footer?: React.ReactNode;
  children?: React.ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const titleRef = useRef<View>(null);
  const stepProgress = useContext(StepProgressContext);

  // After the transition settles, so VoiceOver doesn't land mid-animation.
  useEffect(() => focusOn(titleRef, 400), []);

  const column = {
    width: "100%" as const,
    maxWidth: ONBOARDING_MAX_WIDTH,
    alignSelf: "center" as const,
  };

  return (
    <View style={styles.fill} testID={testID}>
      <ScrollView
        style={styles.fill}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{
          paddingHorizontal: t.spacing.lg,
          paddingTop: t.spacing.md,
          paddingBottom: t.spacing.xl,
        }}
      >
        <View style={column}>
          {hero}
          <View
            ref={titleRef}
            accessible
            accessibilityRole="header"
            accessibilityLabel={title}
            // Read after the title: "Sources, Step 2 of 7, heading".
            accessibilityValue={
              stepProgress
                ? {
                    text: `Step ${stepProgress.index + 1} of ${stepProgress.total}`,
                  }
                : undefined
            }
          >
            <JText variant="largeTitle">{title}</JText>
          </View>
          {subtitle ? (
            <JText
              tone="secondary"
              style={{ marginTop: t.spacing.sm, marginBottom: t.spacing.xs }}
            >
              {subtitle}
            </JText>
          ) : null}
          {children}
        </View>
      </ScrollView>
      {footer ? (
        <View
          style={[
            styles.footer,
            {
              paddingHorizontal: t.spacing.lg,
              paddingTop: t.spacing.md,
              paddingBottom: Math.max(insets.bottom, t.spacing.lg),
              borderTopColor: t.colors.border,
              backgroundColor: t.colors.bg,
            },
          ]}
        >
          <View style={[column, { gap: t.spacing.sm }]}>{footer}</View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth },
});

import React from "react";

import { useTheme } from "../../../theme";
import { JText } from "../../../components/JText";
import { Button } from "../../../components/Button";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

/**
 * Final step: an explicit, equal-weight analytics choice with nothing
 * preselected. Either button finishes the flow; skipping never reaches this
 * step, so analytics stay off by default.
 */
export function PrivacyStep({ finish }: StepProps) {
  const t = useTheme();
  return (
    <StepScaffold
      title="Help improve Janus?"
      testID="onboarding-step-privacy"
      footer={
        <>
          <Button
            title="Share anonymous usage"
            variant="secondary"
            fullWidth
            onPress={() => finish("done", { analytics: true })}
            testID="onboarding-analytics-share"
          />
          <Button
            title="Don't share"
            variant="secondary"
            fullWidth
            onPress={() => finish("done", { analytics: false })}
            testID="onboarding-analytics-decline"
          />
        </>
      }
    >
      <JText style={{ marginTop: t.spacing.md }}>
        Share anonymous usage: which screens open, how long feeds take to load,
        and error codes. Never what you read or write, never usernames or
        community names, no session replay.
      </JText>
      <JText tone="secondary" style={{ marginTop: t.spacing.md }}>
        Sent to PostHog. Change it any time in Settings → Privacy & Data.
      </JText>
    </StepScaffold>
  );
}

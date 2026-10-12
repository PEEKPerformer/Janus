import React, { useState } from "react";

import { useTheme } from "../../../theme";
import { ListGroup } from "../../../components/ListGroup";
import { ListRow } from "../../../components/ListRow";
import { Button } from "../../../components/Button";
import { playHaptic } from "../../../haptics";
import type { SourcesChoice } from "../../../../app/firstRun";
import { StepScaffold } from "../StepScaffold";
import type { StepProps } from "../types";

function toFlags(s: SourcesChoice) {
  return { reddit: s !== "lemmy", lemmy: s !== "reddit" };
}

/** Step 2: which networks. Both checked by default; at least one required. */
export function SourcesStep({ state, next }: StepProps) {
  const t = useTheme();
  const [flags, setFlags] = useState(() => toFlags(state.choices.sources));
  const none = !flags.reddit && !flags.lemmy;
  const toggle = (k: "reddit" | "lemmy") => {
    playHaptic("selection");
    setFlags((f) => ({ ...f, [k]: !f[k] }));
  };
  const sources: SourcesChoice =
    flags.reddit && flags.lemmy ? "both" : flags.reddit ? "reddit" : "lemmy";
  return (
    <StepScaffold
      title="Where do you read?"
      subtitle="Pick one or both. Change it later in Settings."
      testID="onboarding-step-sources"
      footer={
        <Button
          title="Continue"
          fullWidth
          disabled={none}
          hint={none ? "Pick at least one" : undefined}
          onPress={() => next({ sources })}
          testID="onboarding-continue"
        />
      }
    >
      <ListGroup first inset={false} style={{ marginTop: t.spacing.lg }}>
        <ListRow
          icon="logo-reddit"
          iconTint={t.colors.reddit}
          title="Reddit"
          subtitle="Needs a Reddit account. Reddit blocks apps that aren't signed in."
          role="checkbox"
          accessory="check"
          selected={flags.reddit}
          onPress={() => toggle("reddit")}
          testID="onboarding-source-reddit"
        />
        <ListRow
          icon="planet"
          iconTint={t.colors.lemmy}
          title="Lemmy"
          subtitle="Open, federated communities. Works without an account."
          role="checkbox"
          accessory="check"
          selected={flags.lemmy}
          onPress={() => toggle("lemmy")}
          testID="onboarding-source-lemmy"
        />
      </ListGroup>
    </StepScaffold>
  );
}

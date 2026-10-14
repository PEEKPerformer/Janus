import React, { useEffect, useState, useSyncExternalStore } from "react";
import * as Clipboard from "expo-clipboard";

import {
  budgetsVersion,
  listBudgets,
  subscribeBudgets,
} from "../../../core/requestBudget";
import {
  budgetDetailLabel,
  budgetDiagnostics,
  budgetValueLabel,
} from "../../requestBudgetStatus";
import { SettingsGroup } from "../../components/ListGroup";
import { ActionRow, NavRow } from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { openExternal } from "../../links";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { versionLabel } from "./options";

export const GITHUB_URL = "https://github.com/PEEKPerformer/Janus";

/** About — the build (so "is the fix on my phone yet?" is answerable) + source. */
export function AboutPage({ navigation }: SettingsPageProps) {
  const version = `Janus ${versionLabel()}`;
  return (
    <SettingsPageLayout title="About" navigation={navigation}>
      <SettingsGroup first footer="Tap the version to copy it.">
        <ActionRow
          title="Version"
          value={versionLabel()}
          icon="information-circle-outline"
          accessibilityLabel={`Version ${versionLabel()}`}
          hint="Copies the version"
          onPress={() => {
            void Clipboard.setStringAsync(version).then(() =>
              showToast({ message: "Version copied", icon: "copy-outline" }),
            );
          }}
          testID="about-version"
        />
      </SettingsGroup>
      <NetworkBudgetGroup />
      <SettingsGroup>
        <NavRow
          title="Source code on GitHub"
          icon="logo-github"
          onPress={() => void openExternal(GITHUB_URL)}
        />
        <NavRow
          title="Report a problem"
          icon="bug-outline"
          onPress={() => void openExternal(`${GITHUB_URL}/issues`)}
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}

/**
 * Advanced: each server's request budget this rate-limit window — what's been
 * spent, when it resets, and whether background work is being held. Hidden
 * until something has talked to a server.
 */
function NetworkBudgetGroup() {
  useSyncExternalStore(subscribeBudgets, budgetsVersion, budgetsVersion);
  // The reset countdown moves on its own.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const budgets = listBudgets();
  if (budgets.length === 0) return null;
  return (
    <SettingsGroup
      header="Network"
      footer="Requests sent to each server in its current rate-limit window (≈ = estimated until the server reports it). Background work — AI prefetch, icons, history, inbox checks — waits when a window runs low. Tap to copy."
    >
      {budgets.map(({ origin, budget }) => {
        const s = budget.status();
        return (
          <ActionRow
            key={origin}
            title={`${s.label} requests`}
            value={budgetValueLabel(s)}
            subtitle={budgetDetailLabel(s)}
            icon="speedometer-outline"
            hint="Copies the request budget details"
            onPress={() => {
              void Clipboard.setStringAsync(budgetDiagnostics(origin, s)).then(
                () => showToast({ message: "Copied", icon: "copy-outline" }),
              );
            }}
            testID={`about-budget-${origin}`}
          />
        );
      })}
    </SettingsGroup>
  );
}

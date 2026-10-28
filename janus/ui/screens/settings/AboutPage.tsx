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
import { useAdapters } from "../../AdapterContext";
import {
  clearRouteHealth,
  readPreference,
  routeSnapshot,
  setReadPreference,
  type ReadPreference,
} from "../../../sources/reddit/routes";
import { captureAndShare } from "../../redditPageCapture";
import {
  routeDetailLabel,
  routeDiagnostics,
  routeValueLabel,
} from "../../redditRouteStatus";
import {
  ActionRow,
  NavRow,
  SegmentedRow,
  type ChoiceOption,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { openExternal } from "../../links";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { versionLabel } from "./options";

export const GITHUB_URL = "https://github.com/PEEKPerformer/Janus";

const READ_THROUGH: readonly ChoiceOption<ReadPreference>[] = [
  { id: "auto", label: "Automatic" },
  { id: "gql", label: "App API" },
  { id: "page", label: "Web pages" },
];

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
      <RedditRoutesGroup />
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
 * Advanced: which Reddit host serves each kind of read right now. Reddit
 * blocks hosts one endpoint at a time; the app reroutes on its own
 * (sources/reddit/routes.ts), and this says where things stand. Tap copies
 * the details; "Retry all hosts" forgets the cooldowns.
 */
function RedditRoutesGroup() {
  const { adapters } = useAdapters();
  const [tick, setTick] = useState(0);
  const [readThrough, setReadThrough] = useState(readPreference);
  const account = adapters.reddit.account.id;
  const snap = React.useMemo(() => routeSnapshot(account), [account, tick]);
  return (
    <SettingsGroup
      header="Reddit hosts"
      footer="Reddit blocks some kinds of request on some of its servers. Janus moves each one to a server that still answers and stops trying a blocked one for a while. Tap to copy."
    >
      <ActionRow
        title="Reddit routing"
        value={routeValueLabel(snap)}
        subtitle={routeDetailLabel(snap)}
        icon="git-network-outline"
        hint="Copies which server each kind of request uses"
        onPress={() => {
          void Clipboard.setStringAsync(routeDiagnostics(snap)).then(() =>
            showToast({ message: "Copied", icon: "copy-outline" }),
          );
        }}
        testID="about-reddit-routes"
      />
      <SegmentedRow
        label="Read Reddit through"
        hint="Automatic uses the server that answers. App API asks the way Reddit's own app does. Web pages read reddit.com like a browser."
        value={readThrough}
        options={READ_THROUGH}
        onChange={(v) => {
          setReadPreference(v);
          setReadThrough(v);
          setTick((n) => n + 1);
        }}
        testID="about-reddit-read-first"
      />
      <ActionRow
        title="Capture Reddit pages"
        subtitle="Saves your signed-in reddit.com pages (home, inbox, saved) to one file and opens the share sheet. It holds your own feed and inbox: send it only to yourself."
        icon="document-text-outline"
        hint="Fetches several pages, then opens the share sheet"
        onPress={() => {
          const reddit = adapters.reddit as unknown as {
            fetchWebPageForDiagnostics?: (p: string) => Promise<string>;
          };
          const me = adapters.reddit.account;
          if (me.isGuest || !reddit.fetchWebPageForDiagnostics) {
            showToast({
              message: "Sign in to Reddit first",
              icon: "person-outline",
            });
            return;
          }
          showToast({
            message: "Capturing Reddit pages…",
            icon: "hourglass-outline",
          });
          void captureAndShare(
            (p) => reddit.fetchWebPageForDiagnostics!(p),
            me.username ?? "",
          ).then(
            ({ ok, total }) =>
              showToast({
                message: `Captured ${ok} of ${total} pages`,
                icon: "document-text-outline",
              }),
            () =>
              showToast({
                message: "Capture failed",
                icon: "alert-circle-outline",
              }),
          );
        }}
        testID="about-reddit-capture"
      />
      <ActionRow
        title="Retry all hosts"
        icon="refresh-outline"
        hint="Forgets which servers refused, so each is tried again"
        onPress={() => {
          clearRouteHealth();
          setTick((n) => n + 1);
          showToast({
            message: "Every host will be tried again",
            icon: "refresh-outline",
          });
        }}
        testID="about-reddit-routes-retry"
      />
    </SettingsGroup>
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

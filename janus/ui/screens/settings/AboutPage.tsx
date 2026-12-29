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
import { GQL_CAPTURE_OPS } from "../../../sources/reddit/gql/index";
import type { GqlStatus } from "../../../sources/reddit/gql/context";
import type { SourceAdapter } from "../../../core/adapter";
import { captureAndShare } from "../../redditPageCapture";
import {
  gqlDetailLabel,
  gqlDiagnostics,
  gqlValueLabel,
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

/**
 * What About asks of the Reddit adapter beyond SourceAdapter: diagnostics
 * only it has (sources/reddit/reddit-adapter.ts). Each may be absent, as on
 * the demo adapter.
 */
type RedditDiagnostics = {
  fetchWebPageForDiagnostics?: (path: string) => Promise<string>;
  fetchGqlForDiagnostics?: (op: string) => Promise<string>;
  gqlStatus?: () => GqlStatus | undefined;
  resetGqlState?: () => void;
};

const diagnosticsOf = (reddit: SourceAdapter) =>
  reddit as unknown as RedditDiagnostics;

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
      <SettingsGroup>
        <NavRow
          title="Source code on GitHub"
          icon="logo-github"
          onPress={() => void openExternal(GITHUB_URL)}
        />
        <NavRow
          title="Report a problem"
          subtitle="Opens the issue list on GitHub"
          icon="bug-outline"
          onPress={() => void openExternal(`${GITHUB_URL}/issues`)}
        />
      </SettingsGroup>
      {/* The rest is for working out why something won't load. */}
      <NetworkBudgetGroup />
      <RedditRoutesGroup />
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
  const guest = adapters.reddit.account.isGuest;
  const snap = React.useMemo(() => routeSnapshot(account), [account, tick]);
  return (
    <SettingsGroup
      header="Reddit hosts"
      footer="Reddit blocks some kinds of request on some of its servers. Janus moves each one to a server that still answers (its JSON servers, the API Reddit's own app uses, or its web pages) and stops trying a blocked one for a while. Tap to copy."
    >
      <ActionRow
        title="Reddit routing"
        value={routeValueLabel(snap)}
        subtitle={routeDetailLabel(snap, guest)}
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
        hint="Automatic uses the server that answers. App API asks the way Reddit's own app does. Web pages read reddit.com like a browser: signed in, the slowest (about 3 posts per request, and your votes don't show)."
        value={readThrough}
        options={READ_THROUGH}
        onChange={(v) => {
          setReadPreference(v);
          setReadThrough(v);
          setTick((n) => n + 1);
        }}
        testID="about-reddit-read-first"
      />
      <RedditAppApiRow />
      <ActionRow
        title="Capture Reddit pages and app data"
        subtitle="Saves your signed-in reddit.com pages (home, inbox, saved) and what Reddit's app API tells your account to one file, then opens the share sheet. It holds your own feed and inbox: send it only to yourself."
        icon="document-text-outline"
        hint="Fetches several pages and app answers, then opens the share sheet"
        onPress={() => {
          const reddit = diagnosticsOf(adapters.reddit);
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
          // The app API answers come along only where the build has the
          // route; the adapter refuses them signed out anyway.
          const gql = reddit.fetchGqlForDiagnostics
            ? {
                ops: Object.keys(GQL_CAPTURE_OPS),
                fetch: (op: string) => reddit.fetchGqlForDiagnostics!(op),
              }
            : undefined;
          void captureAndShare(
            (p) => reddit.fetchWebPageForDiagnostics!(p),
            me.username ?? "",
            gql,
          ).then(
            ({ ok, total }) =>
              showToast({
                message: `Captured ${ok} of ${total}`,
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
        subtitle="Try the servers that refused again, now"
        icon="refresh-outline"
        hint="Forgets which servers refused, so each is tried again"
        onPress={() => {
          clearRouteHealth();
          // The app API's token, its cooldown and its retired queries too.
          diagnosticsOf(adapters.reddit).resetGqlState?.();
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
 * Reddit's app API (sources/reddit/gql/): which token it holds, its own
 * rate window, and any query Reddit retired or the remote file switched
 * off. Tap copies the details, never the token. Refreshed every few
 * seconds, since the window counts down on its own, and with the group
 * when "Retry all hosts" resets it.
 */
function RedditAppApiRow() {
  const { adapters } = useAdapters();
  const [, setNow] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setNow((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, []);
  const status = diagnosticsOf(adapters.reddit).gqlStatus?.();
  return (
    <ActionRow
      title="Reddit app API"
      value={gqlValueLabel(status)}
      subtitle={gqlDetailLabel(status)}
      icon="phone-portrait-outline"
      hint="Copies the app API's token kind, window and retired queries"
      onPress={() => {
        void Clipboard.setStringAsync(gqlDiagnostics(status)).then(() =>
          showToast({ message: "Copied", icon: "copy-outline" }),
        );
      }}
      testID="about-reddit-gql"
    />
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

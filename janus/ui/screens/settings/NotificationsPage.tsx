import React, { useCallback, useEffect, useState } from "react";
import { Alert, AppState, Linking } from "react-native";

import { useOptionalAdapters } from "../../AdapterContext";
import { SettingsGroup } from "../../components/ListGroup";
import { Banner } from "../../components/Banner";
import {
  ActionRow,
  PickerRow,
  ToggleRow,
  type ChoiceOption,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { relativeTime } from "../../format";
import {
  accountPrefs,
  getNotifyPrefs,
  setAccountPrefs,
  setNotifyPrefs,
  subscribeNotifyPrefs,
} from "../../../app/notify/prefs";
import {
  getPermission,
  postLocal,
  requestPermission,
  setBadge,
  testContent,
  type PermissionState,
} from "../../../app/notify/present";
import {
  readEnvironment,
  type NotifyEnvironment,
} from "../../../app/notify/environment";
import { syncBackgroundFetch } from "../../../app/notify/background";
import { getLastBackgroundRun } from "../../../app/notify/ledger";
import { accountLabel } from "../../../app/notify/poller";
import type { NotifyContent } from "../../../app/notify/types";
import { hourLabel } from "../../../app/usageInsights";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

export const NOTIFY_CONTENT_OPTIONS: readonly ChoiceOption<NotifyContent>[] = [
  { id: "full", label: "Full", subtitle: "Who, what, and the text" },
  { id: "sender", label: "Sender only", subtitle: "Who and what, no text" },
  { id: "count", label: "Count only", subtitle: "“New reply” — nothing else" },
];

const HOURS: readonly ChoiceOption<string>[] = Array.from(
  { length: 24 },
  (_, h) => ({ id: String(h * 60), label: hourLabel(h) }),
);

const BG_RESULT: Record<string, string> = {
  new: "posted new items",
  none: "nothing new",
  skipped: "skipped",
  failed: "failed",
};

/**
 * The LiveContainer how-to. Exported for tests (and so the copy lives in
 * one place).
 */
export function liveContainerMessage(env: NotifyEnvironment): string {
  const status =
    env.fixLocalNotifications === "on"
      ? "“Fix Local Notifications” is on for Janus."
      : env.fixLocalNotifications === "off"
        ? "“Fix Local Notifications” is OFF for Janus, so iOS won't show anything yet."
        : "Make sure “Fix Local Notifications” is on for Janus.";
  return [
    status,
    "In LiveContainer, long-press Janus in the app list, open its Settings, turn on Fix Local Notifications, then relaunch Janus.",
    "Notifications appear under LiveContainer's name and icon, the permission and icon badge are LiveContainer's (shared with its other apps), and background checks only happen while LiveContainer is still in memory with Janus open in it. Remote push isn't possible inside LiveContainer.",
  ].join("\n\n");
}

function useNotifyPrefs() {
  const [prefs, setPrefs] = useState(getNotifyPrefs);
  useEffect(() => subscribeNotifyPrefs(() => setPrefs(getNotifyPrefs())), []);
  return prefs;
}

function ago(at: number): string {
  const r = relativeTime(at);
  return r === "now" ? "just now" : `${r} ago`;
}

/**
 * Settings → Notifications: local notifications for replies, mentions and
 * messages on every signed-in account, checked by Janus itself (no server;
 * see janus/app/notify). Also explains LiveContainer, where notifications
 * need its "Fix Local Notifications" option and show as LiveContainer.
 */
export function NotificationsPage({ navigation }: SettingsPageProps) {
  const prefs = useNotifyPrefs();
  const ctx = useOptionalAdapters();
  const accounts = ctx?.manager.signedInAdapters() ?? [];
  // Other Reddit accounts on the device aren't checked: only the active one
  // has a live session (checking another would mean a cookie-jar swap in
  // the background — Janus never does that).
  const idleReddit = (ctx?.redditAccounts ?? []).filter((r) => !r.active);
  const [permission, setPermission] = useState<PermissionState | null>(null);
  const [env, setEnv] = useState<NotifyEnvironment | null>(null);
  const [sending, setSending] = useState(false);
  const lastRun = getLastBackgroundRun();
  const hourOf = (m: number) => String(Math.floor(m / 60) * 60);
  const quietStart = hourOf(prefs.quietHours.start);
  const quietEnd = hourOf(prefs.quietHours.end);

  const refresh = useCallback(() => {
    void getPermission().then(setPermission);
    void readEnvironment().then(setEnv);
  }, []);
  useEffect(() => {
    refresh();
    // Back from iOS Settings / LiveContainer: re-read both.
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  const explainDenied = () =>
    Alert.alert(
      "Notifications are off for Janus",
      env?.inLiveContainer
        ? "Inside LiveContainer, turn on “Fix Local Notifications” in Janus's LiveContainer settings, relaunch Janus, and allow notifications when asked. If you denied them before, allow them for LiveContainer in iOS Settings."
        : "Allow notifications for Janus in iOS Settings → Notifications.",
      [
        { text: "Not now", style: "cancel" },
        { text: "Open Settings", onPress: () => void Linking.openSettings() },
      ],
    );

  const setEnabled = async (on: boolean) => {
    if (!on) {
      setNotifyPrefs({ enabled: false });
      await setBadge(0);
      void syncBackgroundFetch(false);
      return;
    }
    const granted =
      (await getPermission()) === "granted" ||
      (await requestPermission()) === "granted";
    setPermission(granted ? "granted" : "denied");
    if (!granted) {
      explainDenied();
      return;
    }
    setNotifyPrefs({ enabled: true });
    void syncBackgroundFetch(true);
  };

  const sendTest = async () => {
    setSending(true);
    try {
      const ok =
        (await getPermission()) === "granted" ||
        (await requestPermission()) === "granted";
      if (!ok) {
        explainDenied();
        return;
      }
      await postLocal(testContent());
      showToast({
        message: env?.inLiveContainer
          ? "Sent — look for it under LiveContainer"
          : "Test notification sent",
        icon: "checkmark-circle",
        tone: "success",
      });
    } catch {
      showToast({
        message: "Couldn't send a test notification",
        icon: "alert-circle-outline",
        tone: "warning",
      });
    } finally {
      setSending(false);
    }
  };

  const denied = prefs.enabled && permission === "denied";
  const bgOff =
    env?.backgroundRefresh === "denied" ||
    env?.backgroundRefresh === "restricted";

  return (
    <SettingsPageLayout title="Notifications" navigation={navigation}>
      <SettingsGroup
        first
        footer="Janus checks your inbox itself: every couple of minutes while it's open, and in the background when iOS allows (usually a few times a day). Your accounts never leave this phone."
      >
        <ToggleRow
          label="Notifications"
          hint="Replies, mentions and messages"
          value={prefs.enabled}
          onChange={(v) => void setEnabled(v)}
          icon="notifications-outline"
          testID="notify-master"
        />
      </SettingsGroup>

      {denied ? (
        <Banner
          tone="warning"
          title="iOS is blocking notifications"
          message="Janus will keep the in-app badge and summaries, but can't alert you."
          primaryAction={{ label: "How to fix", onPress: explainDenied }}
          testID="notify-denied"
        />
      ) : null}

      {env?.inLiveContainer ? (
        <Banner
          tone={env.fixLocalNotifications === "off" ? "warning" : "info"}
          icon="cube-outline"
          title="Running in LiveContainer"
          message={liveContainerMessage(env)}
          testID="notify-livecontainer"
        />
      ) : env && prefs.enabled && bgOff ? (
        <Banner
          tone="warning"
          title="Background App Refresh is off"
          message="Janus can only check while it's open. Turn on Background App Refresh for Janus in iOS Settings → General."
          primaryAction={{
            label: "Open Settings",
            onPress: () => void Linking.openSettings(),
          }}
          testID="notify-bg-off"
        />
      ) : null}

      {accounts.length === 0 ? (
        <SettingsGroup
          header="Accounts"
          footer="Sign in to an account to be notified about its replies and messages."
        >
          <ActionRow
            title="No signed-in accounts"
            icon="person-outline"
            disabled
            onPress={() => {}}
          />
        </SettingsGroup>
      ) : (
        accounts.map((a, i) => {
          const p = accountPrefs(prefs, a.account.id);
          const id = a.account.id;
          return (
            <SettingsGroup
              key={id}
              header={accountLabel(a)}
              footer={
                !prefs.enabled && i === accounts.length - 1
                  ? "With notifications off, these still choose what the banners and the summary below tell you about."
                  : a.source === "reddit" && idleReddit.length > 0
                    ? `Only the Reddit account you're browsing as is checked. ${idleReddit
                        .map((r) => `u/${r.username}`)
                        .join(
                          ", ",
                        )} won't notify until you switch to ${idleReddit.length === 1 ? "it" : "one of them"}.`
                    : undefined
              }
            >
              <ToggleRow
                label="Replies"
                value={p.replies}
                onChange={(v) => setAccountPrefs(id, { replies: v })}
                icon="chatbubble-ellipses-outline"
                testID={`notify-${id}-replies`}
              />
              <ToggleRow
                label="Mentions"
                value={p.mentions}
                onChange={(v) => setAccountPrefs(id, { mentions: v })}
                icon="at-outline"
                testID={`notify-${id}-mentions`}
              />
              <ToggleRow
                label="Messages"
                value={p.messages}
                onChange={(v) => setAccountPrefs(id, { messages: v })}
                icon="mail-outline"
                testID={`notify-${id}-messages`}
              />
            </SettingsGroup>
          );
        })
      )}

      <SettingsGroup
        header="Privacy"
        footer={
          prefs.enabled
            ? "What a notification shows on the lock screen and in Notification Center."
            : "What a notification shows on the lock screen. Turn on Notifications to change it."
        }
      >
        <PickerRow
          label="Show in notifications"
          value={prefs.content}
          options={NOTIFY_CONTENT_OPTIONS}
          onChange={(v) => setNotifyPrefs({ content: v })}
          disabled={!prefs.enabled}
          icon="eye-outline"
          testID="notify-content"
        />
      </SettingsGroup>

      <SettingsGroup
        header="Quiet hours"
        footer={
          prefs.quietHours.enabled && quietStart === quietEnd
            ? "From and Until are the same hour, so there are no quiet hours. Pick two different ones."
            : "During quiet hours notifications still arrive, silently, in Notification Center."
        }
      >
        <ToggleRow
          label="Quiet hours"
          value={prefs.quietHours.enabled}
          onChange={(v) =>
            setNotifyPrefs({ quietHours: { ...prefs.quietHours, enabled: v } })
          }
          icon="moon-outline"
          disabled={!prefs.enabled}
          testID="notify-quiet"
        />
        {prefs.quietHours.enabled ? (
          <>
            <PickerRow
              label="From"
              value={quietStart}
              disabled={!prefs.enabled}
              options={HOURS}
              onChange={(v) =>
                setNotifyPrefs({
                  quietHours: { ...prefs.quietHours, start: Number(v) },
                })
              }
              testID="notify-quiet-start"
            />
            <PickerRow
              label="Until"
              value={quietEnd}
              disabled={!prefs.enabled}
              options={HOURS}
              onChange={(v) =>
                setNotifyPrefs({
                  quietHours: { ...prefs.quietHours, end: Number(v) },
                })
              }
              testID="notify-quiet-end"
            />
          </>
        ) : null}
      </SettingsGroup>

      <SettingsGroup header="While Janus is open">
        <ToggleRow
          label="New-item banners"
          hint="A short banner when something new arrives"
          value={prefs.inAppBanners}
          onChange={(v) => setNotifyPrefs({ inAppBanners: v })}
          icon="chatbox-outline"
          testID="notify-banners"
        />
        <ToggleRow
          label="While you were away summary"
          hint="After 30 minutes or more, at the top of your feed"
          value={prefs.digest}
          onChange={(v) => setNotifyPrefs({ digest: v })}
          icon="albums-outline"
          testID="notify-digest"
        />
      </SettingsGroup>

      <SettingsGroup
        footer={
          lastRun
            ? `Last background check: ${ago(lastRun.at)}, ${BG_RESULT[lastRun.result] ?? lastRun.result}.`
            : "No background check has run yet. iOS decides when; opening Janus regularly helps."
        }
      >
        <ActionRow
          title="Send test notification"
          icon="paper-plane-outline"
          onPress={() => void sendTest()}
          loading={sending}
          testID="notify-test"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}

import React, { useState } from "react";
import { Alert } from "react-native";

import type { AccountRef, SourceAdapter } from "../../../core/adapter";
import { useAdapters } from "../../AdapterContext";
import { useSettings } from "../../SettingsContext";
import { sourceIcon } from "../../sourceLook";
import { sourceName } from "../../../core/ids";
import { useTheme } from "../../theme";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { ActionRow, ToggleRow } from "../../components/SettingRows";
import { ActionSheet, type ActionItem } from "../../components/ActionSheet";
import { Banner } from "../../components/Banner";
import { showToast } from "../../components/Toast";
import { openExternal } from "../../links";
import {
  REDDIT_PASSWORD_URL,
  restrictionLabel,
  restrictionNotice,
} from "../../accountRestriction";
import { normalizeInstance } from "../../../sources/lemmy/LemmyInstance";
import {
  validateLemmyInstance,
  type RedditAccountEntry,
} from "../../../app/AccountManager";
import { outboxCountFor } from "../../../app/outbox";
import { useRedditSwitch } from "../../useRedditSwitch";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

/** "u/alice", "alice@lemmy.world" or "alice on Hacker News". */
export function accountHandle(a: AccountRef): string {
  if (a.source === "reddit") return `u/${a.username}`;
  return a.source === "hn"
    ? `${a.username} on ${sourceName(a.source)}`
    : `${a.username}@${a.instance}`;
}

interface Menu {
  title: string;
  items: ActionItem[];
}

/**
 * Accounts & Instances (S10) — one merged list: every Reddit account on the
 * device (one active; switch / sign in again / remove), then one row per
 * Lemmy instance you browse (signed in or guest). Tapping a row opens its
 * actions; "Add Lemmy instance…" validates the server before saving it (S9).
 * Hacker News is whether you want it, and an account to vote and reply with.
 */
export function AccountsPage({ navigation }: SettingsPageProps) {
  const t = useTheme();
  const {
    manager,
    redditAccounts,
    lemmyAdapters,
    requestLogin,
    addLemmyAccount,
    bumpAccountVersion,
  } = useAdapters();
  const { settings, set } = useSettings();
  const { switchTo, busy: switching } = useRedditSwitch();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [adding, setAdding] = useState(false);
  // The account in use can't vote or post: that comes before its row.
  const limited = redditAccounts.find((r) => r.active && r.restriction);

  /** What signing out throws away that you may not expect. */
  const queuedLine = (id: string): string | null => {
    const n = outboxCountFor(id);
    return n > 0
      ? `${n} queued ${n === 1 ? "action" : "actions"} for it will be discarded.`
      : null;
  };

  const logout = (account: AccountRef) => {
    const lines = [
      account.source === "hn"
        ? "You can still read everything there."
        : `${account.instance} stays in your list, and you read it as a guest.`,
      queuedLine(account.id),
    ];
    Alert.alert(
      `Sign out of ${accountHandle(account)}?`,
      lines.filter(Boolean).join(" "),
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign out",
          style: "destructive",
          onPress: async () => {
            try {
              await manager.logout(account);
              showToast({ message: `Signed out of ${accountHandle(account)}` });
            } catch {
              Alert.alert("Couldn't sign out", "Please try again.");
            } finally {
              bumpAccountVersion();
            }
          },
        },
      ],
    );
  };

  const removeInstance = (a: SourceAdapter) => {
    const signedIn = !a.account.isGuest;
    Alert.alert(
      `Remove ${a.instance}?`,
      signedIn
        ? `You'll be signed out of ${accountHandle(a.account)}, and its posts leave your feeds. You can add it again any time.`
        : "Its posts leave your feeds. You can add it again any time.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: async () => {
            try {
              if (signedIn) await manager.logout(a.account);
              await manager.removeBrowseInstance(a.instance);
              showToast({ message: `Removed ${a.instance}` });
            } catch (e) {
              Alert.alert(
                "Couldn't remove instance",
                e instanceof Error ? e.message : "Please try again.",
              );
            } finally {
              bumpAccountVersion();
            }
          },
        },
      ],
    );
  };

  const addInstance = async (raw: string) => {
    const instance = normalizeInstance(raw);
    if (!instance) return;
    if (lemmyAdapters.some((a) => a.instance.toLowerCase() === instance)) {
      Alert.alert("Already added", `${instance} is already in your list.`);
      return;
    }
    setAdding(true);
    try {
      const check = await validateLemmyInstance(instance);
      if (!check.ok) {
        Alert.alert("Couldn't add instance", check.error);
        return;
      }
      await manager.addBrowseInstance(check.instance);
      bumpAccountVersion();
      showToast({
        message: `Added ${check.name ? `${check.name} (${check.instance})` : check.instance}`,
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
    } catch {
      Alert.alert("Couldn't add instance", "Please try again.");
    } finally {
      setAdding(false);
    }
  };

  const promptAddInstance = () =>
    Alert.prompt?.(
      "Add a Lemmy instance",
      "Enter the server's address, e.g. lemmy.world or hexbear.net.",
      (raw) => void addInstance(raw ?? ""),
      "plain-text",
      "",
      "url",
    );

  /**
   * Remove a Reddit account from this device. Removing the active one
   * switches to the next healthy account (if any) — say so.
   */
  const removeReddit = (r: RedditAccountEntry) => {
    const queued = queuedLine(r.id);
    const next = redditAccounts.find((o) => o.id !== r.id && !o.needsSignIn);
    const lines = [
      `Janus forgets u/${r.username}'s session and cached feeds on this device.`,
    ];
    if (queued) lines.push(queued);
    if (r.active && next) lines.push(`You'll switch to u/${next.username}.`);
    Alert.alert(`Remove u/${r.username}?`, lines.join(" "), [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          try {
            const { wasActive } = await manager.removeReddit(r.id);
            bumpAccountVersion();
            showToast({ message: `Removed u/${r.username}` });
            if (wasActive && next) await switchTo(next.username);
          } catch {
            Alert.alert("Couldn't remove the account", "Please try again.");
            bumpAccountVersion();
          }
        },
      },
    ]);
  };

  const openReddit = (r: RedditAccountEntry) => {
    const items: ActionItem[] = [];
    if (r.restriction?.kind === "locked")
      items.push({
        label: "Reset password on reddit.com",
        icon: "key-outline",
        subtitle: "Reddit unlocks the account when you do",
        onPress: () => void openExternal(REDDIT_PASSWORD_URL),
      });
    if (r.needsSignIn)
      items.push({
        label: "Sign in again",
        icon: "log-in-outline",
        subtitle: "Its session expired",
        onPress: () => requestLogin("reddit"),
      });
    else if (!r.active)
      items.push({
        label: `Switch to u/${r.username}`,
        icon: "swap-horizontal",
        subtitle: "Browse, vote and post as this account",
        disabled: switching,
        onPress: () => void switchTo(r.username),
      });
    items.push({
      label: "Remove from this device",
      icon: "trash-outline",
      destructive: true,
      onPress: () => removeReddit(r),
    });
    setMenu({ title: `u/${r.username}`, items });
  };

  const makeHome = async (a: SourceAdapter) => {
    try {
      // The old home stays as a browse instance — nothing leaves your feeds.
      await manager.setHomeInstance(a.instance, { previous: "keep" });
      showToast({
        message: `${a.instance} is now your home instance`,
        icon: "home-outline",
        tone: "success",
      });
    } catch {
      Alert.alert("Couldn't change your home instance", "Please try again.");
    } finally {
      bumpAccountVersion();
    }
  };

  const openLemmy = (a: SourceAdapter) => {
    const isHome = a.instance.toLowerCase() === manager.defaultLemmy;
    const items: ActionItem[] = a.account.isGuest
      ? [
          {
            label: "Sign in",
            icon: "log-in-outline",
            onPress: () => requestLogin("lemmy", a.instance),
          },
        ]
      : [
          {
            label: `Sign out ${a.account.username}`,
            icon: "log-out-outline",
            onPress: () => logout(a.account),
          },
        ];
    const lapsed = manager.lapsedLemmy(a.instance);
    if (lapsed)
      items.push({
        label: `Forget ${lapsed.username}`,
        icon: "person-remove-outline",
        subtitle: "Its session ended. You keep browsing as a guest",
        onPress: () =>
          void manager
            .forgetLapsedLemmy(a.instance)
            .finally(bumpAccountVersion),
      });
    if (!isHome)
      items.push({
        label: "Make home instance",
        icon: "home-outline",
        subtitle: "Your default Lemmy feed and where a guest reads from",
        onPress: () => void makeHome(a),
      });
    items.push({
      label: "Remove instance",
      icon: "trash-outline",
      destructive: true,
      disabled: isHome,
      subtitle: isHome
        ? "Your home instance is always available"
        : a.account.isGuest
          ? undefined
          : "Signs you out first",
      onPress: () => removeInstance(a),
    });
    setMenu({ title: a.instance, items });
  };

  const hn = manager.hn();
  const hnLapsed = hn && manager.lapsedOn(hn);
  const hnGuest = !hn || hn.account.isGuest;
  const openHn = () => {
    if (hnGuest && !hnLapsed) {
      requestLogin("hn");
      return;
    }
    const items: ActionItem[] = hnGuest
      ? [
          {
            label: "Sign in again",
            icon: "log-in-outline",
            subtitle: "Its session ended",
            onPress: () => requestLogin("hn"),
          },
          {
            label: `Forget ${hnLapsed!.username}`,
            icon: "person-remove-outline",
            subtitle: "You keep reading as a guest",
            onPress: () =>
              void manager.forgetLapsed(hnLapsed).finally(bumpAccountVersion),
          },
        ]
      : [
          {
            label: "View profile",
            icon: "person-circle-outline",
            onPress: () =>
              navigation.navigate("Profile", {
                userId: hn.account.id,
                source: "hn",
                handle: hn.account.username,
              }),
          },
          {
            label: `Sign out ${hn.account.username}`,
            icon: "log-out-outline",
            onPress: () => logout(hn.account),
          },
        ];
    setMenu({ title: sourceName("hn"), items });
  };

  return (
    <SettingsPageLayout
      title="Accounts & Instances"
      navigation={navigation}
      testID="settings-accounts-page"
    >
      {limited?.restriction ? (
        <Banner
          tone="warning"
          {...restrictionNotice(limited.restriction, limited.username)}
          primaryAction={
            limited.restriction.kind === "locked"
              ? {
                  label: "Reset password",
                  onPress: () => void openExternal(REDDIT_PASSWORD_URL),
                }
              : undefined
          }
          testID="account-restricted"
        />
      ) : null}
      <SettingsGroup
        header="Reddit"
        first
        footer={
          redditAccounts.length > 1
            ? "Janus browses Reddit as one account at a time — the checked one. Switching changes it everywhere: feeds, inbox, voting and posting. Notifications and queued actions only go through the active account."
            : undefined
        }
      >
        {redditAccounts.length === 0 ? (
          <ListRow
            icon="logo-reddit"
            iconTint={t.colors.reddit}
            title="Reddit"
            value="Sign in"
            accessory="chevron"
            accessibilityLabel="Add a Reddit account"
            onPress={() => requestLogin("reddit")}
            testID="account-reddit"
          />
        ) : (
          redditAccounts.map((r) => (
            <ListRow
              key={r.id}
              icon="logo-reddit"
              iconTint={t.colors.reddit}
              title={`u/${r.username}`}
              subtitle={
                r.needsSignIn
                  ? "Session expired — sign in again"
                  : r.restriction
                    ? restrictionLabel(r.restriction)
                    : r.active
                      ? "Active"
                      : undefined
              }
              accessory={r.active ? "check" : undefined}
              selected={r.active}
              accessibilityLabel={`Reddit, u/${r.username}${
                r.active ? ", active" : ""
              }${r.needsSignIn ? ", session expired" : ""}${
                r.restriction ? `, ${restrictionLabel(r.restriction)}` : ""
              }`}
              hint="Opens account actions"
              onPress={() => openReddit(r)}
              testID={`account-reddit-${r.username}`}
            />
          ))
        )}
        {redditAccounts.length > 0 ? (
          <ActionRow
            title="Add Reddit account…"
            icon="person-add-outline"
            accessibilityLabel="Add another Reddit account"
            onPress={() => requestLogin("reddit")}
            testID="add-reddit-account"
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        header="Lemmy"
        footer="Browse any instance as a guest, or sign in to one account per instance. Your feeds mix every instance listed here; your home instance is always included."
      >
        {lemmyAdapters.map((a) => {
          const lapsed = manager.lapsedLemmy(a.instance)?.username;
          return (
            <ListRow
              key={a.instance}
              icon="planet-outline"
              iconTint={t.colors.lemmy}
              title={a.instance}
              subtitle={
                lapsed
                  ? "Session expired — sign in again"
                  : a.instance.toLowerCase() === manager.defaultLemmy
                    ? "Home instance"
                    : undefined
              }
              value={
                lapsed ?? (a.account.isGuest ? "Guest" : a.account.username)
              }
              accessibilityLabel={`${a.instance}, ${
                lapsed
                  ? `${lapsed}, session expired`
                  : a.account.isGuest
                    ? "guest"
                    : `signed in as ${a.account.username}`
              }`}
              hint="Opens instance actions"
              onPress={() => openLemmy(a)}
              testID={`instance-${a.instance}`}
            />
          );
        })}
        <ActionRow
          title="Add Lemmy instance…"
          icon="add-circle-outline"
          loading={adding}
          accessibilityLabel="Add a Lemmy instance to browse"
          onPress={promptAddInstance}
          testID="add-instance"
        />
        <ActionRow
          title="Sign in to Lemmy…"
          icon="log-in-outline"
          accessibilityLabel="Add a Lemmy account"
          onPress={addLemmyAccount}
          testID="add-lemmy-account"
        />
      </SettingsGroup>

      <SettingsGroup
        header="Hacker News"
        footer="Reading needs no account. Sign in to upvote and reply. Finding discussions sends the address of each link post you open to Hacker News' search, hn.algolia.com. NSFW posts are left out."
      >
        <ToggleRow
          label="Hacker News"
          hint="In the community drawer and in search"
          icon={sourceIcon("hn")}
          iconTint={t.colors.hn}
          value={settings.hackerNews}
          onChange={(v) => set({ hackerNews: v })}
          testID="settings-hacker-news"
        />
        {hn && (settings.hackerNews || !hnGuest || hnLapsed) ? (
          <ListRow
            icon="person-circle-outline"
            title="Account"
            subtitle={hnLapsed ? "Session expired — sign in again" : undefined}
            value={
              hnLapsed?.username ?? (hnGuest ? "Sign in" : hn.account.username)
            }
            accessory="chevron"
            accessibilityLabel={
              hnLapsed
                ? `Hacker News account, ${hnLapsed.username}, session expired`
                : hnGuest
                  ? "Sign in to Hacker News"
                  : `Hacker News account, signed in as ${hn.account.username}`
            }
            hint={hnGuest && !hnLapsed ? undefined : "Opens account actions"}
            onPress={openHn}
            testID="account-hn"
          />
        ) : null}
        <ToggleRow
          label="Show in the All feed"
          hint="Mixes its front page into All and Subscribed"
          value={settings.hackerNews && settings.hackerNewsInAll}
          disabled={!settings.hackerNews}
          onChange={(v) => set({ hackerNewsInAll: v })}
          testID="settings-hacker-news-all"
        />
        <ToggleRow
          label="Find discussions of links"
          hint="Says under a link post when Hacker News talked about it"
          value={settings.hackerNews && settings.hackerNewsLookup}
          disabled={!settings.hackerNews}
          onChange={(v) => set({ hackerNewsLookup: v })}
          testID="settings-hacker-news-lookup"
        />
      </SettingsGroup>

      <ActionSheet
        visible={!!menu}
        title={menu?.title}
        items={menu?.items ?? []}
        onClose={() => setMenu(null)}
      />
    </SettingsPageLayout>
  );
}

import React, { useState } from "react";
import { Alert } from "react-native";

import type { AccountRef, SourceAdapter } from "../../../core/adapter";
import { useAdapters } from "../../AdapterContext";
import { useTheme } from "../../theme";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { ActionRow } from "../../components/SettingRows";
import { ActionSheet, type ActionItem } from "../../components/ActionSheet";
import { showToast } from "../../components/Toast";
import { normalizeInstance } from "../../../sources/lemmy/LemmyInstance";
import RedditCookies from "../../../sources/reddit/RedditCookies";
import { validateLemmyInstance } from "../../../app/AccountManager";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

/** "u/alice" (Reddit) or "alice@lemmy.world" (Lemmy). */
export function accountHandle(a: AccountRef): string {
  return a.source === "reddit"
    ? `u/${a.username}`
    : `${a.username}@${a.instance}`;
}

interface Menu {
  title: string;
  items: ActionItem[];
}

/**
 * Accounts & Instances (S10) — one merged list: the Reddit identity, then one
 * row per Lemmy instance you browse (signed in or guest). Tapping a row opens
 * its actions (sign in / log out / remove instance); "Add Lemmy instance…"
 * validates the server before saving it (S9).
 */
export function AccountsPage({ navigation }: SettingsPageProps) {
  const t = useTheme();
  const {
    manager,
    adapters,
    lemmyAdapters,
    requestLogin,
    bumpAccountVersion,
    changeLemmyInstance,
  } = useAdapters();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [adding, setAdding] = useState(false);
  const reddit = adapters.reddit;

  const logout = (account: AccountRef) => {
    Alert.alert("Log out", `Sign out of ${accountHandle(account)}?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Log out",
        style: "destructive",
        onPress: async () => {
          try {
            await manager.logout(account);
            if (account.source === "reddit")
              await RedditCookies.clearSessionCookies();
            showToast({ message: `Signed out of ${accountHandle(account)}` });
          } catch {
            Alert.alert("Couldn't log out", "Please try again.");
          } finally {
            bumpAccountVersion();
          }
        },
      },
    ]);
  };

  const signInLemmy = (instance: string) => {
    // The login modal signs into the focused instance; focus this one first.
    changeLemmyInstance(instance);
    requestLogin("lemmy");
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

  const openReddit = () => {
    if (reddit.account.isGuest) {
      requestLogin("reddit");
      return;
    }
    setMenu({
      title: accountHandle(reddit.account),
      items: [
        {
          label: "Log out",
          icon: "log-out-outline",
          destructive: true,
          onPress: () => logout(reddit.account),
        },
      ],
    });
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
            onPress: () => signInLemmy(a.instance),
          },
        ]
      : [
          {
            label: `Log out ${a.account.username}`,
            icon: "log-out-outline",
            onPress: () => logout(a.account),
          },
        ];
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

  return (
    <SettingsPageLayout
      title="Accounts & Instances"
      navigation={navigation}
      testID="settings-accounts-page"
    >
      <SettingsGroup header="Reddit" first>
        <ListRow
          icon="logo-reddit"
          iconTint={t.colors.reddit}
          title={
            reddit.account.isGuest ? "Reddit" : `u/${reddit.account.username}`
          }
          value={reddit.account.isGuest ? "Sign in" : undefined}
          accessory={reddit.account.isGuest ? "chevron" : undefined}
          accessibilityLabel={
            reddit.account.isGuest
              ? "Add a Reddit account"
              : `Reddit, signed in as ${reddit.account.username}`
          }
          hint={reddit.account.isGuest ? undefined : "Opens account actions"}
          onPress={openReddit}
          testID="account-reddit"
        />
      </SettingsGroup>

      <SettingsGroup
        header="Lemmy"
        footer="Browse any instance as a guest, or sign in to one account per instance. Your feeds mix every instance listed here; your home instance is always included."
      >
        {lemmyAdapters.map((a) => (
          <ListRow
            key={a.instance}
            icon="planet-outline"
            iconTint={t.colors.lemmy}
            title={a.instance}
            subtitle={
              a.instance.toLowerCase() === manager.defaultLemmy
                ? "Home instance"
                : undefined
            }
            value={a.account.isGuest ? "Guest" : a.account.username}
            accessibilityLabel={`${a.instance}, ${
              a.account.isGuest ? "guest" : `signed in as ${a.account.username}`
            }`}
            hint="Opens instance actions"
            onPress={() => openLemmy(a)}
            testID={`instance-${a.instance}`}
          />
        ))}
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
          onPress={() => requestLogin("lemmy")}
          testID="add-lemmy-account"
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

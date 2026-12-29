import React, { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Sheet } from "./Sheet";
import { ActionSheet } from "./ActionSheet";
import { ListRow } from "./ListRow";
import { SectionHeader } from "./SectionHeader";
import { SourcePill } from "./SourcePill";
import { JText } from "./JText";
import { useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useRedditSwitch } from "../useRedditSwitch";
import { sourceName, type SourceKind } from "../../core/ids";
import { sourceIcon } from "../sourceLook";

/**
 * Account switcher — opened from the drawer's account header. Lists every
 * Reddit account on the device (one is ACTIVE — iOS has one shared cookie
 * jar, so tapping another swaps the session: haptic + "Now browsing as
 * u/x"), every Lemmy account, lets you pick the **default Lemmy instance for
 * posting** (the "focused" adapter new posts/searches go through), and adds
 * accounts (Reddit or Lemmy — chosen in a follow-up sheet).
 *
 * It no longer changes the feed's source scope: that lives in the drawer under
 * FEEDS (one control, always visible — D16).
 *
 * Built on the shared {@link Sheet} (drag to dismiss, scrim token, VoiceOver
 * modal). `onAddAccount` fires after both sheets have closed, so it may present
 * a login modal.
 */
export function QuickSwitchSheet({
  visible,
  onClose,
  onAddAccount,
  onOpenSettings,
}: {
  visible: boolean;
  onClose: () => void;
  /** `instance`: the Lemmy server to sign in to, when a row names one. */
  onAddAccount: (source: SourceKind, instance?: string) => void;
  /** Optional Settings row at the bottom. */
  onOpenSettings?: () => void;
}) {
  const t = useTheme();
  const {
    manager,
    redditAccounts,
    lemmyAdapters,
    lemmyInstance,
    changeLemmyInstance,
  } = useAdapters();
  const { switchTo } = useRedditSwitch();
  const [chooserOpen, setChooserOpen] = useState(false);
  // Work to run once this sheet has fully slid away (a second sheet / screen).
  const after = useRef<(() => void) | null>(null);

  const lemmyAccounts = lemmyAdapters.filter((a) => !a.account.isGuest);
  const lapsed = lemmyAdapters.flatMap(
    (a) => manager.lapsedLemmy(a.instance) ?? [],
  );

  const hn = manager.hn();
  const hnLapsed = hn && manager.lapsedOn(hn);
  const hnUser = hnLapsed?.username ?? hn?.account.username;

  const closeThen = (fn: () => void) => {
    after.current = fn;
    onClose();
  };

  return (
    <>
      <Sheet
        visible={visible}
        onClose={onClose}
        title="Accounts"
        accessibilityLabel="Accounts"
        testID="quick-switch"
        onDismissed={() => {
          const run = after.current;
          after.current = null;
          run?.();
        }}
      >
        <SectionHeader title="Reddit" first />
        {redditAccounts.length === 0 ? (
          <ListRow
            surface="none"
            icon="logo-reddit"
            iconTint={t.colors.redditText}
            title="Sign in to Reddit"
            subtitle="Browsing Reddit as a guest"
            accessory="chevron"
            onPress={() => closeThen(() => onAddAccount("reddit"))}
          />
        ) : (
          redditAccounts.map((r) => (
            <ListRow
              key={r.id}
              surface="none"
              role="radio"
              icon="logo-reddit"
              iconTint={t.colors.redditText}
              title={`u/${r.username}`}
              subtitle={
                r.needsSignIn
                  ? "Session expired — tap to sign in again"
                  : r.active
                    ? "Browsing as"
                    : undefined
              }
              accessory="check"
              selected={r.active}
              haptic={false}
              accessibilityLabel={`u/${r.username}, Reddit${
                r.needsSignIn ? ", session expired" : ""
              }`}
              hint={
                r.active
                  ? undefined
                  : r.needsSignIn
                    ? "Opens Reddit sign-in"
                    : "Switches Janus to this account"
              }
              onPress={
                r.active
                  ? undefined
                  : () =>
                      closeThen(() =>
                        r.needsSignIn
                          ? onAddAccount("reddit")
                          : void switchTo(r.username),
                      )
              }
              testID={`reddit-account-${r.username}`}
            />
          ))
        )}
        {redditAccounts.length > 1 ? (
          <View style={{ paddingHorizontal: t.spacing.lg }}>
            <JText variant="small" tone="tertiary">
              Janus uses one Reddit account at a time. Notifications and queued
              actions follow the one you&apos;re browsing as.
            </JText>
          </View>
        ) : null}

        <SectionHeader title="Lemmy" />
        {lemmyAccounts.map((a) => (
          <ListRow
            key={a.account.id}
            surface="none"
            icon="planet"
            iconTint={t.colors.lemmyText}
            title={a.account.username}
            accessibilityLabel={`${a.account.username} on ${a.instance}`}
            accessory={<SourcePill source="lemmy" instance={a.instance} />}
          />
        ))}
        {lapsed.map((a) => (
          <ListRow
            key={a.id}
            surface="none"
            icon="planet"
            iconTint={t.colors.lemmyText}
            title={a.username}
            subtitle="Session expired — tap to sign in again"
            accessibilityLabel={`${a.username} on ${a.instance}, session expired`}
            hint="Opens Lemmy sign-in"
            accessory={<SourcePill source="lemmy" instance={a.instance} />}
            // Not changeLemmyInstance: closing the login must leave the
            // posting default and the feeds as they were.
            onPress={() => closeThen(() => onAddAccount("lemmy", a.instance))}
            testID={`lemmy-lapsed-${a.instance}`}
          />
        ))}
        {lemmyAccounts.length + lapsed.length === 0 ? (
          <View style={{ paddingHorizontal: t.spacing.lg }}>
            <JText variant="small" tone="tertiary">
              No Lemmy account yet — you&apos;re browsing Lemmy as a guest.
            </JText>
          </View>
        ) : null}

        {hn && (hnLapsed || !hn.account.isGuest) ? (
          <>
            <SectionHeader title={sourceName("hn")} />
            <ListRow
              surface="none"
              icon={sourceIcon("hn")}
              iconTint={t.colors.hn}
              title={hnUser ?? ""}
              subtitle={
                hnLapsed ? "Session expired — tap to sign in again" : undefined
              }
              accessibilityLabel={`${hnUser} on Hacker News${
                hnLapsed ? ", session expired" : ""
              }`}
              hint={hnLapsed ? "Opens Hacker News sign-in" : undefined}
              onPress={
                hnLapsed ? () => closeThen(() => onAddAccount("hn")) : undefined
              }
              testID="hn-account"
            />
          </>
        ) : null}

        {lemmyAdapters.length > 0 ? (
          <>
            <SectionHeader title="Default instance for posting" />
            {lemmyAdapters.map((a) => {
              const focused = a.instance === lemmyInstance;
              return (
                <ListRow
                  key={a.instance}
                  surface="none"
                  role="radio"
                  icon="planet"
                  iconTint={t.colors.lemmyText}
                  title={a.instance}
                  subtitle={a.account.isGuest ? "Guest" : a.account.username}
                  accessory="check"
                  selected={focused}
                  haptic="selection"
                  onPress={() =>
                    closeThen(() => changeLemmyInstance(a.instance))
                  }
                />
              );
            })}
            <View
              style={{
                paddingHorizontal: t.spacing.lg,
                paddingTop: t.spacing.xs,
              }}
            >
              <JText variant="small" tone="tertiary">
                New Lemmy posts and community searches start from this instance.
                Your feeds always include every account.
              </JText>
            </View>
          </>
        ) : null}

        <View
          style={[
            styles.divider,
            { backgroundColor: t.colors.border, marginTop: t.spacing.md },
          ]}
        />
        <ListRow
          surface="none"
          icon="person-add-outline"
          iconTint={t.colors.accentText}
          title="Add account"
          onPress={() => closeThen(() => setChooserOpen(true))}
        />
        {onOpenSettings ? (
          <ListRow
            surface="none"
            icon="settings-outline"
            title="Settings"
            accessory="chevron"
            onPress={() => closeThen(onOpenSettings)}
          />
        ) : null}
      </Sheet>

      <ActionSheet
        visible={chooserOpen}
        title="Add an account"
        onClose={() => setChooserOpen(false)}
        items={[
          {
            label: "Reddit",
            icon: "logo-reddit",
            subtitle:
              redditAccounts.length === 0
                ? "Sign in with your Reddit account"
                : "Add another account — switch between them any time",
            onPress: () => onAddAccount("reddit"),
          },
          {
            label: "Lemmy",
            icon: "planet",
            subtitle: "Any instance — add as many as you like",
            onPress: () => onAddAccount("lemmy"),
          },
          ...(hn?.account.isGuest
            ? [
                {
                  label: sourceName("hn"),
                  icon: sourceIcon("hn"),
                  subtitle: "To upvote and reply there",
                  onPress: () => onAddAccount("hn"),
                },
              ]
            : []),
        ]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  divider: { height: StyleSheet.hairlineWidth },
});

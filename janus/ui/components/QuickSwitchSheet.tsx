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

/**
 * Account switcher — opened from the drawer's account header. Janus runs one
 * Reddit account alongside any number of Lemmy accounts at once, so this lists
 * every signed-in identity, lets you pick the **default Lemmy instance for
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
  onAddAccount: (source: "reddit" | "lemmy") => void;
  /** Optional Settings row at the bottom. */
  onOpenSettings?: () => void;
}) {
  const t = useTheme();
  const { manager, lemmyAdapters, lemmyInstance, changeLemmyInstance } =
    useAdapters();
  const [chooserOpen, setChooserOpen] = useState(false);
  // Work to run once this sheet has fully slid away (a second sheet / screen).
  const after = useRef<(() => void) | null>(null);

  const reddit = manager.reddit().account;
  const lemmyAccounts = lemmyAdapters.filter((a) => !a.account.isGuest);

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
        <SectionHeader title="Signed in" first />
        {reddit.isGuest ? (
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
          <ListRow
            surface="none"
            icon="logo-reddit"
            iconTint={t.colors.redditText}
            title={reddit.username}
            accessibilityLabel={`${reddit.username}, Reddit`}
            accessory={
              <SourcePill source="reddit" instance={reddit.instance} />
            }
          />
        )}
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
        {lemmyAccounts.length === 0 ? (
          <View style={{ paddingHorizontal: t.spacing.lg }}>
            <JText variant="small" tone="tertiary">
              No Lemmy account yet — you&apos;re browsing Lemmy as a guest.
            </JText>
          </View>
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
            subtitle: reddit.isGuest
              ? "Sign in with your Reddit account"
              : "Replaces the signed-in Reddit account",
            onPress: () => onAddAccount("reddit"),
          },
          {
            label: "Lemmy",
            icon: "planet",
            subtitle: "Any instance — add as many as you like",
            onPress: () => onAddAccount("lemmy"),
          },
        ]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  divider: { height: StyleSheet.hairlineWidth },
});

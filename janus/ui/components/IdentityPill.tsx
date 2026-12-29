/**
 * IdentityPill — "which account am I writing as?" (W6). A 20pt avatar, the
 * username, and `· instance`, tinted by source. Shown in every composer: the
 * comment composer ("as you@lemmy.world"), ComposeScreen's "Posting as" row,
 * and the DM thread.
 *
 * API:
 *   <IdentityPill
 *     account: AccountRef            // adapterForEntity(x).account
 *     prefix?: string                // e.g. "as" → "as alice · lemmy.world"
 *     onPress?: () => void           // makes it a button (switch account)
 *     size?: "sm" | "md"             // sm = 20pt avatar (default), md = 24pt
 *     testID?
 *   />
 *
 * A guest account renders "Not signed in · instance" in the danger tone, since
 * a write through it will fail.
 */
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { ensureContrast, useTheme, withAlpha } from "../theme";
import { isHttpUrl } from "../links";
import { JText } from "./JText";
import type { AccountRef } from "../../core/adapter";
import { originName } from "../../core/ids";

export function identityLabel(account: AccountRef): string {
  const instance = account.instance.replace(/^www\./, "");
  if (account.isGuest) return `Not signed in · ${instance}`;
  return account.source === "reddit"
    ? `u/${account.username}`
    : `${account.username} · ${originName({ ...account, instance })}`;
}

export function IdentityPill({
  account,
  prefix,
  onPress,
  size = "sm",
  testID,
}: {
  account: AccountRef;
  prefix?: string;
  onPress?: () => void;
  size?: "sm" | "md";
  testID?: string;
}) {
  const t = useTheme();
  const brand = t.colors[account.source];
  const ink = ensureContrast(brand, [t.colors.bgElevated, t.colors.card]);
  const dim = size === "md" ? 24 : 20;
  const label = identityLabel(account);
  const spoken = `${prefix ? `${prefix} ` : ""}${
    account.isGuest
      ? `not signed in on ${account.instance}`
      : account.source === "reddit"
        ? `u/${account.username} on Reddit`
        : `${account.username} on ${originName(account)}`
  }`;

  const body = (
    <View
      style={[
        styles.pill,
        {
          borderRadius: t.radius.pill,
          backgroundColor: withAlpha(brand, 0.1),
          borderColor: withAlpha(brand, 0.45),
          paddingRight: t.spacing.sm,
        },
      ]}
    >
      {isHttpUrl(account.avatarUrl) ? (
        <Image
          source={{ uri: account.avatarUrl }}
          style={{ width: dim, height: dim, borderRadius: dim / 2 }}
          contentFit="cover"
          accessible={false}
        />
      ) : (
        <View
          style={[
            styles.fallback,
            {
              width: dim,
              height: dim,
              borderRadius: dim / 2,
              backgroundColor: withAlpha(brand, 0.2),
            },
          ]}
        >
          <Ionicons
            name={account.source === "reddit" ? "logo-reddit" : "person"}
            size={dim * 0.6}
            color={ink}
          />
        </View>
      )}
      <JText
        variant="small"
        numberOfLines={1}
        style={[
          styles.text,
          { color: account.isGuest ? t.colors.danger : t.colors.text },
        ]}
      >
        {prefix ? (
          <JText variant="small" tone="tertiary">
            {prefix}{" "}
          </JText>
        ) : null}
        {label}
      </JText>
      {onPress ? (
        <Ionicons
          name="chevron-down"
          size={t.iconSize.xs}
          color={t.colors.textTertiary}
          style={{ marginLeft: 2 }}
        />
      ) : null}
    </View>
  );

  if (!onPress)
    return (
      <View
        accessible
        accessibilityLabel={spoken}
        testID={testID}
        style={styles.wrap}
      >
        {body}
      </View>
    );
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityHint="Choose which account to use"
      hitSlop={8}
      testID={testID}
      style={styles.wrap}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "flex-start", maxWidth: "100%" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    padding: 2,
    gap: 6,
  },
  fallback: { alignItems: "center", justifyContent: "center" },
  text: { flexShrink: 1 },
});

import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import { SourcePill } from "../../components/SourcePill";
import type { IoniconName } from "../../components/IconButton";
import { compactNumber, compactQuantity, spokenCount } from "../../format";
import { isHttpUrl } from "../../links";
import { radius, spacing, useTheme } from "../../theme";
import { sourceName, type SourceKind } from "../../../core/ids";
import type { Community, User } from "../../../core/model";

/**
 * What a user row's count is. Lemmy's is posts. Reddit's is post karma
 * when comment karma comes alongside (the JSON route), and the account's
 * whole karma when it doesn't (the app API's search gives one total).
 * Hacker News only has the one.
 */
export function scoreNoun(u: Pick<User, "source" | "commentScore">): string {
  if (u.source === "lemmy") return "posts";
  return u.commentScore === undefined ? "karma" : "post karma";
}

/** A community or person found by search: picture, name, one line about it. */
function HitRow({
  picture,
  fallback,
  handle,
  detail,
  origin,
  label,
  hint,
  onPress,
}: {
  picture?: string;
  fallback: IoniconName;
  handle: string;
  detail?: string;
  /** Shown when results mix networks. */
  origin?: { source: SourceKind; instance: string };
  label: string;
  hint: string;
  onPress: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}${
        origin ? `, ${sourceName(origin.source)}` : ""
      }`}
      accessibilityHint={hint}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? t.colors.cardPressed : "transparent" },
      ]}
    >
      {isHttpUrl(picture) ? (
        <Image
          source={{ uri: picture }}
          style={styles.picture}
          // Rows recycle: never the previous one's face on this name.
          recyclingKey={picture}
        />
      ) : (
        <View
          style={[
            styles.picture,
            styles.fallback,
            { backgroundColor: t.colors.cardPressed },
          ]}
        >
          <Ionicons
            name={fallback}
            size={18}
            color={t.colors.textTertiary}
            accessible={false}
          />
        </View>
      )}
      <View style={{ flex: 1, marginLeft: spacing.md }}>
        <View style={styles.nameRow}>
          <Text
            style={[t.type.label, styles.name, { color: t.colors.text }]}
            numberOfLines={1}
          >
            {handle}
          </Text>
          {origin ? (
            <SourcePill
              source={origin.source}
              instance={origin.instance}
              size="xs"
            />
          ) : null}
        </View>
        {detail ? (
          <Text
            style={[
              t.type.small,
              { color: t.colors.textTertiary, marginTop: 1 },
            ]}
            numberOfLines={1}
          >
            {detail}
          </Text>
        ) : null}
      </View>
      <Ionicons
        name="chevron-forward"
        size={t.iconSize.sm}
        color={t.colors.textTertiary}
      />
    </Pressable>
  );
}

export function CommunityHit({
  community: c,
  showSource,
  onPress,
}: {
  community: Community;
  showSource: boolean;
  onPress: () => void;
}) {
  // Nobody is a member of one of Hacker News' lists.
  const counted = c.source !== "hn";
  return (
    <HitRow
      picture={c.icon}
      fallback={counted ? "people" : "logo-hackernews"}
      handle={c.handle}
      detail={[
        counted && compactQuantity(c.subscriberCount, "member"),
        c.description?.text,
      ]
        .filter(Boolean)
        .join(" · ")}
      origin={showSource ? c : undefined}
      label={
        counted
          ? `${c.handle}, ${spokenCount(c.subscriberCount)} members`
          : c.handle
      }
      hint="Opens the community"
      onPress={onPress}
    />
  );
}

export function PersonHit({
  user: u,
  showSource,
  onPress,
}: {
  user: User;
  showSource: boolean;
  onPress: () => void;
}) {
  const scored = u.postScore !== undefined;
  return (
    <HitRow
      picture={u.avatar}
      fallback="person"
      handle={u.handle}
      detail={
        scored ? `${compactNumber(u.postScore!)} ${scoreNoun(u)}` : undefined
      }
      origin={showSource ? u : undefined}
      label={
        scored
          ? `${u.handle}, ${spokenCount(u.postScore!)} ${scoreNoun(u)}`
          : u.handle
      }
      hint="Opens the profile"
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
  },
  picture: { width: 38, height: 38, borderRadius: radius.pill },
  fallback: { alignItems: "center", justifyContent: "center" },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1 },
});

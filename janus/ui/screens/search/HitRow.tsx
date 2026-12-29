import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import { SourcePill } from "../../components/SourcePill";
import type { IoniconName } from "../../components/IconButton";
import { Markdown } from "../../components/Markdown";
import {
  compactNumber,
  compactQuantity,
  relativeTime,
  spokenCount,
  spokenQuantity,
  spokenRelativeTime,
} from "../../format";
import { isHttpUrl } from "../../links";
import { spokenExcerpt } from "../../spokenExcerpt";
import { radius, spacing, useTheme } from "../../theme";
import { sourceName, type SourceKind } from "../../../core/ids";
import type { Comment, Community, User } from "../../../core/model";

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

/**
 * A comment found by search: whose it is and where, the title it was said
 * under, and the start of it. Opening it fetches its thread, and `opening`
 * shows that where the arrow was.
 */
export function CommentHit({
  comment: c,
  showSource,
  opening,
  onPress,
}: {
  comment: Comment;
  showSource: boolean;
  opening: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  const place = c.context?.community.handle;
  const title = c.context?.postTitle;
  const quiet = [t.type.small, { color: t.colors.textTertiary }];
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[
        `Comment by ${c.author.handle}${place ? ` in ${place}` : ""}`,
        showSource && sourceName(c.source) !== place
          ? sourceName(c.source)
          : undefined,
        spokenRelativeTime(c.createdAt),
        c.scoreHidden ? undefined : spokenQuantity(c.score, "point"),
        title ? `on ${title}` : undefined,
      ]
        .filter(Boolean)
        .join(", ")
        .concat(c.body.text ? `. ${spokenExcerpt(c.body.text, 280)}` : "")}
      accessibilityHint="Opens the thread at this comment"
      accessibilityState={{ busy: opening }}
      style={({ pressed }) => [
        styles.comment,
        {
          backgroundColor: pressed ? t.colors.cardPressed : "transparent",
          borderBottomColor: t.colors.border,
        },
      ]}
    >
      <View style={styles.nameRow}>
        <Text
          style={[t.type.label, styles.name, { color: t.colors.text }]}
          numberOfLines={1}
        >
          {place ?? c.author.handle}
        </Text>
        {showSource ? (
          <SourcePill source={c.source} instance={c.instance} size="xs" />
        ) : null}
        <View style={styles.trail}>
          <Text style={quiet}>{relativeTime(c.createdAt)}</Text>
          {/* One size for both, so the row doesn't move when it's tapped. */}
          <View style={{ width: t.iconSize.sm, height: t.iconSize.sm }}>
            {opening ? (
              <ActivityIndicator size="small" color={t.colors.accentText} />
            ) : (
              <Ionicons
                name="chevron-forward"
                size={t.iconSize.sm}
                color={t.colors.textTertiary}
              />
            )}
          </View>
        </View>
      </View>
      {title ? (
        <Text
          style={[t.type.small, { color: t.colors.textSecondary }]}
          numberOfLines={1}
        >
          {title}
        </Text>
      ) : null}
      {c.body.text ? (
        // A link in it would take the tap meant for the comment.
        <View style={styles.said} pointerEvents="none">
          <Markdown
            source={c.body.text}
            numberOfLines={4}
            color={t.colors.text}
          />
        </View>
      ) : null}
      <Text style={quiet} numberOfLines={1}>
        {[
          place ? c.author.handle : undefined,
          c.scoreHidden ? undefined : compactQuantity(c.score, "point"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </Pressable>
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
  comment: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  trail: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    marginLeft: "auto",
  },
  said: { marginVertical: spacing.xs },
});

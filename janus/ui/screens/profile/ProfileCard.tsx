import React from "react";
import {
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import type { SourceKind } from "../../../core/ids";
import type { User } from "../../../core/model";
import { Button } from "../../components/Button";
import { Markdown } from "../../components/Markdown";
import {
  compactNumber,
  relativeTime,
  spokenCount,
  spokenRelativeTime,
} from "../../format";
import { isHttpUrl } from "../../links";
import { sourceInk as inkOf, sourceTint } from "../../sourceLook";
import { radius, spacing, useTheme } from "../../theme";

export interface ProfileCardActions {
  message: () => void;
  toggleMute: () => void;
  toggleBlock: () => void;
}

/**
 * Who a profile is: avatar, name, numbers, join date, bio, and what you can do
 * about them. The first thing in the list under the tabs, so it scrolls away
 * with the posts; memoized, since the list re-renders with every page.
 */
export const ProfileCard = React.memo(function ProfileCard({
  handle,
  source,
  user,
  own,
  canInteract,
  muted,
  blocked,
  actions,
  onNameLayout,
}: {
  handle: string;
  source: SourceKind;
  user: User | undefined;
  /** Your own profile: nothing to do about yourself. */
  own: boolean;
  /** Signed in there, and it isn't you. */
  canInteract: boolean;
  muted: boolean;
  blocked: boolean;
  /** Stable, or the memo is for nothing. */
  actions: ProfileCardActions;
  /** Where the name ends, for the header that takes it over. */
  onNameLayout: (e: LayoutChangeEvent) => void;
}) {
  const t = useTheme();
  const reddit = source === "reddit";
  const sourceColor = sourceTint(t.colors, source);
  // Glyphs/text in the source colour use the contrast-safe token (A13).
  const sourceInk = inkOf(t.colors, source);
  const stat = (
    n: number | undefined,
    what: string,
    style?: StyleProp<TextStyle>,
  ) =>
    n === undefined ? null : (
      <Text
        accessibilityLabel={`${spokenCount(n)} ${what}`}
        style={[t.type.meta, { color: t.colors.textSecondary }, style]}
      >
        {compactNumber(n)} {what}
      </Text>
    );
  return (
    <View style={[styles.card, { padding: t.spacing.lg }]}>
      {user && isHttpUrl(user.avatar) ? (
        <Image
          source={{ uri: user.avatar }}
          style={[styles.avatar, { borderColor: sourceColor }]}
          contentFit="cover"
        />
      ) : (
        <View
          style={[
            styles.avatar,
            styles.avatarFallback,
            {
              backgroundColor: t.colors.bgElevated,
              borderColor: sourceColor,
            },
          ]}
        >
          <Ionicons name="person" size={28} color={sourceInk} />
        </View>
      )}
      <Text
        accessibilityRole="header"
        onLayout={onNameLayout}
        style={[t.type.title, { color: t.colors.text, marginTop: 10 }]}
        numberOfLines={1}
      >
        {handle}
      </Text>
      {user ? (
        <View style={styles.karmaRow}>
          {/* Hacker News has the one karma for everything. */}
          {stat(
            user.postScore,
            reddit ? "post karma" : source === "hn" ? "karma" : "posts",
          )}
          {stat(user.commentScore, reddit ? "comment karma" : "comments", {
            marginLeft: 14,
          })}
        </View>
      ) : null}
      {user?.createdAt ? (
        <Text
          accessibilityLabel={`Joined ${spokenRelativeTime(user.createdAt)}`}
          style={[
            t.type.small,
            { color: t.colors.textTertiary, marginTop: spacing.xs },
          ]}
        >
          Joined {relativeTime(user.createdAt)}
        </Text>
      ) : null}
      {user?.bio?.text ? (
        <View
          style={{ marginTop: 10, alignSelf: "stretch" }}
          pointerEvents="none"
        >
          <Markdown
            source={user.bio.text}
            numberOfLines={BIO_LINES}
            color={t.colors.textSecondary}
          />
        </View>
      ) : null}
      {own ? null : (
        <View style={[styles.actions, { gap: t.spacing.sm }]}>
          {canInteract ? (
            <Button
              title="Message"
              icon="mail-outline"
              onPress={actions.message}
              accessibilityLabel={`Message ${handle}`}
            />
          ) : null}
          <Button
            title={muted ? "Unmute" : "Mute"}
            icon={muted ? "volume-high-outline" : "volume-mute-outline"}
            variant="secondary"
            onPress={actions.toggleMute}
            accessibilityLabel={`${muted ? "Unmute" : "Mute"} ${handle}`}
            hint={
              muted
                ? "Shows their posts and comments again"
                : "Hides their posts and comments on this device"
            }
            testID="profile-mute"
          />
          {canInteract ? (
            <Button
              title={blocked ? "Unblock" : "Block"}
              icon="ban-outline"
              variant={blocked ? "secondary" : "destructive"}
              onPress={actions.toggleBlock}
              accessibilityLabel={`${blocked ? "Unblock" : "Block"} ${handle}`}
              testID="profile-block"
            />
          ) : null}
        </View>
      )}
    </View>
  );
});

/** The card scrolls now, so a bio can take more than the three lines it had. */
const BIO_LINES = 8;

const styles = StyleSheet.create({
  card: { alignItems: "center" },
  avatar: { width: 72, height: 72, borderRadius: radius.pill, borderWidth: 2 },
  avatarFallback: { alignItems: "center", justifyContent: "center" },
  karmaRow: { flexDirection: "row", marginTop: spacing.sm },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    marginTop: 14,
  },
});

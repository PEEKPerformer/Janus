import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { radius, useTheme } from "../theme";
import { isHttpUrl } from "../links";
import { useSettings } from "../SettingsContext";
import { usePackImage } from "../usePackImage";
import { NotInPack } from "./NotInPack";
import { blursNsfw } from "../../app/settingsStore";
import {
  compactQuantity,
  relativeTime,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import type { Post } from "../../core/model";

/**
 * Nested preview of a Reddit crosspost's ORIGINAL post. Reddit crossposts are
 * first-class posts whose own body is empty — the content lives in the parent.
 * We render that parent as a tappable bordered card so the crosspost isn't a
 * bare title with nothing under it.
 */
export function CrosspostCard({
  post,
  onPress,
  onLongPress,
}: {
  post: Post;
  onPress?: () => void;
  /** The outer card's menu (this one takes the touch). */
  onLongPress?: () => void;
}) {
  const t = useTheme();
  const { settings } = useSettings();
  // Same rule as the feed card: NSFW/spoiler thumbnails blur per Settings.
  const obscured =
    (post.isNSFW && blursNsfw(settings)) ||
    (post.isSpoiler && settings.blurSpoilers);
  const image = post.media.find(
    (m) => m.kind === "image" || m.kind === "gallery",
  );
  const thumb = isHttpUrl(image?.thumbnailUrl)
    ? image!.thumbnailUrl
    : isHttpUrl(image?.url)
      ? image!.url
      : undefined;
  // A crosspost packs with its original's pictures.
  const img = usePackImage(thumb);
  const isVideo = post.media.some((m) => m.kind === "video");

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={`Crossposted from ${post.community.handle}${
        post.isNSFW ? ", NSFW" : post.isSpoiler ? ", spoiler" : ""
      }: ${post.title}. ${spokenQuantity(post.score, "point")}, ${spokenQuantity(
        post.commentCount,
        "comment",
      )}, ${spokenRelativeTime(post.createdAt)}`}
      style={({ pressed }) => [
        styles.card,
        {
          borderColor: t.colors.border,
          borderRadius: t.radius.md,
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.bgElevated,
        },
      ]}
    >
      <View style={styles.labelRow}>
        <Ionicons name="repeat" size={12} color={t.colors.textTertiary} />
        <Text
          style={[
            t.type.small,
            { color: t.colors.textTertiary, marginLeft: 5 },
          ]}
          numberOfLines={1}
        >
          Crossposted from {post.community.handle}
        </Text>
      </View>
      <View style={styles.body}>
        {img.missing ? (
          <NotInPack compact style={[styles.thumb, styles.thumbWrap]} />
        ) : thumb ? (
          <View style={styles.thumbWrap}>
            <Image
              source={{ uri: img.uri }}
              onError={img.onError}
              style={[styles.thumb, { backgroundColor: t.colors.skeleton }]}
              contentFit="cover"
              blurRadius={obscured ? 30 : 0}
            />
            {obscured ? (
              <View
                style={[
                  styles.play,
                  {
                    backgroundColor: t.colors.mediaScrim,
                    borderRadius: t.radius.sm,
                  },
                ]}
                pointerEvents="none"
              >
                <Ionicons
                  name="eye-off"
                  size={t.iconSize.xs}
                  color={t.colors.onMedia}
                />
              </View>
            ) : isVideo ? (
              <View style={styles.play} pointerEvents="none">
                <View
                  style={[
                    styles.playDisc,
                    { backgroundColor: t.colors.mediaScrim },
                  ]}
                >
                  <Ionicons
                    name="play"
                    size={t.iconSize.xs}
                    color={t.colors.onMedia}
                  />
                </View>
              </View>
            ) : null}
          </View>
        ) : null}
        <View style={{ flex: 1 }}>
          <Text
            style={[t.type.label, { color: t.colors.text }]}
            numberOfLines={3}
          >
            {post.title}
          </Text>
          <Text
            style={[
              t.type.small,
              { color: t.colors.textTertiary, marginTop: 3 },
            ]}
            numberOfLines={1}
          >
            {compactQuantity(post.score, "point")} ·{" "}
            {compactQuantity(post.commentCount, "comment")} ·{" "}
            {relativeTime(post.createdAt)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 12,
    padding: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  labelRow: { flexDirection: "row", alignItems: "center", marginBottom: 8 },
  body: { flexDirection: "row", alignItems: "flex-start" },
  thumbWrap: { marginRight: 10 },
  thumb: { width: 64, height: 64, borderRadius: radius.sm },
  playDisc: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  play: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});

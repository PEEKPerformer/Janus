import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { Post } from "../../../core/model";
import { spacing, useTheme } from "../../theme";
import { hostname, isHttpUrl, openLink } from "../../links";
import { JText } from "../../components/JText";
import { showLinkMenu } from "../../components/Markdown";
import {
  feedPictureWidth,
  gridSource,
  targetPixels,
  type SizedSource,
} from "../../mediaSize";
import { PlayBadge } from "../../components/PlayBadge";
import { usePackImage } from "../../usePackImage";
import { usePaneWidth } from "../../layout";
import { isVideoLink } from "../../videoHosts";
import { usePictureSaving } from "../../dataSaver";
import { useOffline } from "../../hooks";
import { isPackedPost } from "../../../app/offlinePack";

/** Preview thumbnail edge (pt). */
const THUMB = 72;

/**
 * The article card for a link post (T22): OpenGraph title + description +
 * host, with the preview as a thumbnail — the same shape as the feed card's
 * link chip, larger. A video elsewhere (YouTube, Streamable, PeerTube…) gets
 * its still at full width with a play button. Tap opens the link; long-press
 * offers Copy / Share.
 */
export function LinkCard({
  post,
  url,
  blurred = false,
}: {
  post: Post;
  url: string;
  /** Blur NSFW / Blur spoilers covers this post's pictures. */
  blurred?: boolean;
}) {
  const t = useTheme();
  const og = post.openGraph;
  const offline = useOffline();
  const saving = usePictureSaving(post.id);
  const paneWidth = usePaneWidth();
  const isVideo = isVideoLink(url);
  // A link item's own `url` is the article, never a picture of it.
  const preview = post.media.find(
    (m) =>
      m.kind === "image" || (m.kind === "link" && isHttpUrl(m.thumbnailUrl)),
  );
  const src: SizedSource | undefined = isHttpUrl(og?.image)
    ? { uri: og!.image! }
    : preview &&
      gridSource(
        preview,
        targetPixels(isVideo ? feedPictureWidth(paneWidth) : THUMB),
        {
          offline,
          packed: offline && isPackedPost(post.id),
          saving,
        },
      );
  const img = usePackImage(src?.uri, undefined, src?.other);
  const thumb = img.missing ? undefined : img.uri;
  const host = og?.siteName || hostname(url);
  return (
    <Pressable
      onPress={() => void openLink(url)}
      onLongPress={() => showLinkMenu(url)}
      accessibilityRole="link"
      accessibilityLabel={`${isVideo ? "Open video" : "Open link"}: ${og?.title ?? host}`}
      accessibilityHint="Long-press for link options"
      style={({ pressed }) => [
        styles.card,
        isVideo ? styles.video : null,
        {
          borderColor: t.colors.border,
          borderRadius: t.radius.md,
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.bgElevated,
          marginTop: t.spacing.md,
        },
      ]}
    >
      {thumb ? (
        <View style={isVideo ? styles.still : styles.thumb}>
          <Image
            source={{ uri: thumb }}
            onError={img.onError}
            style={[
              StyleSheet.absoluteFill,
              { borderRadius: t.radius.sm, backgroundColor: t.colors.skeleton },
            ]}
            contentFit="cover"
            blurRadius={blurred ? 55 : 0}
          />
          {isVideo ? <PlayBadge testID="link-card-play" /> : null}
        </View>
      ) : (
        <View
          style={[
            styles.thumb,
            styles.thumbEmpty,
            { borderRadius: t.radius.sm, backgroundColor: t.colors.skeleton },
          ]}
        >
          <Ionicons
            name="link"
            size={t.iconSize.md}
            color={t.colors.textTertiary}
          />
        </View>
      )}
      <View style={styles.text}>
        {og?.title ? (
          <JText variant="headline" numberOfLines={2}>
            {og.title}
          </JText>
        ) : null}
        {og?.description ? (
          <JText
            variant="small"
            tone="secondary"
            numberOfLines={2}
            style={{ marginTop: og.title ? spacing.xxs : 0 }}
          >
            {og.description}
          </JText>
        ) : null}
        <JText
          variant="small"
          tone="accent"
          numberOfLines={1}
          style={{ marginTop: og?.title || og?.description ? 4 : 0 }}
        >
          {host}
        </JText>
      </View>
      <Ionicons
        name="open-outline"
        size={t.iconSize.sm}
        color={t.colors.textTertiary}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    padding: 10,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 44,
  },
  thumb: { width: THUMB, height: THUMB },
  // The still takes the first line to itself; the words wrap under it.
  video: { flexWrap: "wrap", rowGap: spacing.sm },
  still: { width: "100%", aspectRatio: 16 / 9 },
  thumbEmpty: { alignItems: "center", justifyContent: "center" },
  text: { flex: 1, marginHorizontal: 10 },
});

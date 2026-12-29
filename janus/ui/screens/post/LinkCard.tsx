import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { Post } from "../../../core/model";
import { spacing, useTheme } from "../../theme";
import { hostname, isHttpUrl, openExternal } from "../../links";
import { JText } from "../../components/JText";
import { showLinkMenu } from "../../components/Markdown";
import { gridSource, targetPixels } from "../../mediaSize";
import { usePackImage } from "../../usePackImage";
import { useOffline } from "../../hooks";
import { isPackedPost } from "../../../app/offlinePack";

/** Preview thumbnail edge (pt). */
const THUMB = 72;

/**
 * The article card for a link post (T22): OpenGraph title + description +
 * host, with the preview as a thumbnail — the same shape as the feed card's
 * link chip, larger. Tap opens the link; long-press offers Copy / Share.
 */
export function LinkCard({ post, url }: { post: Post; url: string }) {
  const t = useTheme();
  const og = post.openGraph;
  const offline = useOffline();
  // A link item's own `url` is the article, never a picture of it.
  const preview = post.media.find(
    (m) =>
      m.kind === "image" || (m.kind === "link" && isHttpUrl(m.thumbnailUrl)),
  );
  const img = usePackImage(
    isHttpUrl(og?.image)
      ? og!.image
      : preview &&
          gridSource(preview, targetPixels(THUMB), {
            offline,
            packed: offline && isPackedPost(post.id),
          })?.uri,
  );
  const thumb = img.missing ? undefined : img.uri;
  const host = og?.siteName || hostname(url);
  return (
    <Pressable
      onPress={() => void openExternal(url)}
      onLongPress={() => showLinkMenu(url)}
      accessibilityRole="link"
      accessibilityLabel={`Open link: ${og?.title ?? host}`}
      accessibilityHint="Long-press for link options"
      style={({ pressed }) => [
        styles.card,
        {
          borderColor: t.colors.border,
          borderRadius: t.radius.md,
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.bgElevated,
          marginTop: t.spacing.md,
        },
      ]}
    >
      {thumb ? (
        <Image
          source={{ uri: thumb }}
          onError={img.onError}
          style={[
            styles.thumb,
            { borderRadius: t.radius.sm, backgroundColor: t.colors.skeleton },
          ]}
          contentFit="cover"
        />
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
            style={{ marginTop: spacing.xxs }}
          >
            {og.description}
          </JText>
        ) : null}
        <JText
          variant="small"
          tone="accent"
          numberOfLines={1}
          style={{ marginTop: og?.title ? 4 : 0 }}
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
  thumbEmpty: { alignItems: "center", justifyContent: "center" },
  text: { flex: 1, marginHorizontal: 10 },
});

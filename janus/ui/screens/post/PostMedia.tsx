import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { usePaneWidth } from "../../layout";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { MediaItem, Post } from "../../../core/model";
import { spacing, useTheme } from "../../theme";
import { isHttpUrl } from "../../links";
import { imageDetails, type ImageDetails } from "../../imageViewer";
import {
  gridSource,
  measureAspectOnLoad,
  mediaAspectRatio,
  targetPixels,
} from "../../mediaSize";
import { InlineVideo } from "../../components/InlineVideo";
import { JText } from "../../components/JText";
import { NotInPack, NOT_IN_PACK_LABEL } from "../../components/NotInPack";
import { useOffline } from "../../hooks";
import { usePackImage } from "../../usePackImage";
import { isPackedPost } from "../../../app/offlinePack";

/** The pictures a post carries, in order. */
function postPictures(post: Post): MediaItem[] {
  return post.media.filter(
    (m) =>
      (m.kind === "image" || m.kind === "gallery") &&
      (isHttpUrl(m.url) || isHttpUrl(m.thumbnailUrl)),
  );
}

/** The images a post carries, in order (full-size URL, cached-thumb fallback). */
export function postGalleryImages(post: Post): string[] {
  return postPictures(post).map((m) =>
    isHttpUrl(m.url) ? m.url : m.thumbnailUrl!,
  );
}

/**
 * The post's image / gallery / video in the thread header (T12).
 *
 *  - Blur follows Settings (Blur NSFW / Blur spoilers), like the feed card;
 *    the first tap on blurred media reveals it, the second opens the viewer.
 *  - A gallery shows a "1/N" badge (only the first image renders inline).
 *  - The feed's cached rendition paints first as a placeholder, so the
 *    image is instant when you came from the feed.
 */
export function PostMedia({
  post,
  blurNsfw,
  blurSpoilers,
  onOpenImage,
}: {
  post: Post;
  blurNsfw: boolean;
  blurSpoilers: boolean;
  onOpenImage: (
    images: string[],
    index: number,
    placeholders?: string[],
    details?: ImageDetails,
  ) => void;
}) {
  const t = useTheme();
  const width = usePaneWidth();
  const [revealed, setRevealed] = useState(false);

  const image = post.media.find(
    (m) => m.kind === "image" || m.kind === "gallery",
  );
  // Post data's shape, else one measured on an earlier load (pinned per post).
  const imageAspect = useMemo(
    () => mediaAspectRatio(image),
    [post.id, image?.url],
  );
  const imageUri = isHttpUrl(image?.url)
    ? image!.url
    : isHttpUrl(image?.thumbnailUrl)
      ? image!.thumbnailUrl
      : undefined;
  const video = post.media.find((m) => m.kind === "video");
  const videoUri = video
    ? isHttpUrl(video.hlsUrl)
      ? video.hlsUrl
      : isHttpUrl(video.url)
        ? video.url
        : undefined
    : undefined;
  const settingObscured =
    (post.isNSFW && blurNsfw) || (post.isSpoiler && blurSpoilers);
  const obscureLabel = post.isNSFW ? "NSFW" : "SPOILER";
  const offline = useOffline();
  // The rendition the feed card most likely cached (full-width list card) —
  // offline, the one the pack holds.
  const fromFeed = image
    ? gridSource(image, targetPixels(width - 32), {
        offline,
        packed: offline && isPackedPost(post.id),
      })?.uri
    : undefined;
  const placeholder =
    fromFeed && fromFeed !== imageUri
      ? fromFeed
      : isHttpUrl(image?.thumbnailUrl) && image!.thumbnailUrl !== imageUri
        ? image!.thumbnailUrl
        : undefined;
  // While blurred, the feed's small copy is plenty, and it's already here:
  // the original loads on reveal.
  const covered = settingObscured && !revealed;
  // Offline: the pack's files, then the image cache, then "Not in your pack".
  const packImg = usePackImage(
    videoUri ? undefined : covered ? (placeholder ?? imageUri) : imageUri,
    placeholder,
  );
  const obscured = covered && !packImg.missing;

  if (videoUri) {
    return (
      <View style={{ marginTop: t.spacing.md }}>
        <InlineVideo
          key={post.id}
          uri={videoUri}
          fallbackUri={isHttpUrl(video?.url) ? video!.url : undefined}
          poster={
            imageUri ??
            // The feed's rendition; `thumbnailUrl` is the source's smallest.
            gridSource(video!, targetPixels(width - 32), {
              offline,
              packed: offline && isPackedPost(post.id),
            })?.uri
          }
          aspectRatio={video?.aspectRatio ?? 1.4}
          obscured={settingObscured}
          obscureLabel={obscureLabel}
          gif={!!video?.isGif}
        />
      </View>
    );
  }
  if (!imageUri || !image) return null;

  const gallery = postGalleryImages(post);
  const images = gallery.length ? gallery : [imageUri];
  const count = images.length;
  // The title is the heading right above; repeating it here made VoiceOver
  // read it twice (A32). Alt text is the picture's own words.
  const label = obscured
    ? `${obscureLabel} image, hidden. Double-tap to reveal.`
    : (count > 1
        ? `Gallery, ${count} images. Double-tap to open`
        : image.alt
          ? `View image: ${image.alt}`
          : "View image") +
      (packImg.missing ? `, ${NOT_IN_PACK_LABEL.toLowerCase()}` : "");

  return (
    <Pressable
      onPress={() => {
        if (obscured) setRevealed(true);
        else
          onOpenImage(
            images,
            0,
            // The later pages have their small copy to show too.
            postPictures(post).map((m, i) =>
              i === 0 && placeholder ? placeholder : (m.thumbnailUrl ?? ""),
            ),
            imageDetails(postPictures(post)),
          );
      }}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      style={{ marginTop: t.spacing.md }}
    >
      {packImg.missing ? (
        <NotInPack
          style={[
            styles.image,
            {
              borderRadius: t.radius.md,
              aspectRatio: Math.min(Math.max(imageAspect ?? 1.4, 0.6), 1.8),
            },
          ]}
        />
      ) : (
        <Image
          // A new view on reveal: the old one would keep the blurred picture
          // up until the original arrives, instead of the sharp small copy.
          key={obscured ? "covered" : "shown"}
          source={{ uri: packImg.uri }}
          // expo-image never blurs the placeholder — none while obscured.
          placeholder={
            !obscured && packImg.placeholder
              ? { uri: packImg.placeholder }
              : undefined
          }
          placeholderContentFit="contain"
          style={[
            styles.image,
            {
              borderRadius: t.radius.md,
              backgroundColor: t.colors.skeleton,
              aspectRatio: Math.min(Math.max(imageAspect ?? 1.4, 0.6), 1.8),
            },
          ]}
          contentFit="contain"
          onError={packImg.onError}
          onLoad={measureAspectOnLoad(image)}
          recyclingKey={post.id}
          blurRadius={obscured ? 55 : 0}
          transition={150}
        />
      )}
      {obscured ? (
        <View
          style={[
            styles.obscure,
            {
              borderRadius: t.radius.md,
              backgroundColor: t.colors.mediaScrim,
            },
          ]}
          pointerEvents="none"
        >
          <Ionicons
            name="eye-off"
            size={t.iconSize.md}
            color={t.colors.onMedia}
          />
          <JText
            variant="label"
            tone="onMedia"
            style={{ marginTop: spacing.xs }}
          >
            {obscureLabel} · tap to view
          </JText>
        </View>
      ) : null}
      {count > 1 && !obscured ? (
        <View
          style={[
            styles.countBadge,
            {
              backgroundColor: t.colors.mediaScrim,
              borderRadius: t.radius.pill,
            },
          ]}
          pointerEvents="none"
        >
          <Ionicons name="copy-outline" size={12} color={t.colors.onMedia} />
          <JText
            variant="micro"
            tone="onMedia"
            style={{ marginLeft: spacing.xs }}
          >
            1/{count}
          </JText>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  image: { width: "100%", maxHeight: 420 },
  obscure: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  countBadge: {
    position: "absolute",
    top: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
});

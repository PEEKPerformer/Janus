import React, { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { usePaneWidth } from "../../layout";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { MediaItem, Post } from "../../../core/model";
import { spacing, useTheme } from "../../theme";
import { isHttpUrl } from "../../links";
import { imageDetails, type ImageDetails } from "../../imageViewer";
import {
  feedPictureWidth,
  gridSource,
  isGifMedia,
  measureAspectOnLoad,
  mediaAspectRatio,
  targetPixels,
} from "../../mediaSize";
import { InlineVideo } from "../../components/InlineVideo";
import { MediaError } from "../../components/MediaError";
import { JText } from "../../components/JText";
import { NotInPack, NOT_IN_PACK_LABEL } from "../../components/NotInPack";
import { useOffline } from "../../hooks";
import { usePictureSaving } from "../../dataSaver";
import { PlayBadge } from "../../components/PlayBadge";
import { usePackImage } from "../../usePackImage";
import { isPackedPost } from "../../../app/offlinePack";

/** The most of the window's height a picture takes up here. */
const MAX_HEIGHT = 0.75;
/** Wider than this is a sliver; it gets a taller box, and is shown whole. */
const MAX_RATIO = 5;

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
 *  - A picture is drawn at full width in its own shape; one much taller than
 *    the screen shows its top and a "Tap for full image" badge.
 *  - A gallery shows a "1/N" badge (only the first image renders inline).
 *  - The feed's cached rendition paints first as a placeholder, so the
 *    image is instant when you came from the feed. Under the data saver it's
 *    all there is until you open the picture, and a GIF waits there to play.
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
  const { height: windowHeight } = useWindowDimensions();
  const [revealed, setRevealed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [boxWidth, setBoxWidth] = useState(0);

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
  const saving = usePictureSaving(post.id);
  // The rendition the feed card most likely cached (full-width list card) —
  // offline, the one the pack holds.
  const feedSrc = image
    ? gridSource(image, targetPixels(feedPictureWidth(width)), {
        offline,
        packed: offline && isPackedPost(post.id),
        saving,
      })
    : undefined;
  const fromFeed = feedSrc?.uri;
  const placeholder =
    fromFeed && fromFeed !== imageUri
      ? fromFeed
      : isHttpUrl(image?.thumbnailUrl) && image!.thumbnailUrl !== imageUri
        ? image!.thumbnailUrl
        : undefined;
  // While blurred, the feed's small copy is plenty, and it's already here:
  // the original loads on reveal.
  const covered = settingObscured && !revealed;
  // Offline the original may be here all the same: it's tried first, as usual.
  // Not when this thread has drawn the small copy: that one is here for sure,
  // and the original would load by itself if the signal were only weak.
  const drewSmall = useRef(false);
  if (!offline) drewSmall.current = saving;
  const small = saving && drewSmall.current;
  const inline = small ? (fromFeed ?? imageUri) : imageUri;
  const heldGif = small && !!image && isGifMedia(image) && inline !== imageUri;
  // Offline: the pack's files, then the image cache, then "Not in your pack".
  const packImg = usePackImage(
    videoUri ? undefined : covered ? (placeholder ?? imageUri) : inline,
    placeholder,
    feedSrc?.other,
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
            inline ??
            // The feed's rendition; `thumbnailUrl` is the source's smallest.
            gridSource(video!, targetPixels(feedPictureWidth(width)), {
              offline,
              packed: offline && isPackedPost(post.id),
              saving,
            })?.uri
          }
          aspectRatio={mediaAspectRatio(video) ?? 1.4}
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
  // Full width at its own shape, like the feed. Only something taller than
  // most of the screen is cut, at the bottom, so the comments stay in reach.
  const ratio = Math.min(Math.max(imageAspect ?? 1.4, 0.05), MAX_RATIO);
  const fitted = !!imageAspect && imageAspect <= MAX_RATIO;
  const maxHeight = windowHeight * MAX_HEIGHT;
  const clipped = fitted && boxWidth / ratio > maxHeight + 1;
  const measure = measureAspectOnLoad(image);
  // The title is the heading right above; repeating it here made VoiceOver
  // read it twice (A32). Alt text is the picture's own words.
  const label = obscured
    ? `${obscureLabel} image, hidden. Double-tap to reveal.`
    : (count > 1
        ? `Gallery, ${count} images. Double-tap to open`
        : heldGif
          ? "Play GIF"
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
      <View
        style={[styles.box, { borderRadius: t.radius.md, maxHeight }]}
        onLayout={(e) => setBoxWidth(e.nativeEvent.layout.width)}
        testID="post-media-box"
      >
        {/* The shape is a child's, not the box's: on one view, layout answers
            maxHeight by narrowing it to keep aspectRatio. */}
        <View style={{ aspectRatio: ratio }} />
        {packImg.missing ? (
          <NotInPack style={StyleSheet.absoluteFill} />
        ) : (
          <Image
            // A new view on reveal: the old one would keep the blurred picture
            // up until the original arrives, instead of the sharp small copy.
            key={`${obscured ? "covered" : "shown"}-${packImg.attempt}`}
            source={{ uri: packImg.uri }}
            // expo-image never blurs the placeholder — none while obscured.
            placeholder={
              !obscured && packImg.placeholder
                ? { uri: packImg.placeholder }
                : undefined
            }
            placeholderContentFit={fitted ? "cover" : "contain"}
            style={[
              StyleSheet.absoluteFill,
              // Once it's there, a guessed shape shouldn't leave grey bars.
              loaded ? null : { backgroundColor: t.colors.skeleton },
            ]}
            // The box is the picture's shape, so "cover" only ever cuts a tall
            // one short; a shape we had to guess is shown whole.
            contentFit={fitted ? "cover" : "contain"}
            contentPosition="top"
            onError={packImg.onError}
            onLoad={(e) => {
              measure?.(e);
              setLoaded(true);
            }}
            recyclingKey={post.id}
            blurRadius={obscured ? 55 : 0}
            transition={150}
          />
        )}
      </View>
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
      {heldGif && !obscured && !packImg.failed ? <PlayBadge /> : null}
      {packImg.failed && !obscured ? (
        <MediaError
          message="Couldn't load this image."
          onRetry={packImg.retry}
        />
      ) : clipped && !obscured && !packImg.missing ? (
        <View
          style={[
            styles.badge,
            styles.clippedBadge,
            {
              backgroundColor: t.colors.mediaScrim,
              borderRadius: t.radius.pill,
            },
          ]}
          pointerEvents="none"
        >
          <Ionicons name="expand-outline" size={12} color={t.colors.onMedia} />
          <JText
            variant="micro"
            tone="onMedia"
            style={{ marginLeft: spacing.xs }}
          >
            Tap for full image
          </JText>
        </View>
      ) : null}
      {count > 1 && !obscured ? (
        <View
          style={[
            styles.badge,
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
  box: { width: "100%", overflow: "hidden" },
  obscure: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  countBadge: { top: 8, right: 8 },
  clippedBadge: { bottom: 8, right: 8 },
  badge: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
});

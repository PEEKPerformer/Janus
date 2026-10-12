import React from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { Post } from "../../core/model";
import { Vote } from "../../core/vote";
import { radius, readableOn, useTheme } from "../theme";
import { gridSource, targetPixels } from "../mediaSize";
import { isPackedPost } from "../../app/offlinePack";
import { useOffline } from "../hooks";
import { useSettings } from "../SettingsContext";
import { compactNumber, relativeTime } from "../format";
import { lemmyHome } from "../federation";
import { nameBesideOrigin, originKeyOf } from "../drawerData";
import { chipColorFor, chipLabelFor } from "../../app/aiLensPolicy";
import { Markdown } from "./Markdown";
import { InlineVideo } from "./InlineVideo";
import { PollView } from "./PollView";
import { CrosspostCard } from "./CrosspostCard";
import { openExternal, isHttpUrl, hostname } from "../links";
import { getVisit } from "../../app/threadVisits";

/** Compact layout thumbnail edge (pt). */
const COMPACT_THUMB = 60;

function clampRatio(r?: number): number {
  if (!r || !Number.isFinite(r)) return 1.6;
  return Math.min(Math.max(r, 0.6), 2.2);
}

export interface PostCardProps {
  post: Post;
  onPress: () => void;
  /** Long-press opens a context menu (mute/share/report …). */
  onLongPress?: () => void;
  /** Same content posted in other communities/networks (cross-post collapse). */
  companions?: Post[];
  /** Open the merged cross-network discussion for this post + its companions. */
  onOpenMerged?: () => void;
  /**
   * Open the in-app image viewer at the given image index. When omitted (e.g.
   * isolated tests) image taps fall back to opening the URL externally.
   * `placeholders[i]` is an already-cached low-res copy of `images[i]`.
   */
  onOpenImage?: (
    images: string[],
    index: number,
    placeholders?: string[],
  ) => void;
  /** Open another post (used for the crosspost original). Falls back to onPress. */
  onOpenPost?: (post: Post) => void;
  /** Tap the community name/icon → that community's feed. */
  onOpenCommunity?: (community: Post["community"]) => void;
  /** Dense single-row layout (thumbnail on the right). Default false (comfortable). */
  compact?: boolean;
  /**
   * Show a small origin tag — used in merged feeds. Reddit shows "reddit" (one
   * host); Lemmy shows its actual instance (hexbear.net, lemmy.ml, …) so a post
   * is attributed to where it surfaced from, not a generic "lemmy".
   */
  showSource?: boolean;
  /** AI Lens verdict for the post body, when judged (chip before you tap). */
  aiVerdict?: { index: number; confidence: number };
  /** Check is queued/running — show the "judging" activity chip. */
  aiPending?: boolean;
  /** Render judged-human posts with the quiet green chip. */
  showHumanChip?: boolean;
  /**
   * VoiceOver actions (swipe up/down on the focused card). Each is offered
   * only when provided; pass stable callbacks so the memo holds.
   */
  onUpvote?: () => void;
  onDownvote?: () => void;
  onSave?: () => void;
  /** "More actions" (the post menu). Falls back to onLongPress. */
  onMore?: () => void;
}

export const PostCard = React.memo(function PostCard({
  post,
  onPress,
  onLongPress,
  companions,
  onOpenMerged,
  onOpenImage,
  onOpenPost,
  onOpenCommunity,
  compact = false,
  showSource = false,
  aiVerdict,
  aiPending = false,
  showHumanChip = false,
  onUpvote,
  onDownvote,
  onSave,
  onMore,
}: PostCardProps) {
  const t = useTheme();
  const { settings } = useSettings();
  const { width: winW } = useWindowDimensions();
  // Reactive: a memoized card already on screen re-picks its source when
  // connectivity drops or returns.
  const offline = useOffline();
  const packed = offline && isPackedPost(post.id);
  const companionCount = companions?.length ?? 0;
  // A compact summary of where else this is being discussed (source + community).
  const companionLabel = (companions ?? [])
    .slice(0, 2)
    .map((c) =>
      c.source === "reddit"
        ? c.community.handle
        : lemmyHome(c.community.handle, c.instance),
    )
    .join(", ");
  const companionsBar =
    companionCount > 0 && onOpenMerged ? (
      <Pressable
        onPress={onOpenMerged}
        accessibilityRole="button"
        accessibilityLabel={`Also discussed in ${companionCount} other ${
          companionCount === 1 ? "community" : "communities"
        }. View all discussions.`}
        style={[
          styles.companions,
          {
            borderColor: t.colors.border,
            backgroundColor: t.colors.bgElevated,
            borderRadius: t.radius.md,
          },
        ]}
      >
        <Ionicons
          name="git-merge-outline"
          size={t.iconSize.xs}
          color={t.colors.accentText}
        />
        <Text
          style={[
            t.type.small,
            {
              color: t.colors.accentText,
              marginLeft: 6,
              flex: 1,
              fontWeight: "600",
            },
          ]}
          numberOfLines={1}
        >
          Also in {companionCount}{" "}
          {companionCount === 1 ? "community" : "communities"}
          {companionLabel ? ` · ${companionLabel}` : ""}
        </Text>
        <Ionicons
          name="chevron-forward"
          size={t.iconSize.xs}
          color={t.colors.accentText}
        />
      </Pressable>
    ) : null;
  const sourceColor =
    post.source === "reddit" ? t.colors.reddit : t.colors.lemmy;
  // Filled tag: the darker "active" brand tones clear 4.5:1 under white text.
  const sourceFill =
    post.source === "reddit" ? t.colors.redditActive : t.colors.lemmyActive;
  const crossPost =
    post.ext.source === "reddit" ? post.ext.crossPost : undefined;
  const crossImage = crossPost?.media.find(
    (m) => m.kind === "image" || m.kind === "gallery",
  );
  const crossThumb = isHttpUrl(crossImage?.thumbnailUrl)
    ? crossImage!.thumbnailUrl
    : isHttpUrl(crossImage?.url)
      ? crossImage!.url
      : undefined;
  const image = post.media.find(
    (m) => m.kind === "image" || m.kind === "gallery",
  );
  // Sized renditions (see mediaSize.ts): the cached thumbnail is the
  // placeholder, so images sharpen in place and offline packs still render.
  const compactPx = targetPixels(COMPACT_THUMB);
  const fullPx = targetPixels(winW - 2 * (t.spacing.md + t.spacing.lg) - 2);
  const imageSrc = image
    ? gridSource(image, compact ? compactPx : fullPx, { offline, packed })
    : undefined;
  const imageUri = imageSrc?.uri;
  const link = post.media.find((m) => m.kind === "link");
  // The off-site URL of a link post, if any. A link post can also carry a
  // preview image, so this is what decides "link post" — not the media kind.
  const externalUrl = post.externalLink ?? (link ? link.url : undefined);
  // Native (Reddit-hosted / direct) video. HLS preferred, mp4 fallback.
  const video = post.media.find((m) => m.kind === "video");
  const videoUri = video
    ? isHttpUrl(video.hlsUrl)
      ? video.hlsUrl
      : isHttpUrl(video.url)
        ? video.url
        : undefined
    : undefined;
  const bodyPreview =
    !imageUri && !externalUrl ? post.body.text?.trim() : undefined;
  // Every full-resolution image/gallery URL, for the in-app viewer, with the
  // copy already on screen/cached as each one's placeholder.
  const galleryMedia = post.media.filter(
    (m) =>
      (m.kind === "image" || m.kind === "gallery") &&
      (isHttpUrl(m.url) || isHttpUrl(m.thumbnailUrl)),
  );
  const galleryImages = galleryMedia.map((m) =>
    isHttpUrl(m.url) ? m.url : m.thumbnailUrl!,
  );
  const galleryPlaceholders = galleryMedia.map((m, i) =>
    i === 0 && imageUri ? imageUri : (m.thumbnailUrl ?? ""),
  );
  const isLinkPost = isHttpUrl(externalUrl);
  const isVideo = !!videoUri && !isLinkPost;
  const videoPosterSrc = imageSrc
    ? imageSrc
    : video
      ? gridSource(video, compact ? compactPx : fullPx, { offline, packed })
      : undefined;
  const videoPoster = videoPosterSrc?.uri;
  // Tapping a thumbnail: a video opens the post (where it plays); a link post
  // clicks through to the LINK (even when it has a preview image); an image-only
  // post opens the in-app image viewer. Distinct from tapping the card body.
  const openThumb = () => {
    if (isVideo) {
      onPress();
    } else if (isLinkPost) {
      void openExternal(externalUrl!);
    } else if (galleryImages.length) {
      if (onOpenImage) onOpenImage(galleryImages, 0, galleryPlaceholders);
      else void openExternal(galleryImages[0]);
    }
  };
  const thumbA11y = isVideo
    ? "Play video"
    : isLinkPost
      ? "Open link"
      : "View image";
  // Both NSFW and spoiler blur are user-controlled (Blur NSFW / Blur spoilers).
  const obscured =
    (post.isNSFW && settings.blurNsfw) ||
    (post.isSpoiler && settings.blurSpoilers);
  const obscureLabel = post.isNSFW ? "NSFW" : "SPOILER";
  const hasIcon = isHttpUrl(post.community.icon);

  const voteWord =
    post.userVote === Vote.Up
      ? ", upvoted"
      : post.userVote === Vote.Down
        ? ", downvoted"
        : "";
  const a11y =
    `${post.community.handle}, ${relativeTime(post.createdAt)}` +
    `${post.isNSFW ? ", NSFW" : ""}${post.isStickied ? ", pinned" : ""}. ` +
    `${post.title}. ${post.scoreHidden ? "" : `${compactNumber(post.score)} points${voteWord}, `}` +
    `${compactNumber(post.commentCount)} comments, by ${post.author.handle}` +
    `${post.saved ? ", saved" : ""}`;

  // VoiceOver can't reach the swipe gestures or the nested community button,
  // so expose them as actions on the card itself.
  const more = onMore ?? onLongPress;
  const a11yActions: AccessibilityActionInfo[] = [];
  if (onUpvote)
    a11yActions.push({
      name: "upvote",
      label: post.userVote === Vote.Up ? "Remove upvote" : "Upvote",
    });
  if (onDownvote)
    a11yActions.push({
      name: "downvote",
      label: post.userVote === Vote.Down ? "Remove downvote" : "Downvote",
    });
  if (onSave)
    a11yActions.push({ name: "save", label: post.saved ? "Unsave" : "Save" });
  if (onOpenCommunity)
    a11yActions.push({
      name: "openCommunity",
      label: `Open ${post.community.handle}`,
    });
  if (more) a11yActions.push({ name: "more", label: "More actions" });
  const onA11yAction = (e: AccessibilityActionEvent) => {
    switch (e.nativeEvent.actionName) {
      case "upvote":
        onUpvote?.();
        break;
      case "downvote":
        onDownvote?.();
        break;
      case "save":
        onSave?.();
        break;
      case "openCommunity":
        onOpenCommunity?.(post.community);
        break;
      case "more":
        more?.();
        break;
    }
  };
  const cardA11y = {
    accessibilityRole: "button" as const,
    accessibilityLabel: a11y,
    accessibilityHint: "Opens the post",
    accessibilityActions: a11yActions.length ? a11yActions : undefined,
    onAccessibilityAction: a11yActions.length ? onA11yAction : undefined,
    testID: "post-card",
  };

  // Same origin key as the drawer and the Reel's tag (reelSourceTag). With
  // the tag shown, the name drops its "@home" — the pill already says it.
  const originLabel = originKeyOf({
    source: post.source,
    instance: post.instance,
    handle: post.community.handle,
  });
  const communityLabel = showSource
    ? nameBesideOrigin({
        source: post.source,
        handle: post.community.handle,
      })
    : post.community.handle;
  const sourceTag = showSource ? (
    <View
      style={[
        styles.sourceTag,
        { backgroundColor: sourceFill, borderRadius: t.radius.sm },
      ]}
    >
      <Text
        style={[
          t.type.micro,
          styles.sourceTagText,
          { color: readableOn(sourceFill) },
        ]}
        numberOfLines={1}
        maxFontSizeMultiplier={t.maxFontScale.micro}
      >
        {originLabel}
      </Text>
    </View>
  ) : null;

  const aiChipLabel = aiVerdict
    ? chipLabelFor(aiVerdict.index, showHumanChip)
    : aiPending
      ? "judging…"
      : null;
  const aiChipColor = aiVerdict
    ? chipColorFor(aiVerdict.index)
    : t.colors.textTertiary;
  const aiChip = aiChipLabel ? (
    <Text
      style={[
        t.type.micro,
        styles.aiChip,
        { color: aiChipColor, borderColor: aiChipColor },
      ]}
      numberOfLines={1}
      maxFontSizeMultiplier={t.maxFontScale.micro}
    >
      {aiChipLabel}
    </Text>
  ) : null;

  const header = (
    <View
      style={styles.headerRow}
      importantForAccessibility="no-hide-descendants"
    >
      <Pressable
        onPress={
          onOpenCommunity ? () => onOpenCommunity(post.community) : undefined
        }
        disabled={!onOpenCommunity}
        hitSlop={6}
        style={{ flexDirection: "row", alignItems: "center", flexShrink: 1 }}
      >
        {hasIcon ? (
          <Image
            source={{ uri: post.community.icon }}
            style={[styles.avatar, { borderColor: sourceColor }]}
            contentFit="cover"
          />
        ) : (
          <View style={[styles.dot, { backgroundColor: sourceColor }]} />
        )}
        <Text
          style={[
            t.type.label,
            {
              color: t.colors.text,
              flexShrink: 1,
              marginLeft: hasIcon ? 8 : 7,
            },
          ]}
          numberOfLines={1}
        >
          {communityLabel}
        </Text>
      </Pressable>
      {sourceTag}
      {aiChip}
      <View style={styles.headerTrail}>
        <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
          · {relativeTime(post.createdAt)}
        </Text>
        {post.isStickied ? (
          <Ionicons
            name="pin"
            size={12}
            color={t.colors.lemmy}
            style={{ marginLeft: 6 }}
          />
        ) : null}
      </View>
    </View>
  );

  // Your vote, at a glance: the score takes the vote colour.
  const scoreColor =
    post.userVote === Vote.Up
      ? t.colors.upvote
      : post.userVote === Vote.Down
        ? t.colors.downvote
        : t.colors.textSecondary;
  const footer = (
    <View
      style={[styles.footer, compact ? null : { marginTop: t.spacing.md }]}
      importantForAccessibility="no-hide-descendants"
    >
      <Ionicons
        name={post.userVote === Vote.Down ? "arrow-down" : "arrow-up"}
        size={t.iconSize.xs}
        color={scoreColor}
        style={styles.scoreGlyph}
      />
      <Text style={[t.type.label, { color: scoreColor }]}>
        {post.scoreHidden ? "• points" : `${compactNumber(post.score)} points`}
      </Text>
      <View
        style={[
          styles.stat,
          { marginLeft: compact ? t.spacing.md : t.spacing.lg },
        ]}
      >
        <Ionicons
          name="chatbubble-outline"
          size={t.iconSize.xs}
          color={t.colors.textTertiary}
        />
        <Text
          style={[
            t.type.meta,
            { color: t.colors.textSecondary, marginLeft: 5 },
          ]}
        >
          {compactNumber(post.commentCount)}
        </Text>
        {(() => {
          // "+N new" since your last visit to this thread (RIF-style).
          const visit = getVisit(post.id);
          const grown = visit ? post.commentCount - visit.commentCount : 0;
          return grown > 0 ? (
            <Text
              style={[
                t.type.small,
                {
                  color: t.colors.accentText,
                  fontWeight: "700",
                  marginLeft: 5,
                },
              ]}
            >
              +{compactNumber(grown)}
            </Text>
          ) : null;
        })()}
      </View>
      {post.saved ? (
        <Ionicons
          name="bookmark"
          size={t.iconSize.xs}
          color={t.colors.accentText}
          style={{ marginLeft: compact ? t.spacing.md : t.spacing.lg }}
        />
      ) : null}
      <View style={{ flex: 1 }} />
      <Text
        style={[
          t.type.small,
          { color: t.colors.textTertiary, flexShrink: 1, marginLeft: 8 },
        ]}
        numberOfLines={1}
      >
        {post.author.handle}
      </Text>
    </View>
  );

  const cardStyle = ({ pressed }: { pressed: boolean }) => [
    styles.card,
    {
      backgroundColor: pressed ? t.colors.cardPressed : t.colors.card,
      borderColor: t.colors.border,
      borderRadius: t.radius.lg,
      marginHorizontal: t.spacing.md,
      marginVertical: t.spacing.sm / 2,
    },
    compact ? { padding: t.spacing.md } : { padding: t.spacing.lg },
  ];

  // --- Compact: meta + title + footer on the left, a small thumbnail on the right.
  if (compact) {
    const thumbUri =
      imageUri ??
      videoPoster ??
      crossThumb ??
      (isHttpUrl(link?.thumbnailUrl) ? link!.thumbnailUrl : undefined);
    const thumbPlaceholder = imageUri
      ? imageSrc?.placeholder
      : videoPoster
        ? videoPosterSrc?.placeholder
        : undefined;
    return (
      <Pressable
        onPress={onPress}
        onLongPress={onLongPress}
        delayLongPress={300}
        {...cardA11y}
        style={cardStyle}
      >
        <View style={styles.compactRow}>
          <View style={styles.compactMain}>
            {header}
            <Text
              style={[t.type.headline, { color: t.colors.text, marginTop: 4 }]}
              numberOfLines={Math.min(2, settings.titleMaxLines)}
              testID="post-card-title"
            >
              {post.title}
            </Text>
            <View style={{ marginTop: 6 }}>{footer}</View>
            {companionsBar}
          </View>
          {thumbUri ? (
            <Pressable
              onPress={openThumb}
              accessibilityRole={isLinkPost ? "link" : "imagebutton"}
              accessibilityLabel={thumbA11y}
              style={styles.compactThumbWrap}
            >
              <Image
                source={{ uri: thumbUri }}
                // expo-image never blurs the placeholder — none while obscured.
                placeholder={
                  !obscured && thumbPlaceholder
                    ? { uri: thumbPlaceholder }
                    : undefined
                }
                placeholderContentFit="cover"
                style={[
                  styles.compactThumb,
                  {
                    borderRadius: t.radius.md,
                    backgroundColor: t.colors.skeleton,
                  },
                ]}
                contentFit="cover"
                recyclingKey={post.id}
                blurRadius={obscured ? 30 : 0}
                cachePolicy="memory-disk"
                transition={150}
              />
              {obscured ? (
                <View
                  style={[
                    styles.compactObscure,
                    {
                      borderRadius: t.radius.md,
                      backgroundColor: t.colors.mediaScrim,
                    },
                  ]}
                  pointerEvents="none"
                >
                  <Ionicons
                    name="eye-off"
                    size={t.iconSize.sm}
                    color={t.colors.onMedia}
                  />
                </View>
              ) : isVideo ? (
                <View style={styles.compactPlay} pointerEvents="none">
                  <Ionicons
                    name="play"
                    size={t.iconSize.sm}
                    color={t.colors.onMedia}
                  />
                </View>
              ) : null}
            </Pressable>
          ) : link ? (
            <Pressable
              onPress={() => openExternal(link.url)}
              accessibilityRole="link"
              accessibilityLabel={`Open link: ${hostname(link.url)}`}
              style={[
                styles.compactThumb,
                styles.compactLinkBox,
                {
                  borderRadius: t.radius.md,
                  backgroundColor: t.colors.bgElevated,
                  borderColor: t.colors.border,
                },
              ]}
            >
              <Ionicons
                name="link"
                size={t.iconSize.md}
                color={t.colors.textTertiary}
              />
            </Pressable>
          ) : null}
        </View>
      </Pressable>
    );
  }

  // --- Comfortable: full-width media, generous spacing.
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={300}
      {...cardA11y}
      style={cardStyle}
    >
      {header}

      <Text
        style={[
          t.type.title,
          { color: t.colors.text, marginTop: t.spacing.sm },
        ]}
        numberOfLines={settings.titleMaxLines}
        testID="post-card-title"
      >
        {post.title}
      </Text>

      {post.flair?.text ? (
        <View
          style={[
            styles.flair,
            {
              backgroundColor:
                post.flair.backgroundColor || t.colors.bgElevated,
              borderColor: t.colors.border,
            },
          ]}
        >
          <Text
            style={[
              t.type.small,
              { color: post.flair.textColor || t.colors.textSecondary },
            ]}
            numberOfLines={1}
          >
            {post.flair.text}
          </Text>
        </View>
      ) : null}

      {isVideo ? (
        <View style={{ marginTop: t.spacing.md }}>
          <InlineVideo
            uri={videoUri!}
            poster={videoPoster}
            aspectRatio={clampRatio(video?.aspectRatio)}
            obscured={obscured}
            obscureLabel={obscureLabel}
            autoplay={settings.autoplayVideo}
            gif={!!video?.isGif}
          />
        </View>
      ) : imageUri ? (
        <Pressable
          onPress={openThumb}
          accessibilityRole={isLinkPost ? "link" : "imagebutton"}
          accessibilityLabel={post.isNSFW ? `${thumbA11y}, NSFW` : thumbA11y}
          style={{ marginTop: t.spacing.md }}
        >
          <Image
            source={{ uri: imageUri }}
            // expo-image never blurs the placeholder — none while obscured.
            placeholder={
              !obscured && imageSrc?.placeholder
                ? { uri: imageSrc.placeholder }
                : undefined
            }
            placeholderContentFit="cover"
            style={[
              styles.image,
              {
                aspectRatio: clampRatio(image?.aspectRatio),
                borderRadius: t.radius.md,
                backgroundColor: t.colors.skeleton,
              },
            ]}
            contentFit="cover"
            recyclingKey={post.id}
            blurRadius={obscured ? 55 : 0}
            cachePolicy="memory-disk"
            transition={150}
          />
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
              <Ionicons name="eye-off" size={18} color={t.colors.onMedia} />
              <Text
                style={[t.type.meta, { color: t.colors.onMedia, marginTop: 4 }]}
              >
                {obscureLabel} · tap to view
              </Text>
            </View>
          ) : null}
        </Pressable>
      ) : link ? (
        <Pressable
          onPress={() => openExternal(link.url)}
          accessibilityRole="link"
          accessibilityLabel={`Open link: ${post.openGraph?.title ?? hostname(link.url)}`}
          style={[
            styles.linkChip,
            {
              backgroundColor: t.colors.bgElevated,
              borderColor: t.colors.border,
              borderRadius: t.radius.md,
            },
          ]}
        >
          {isHttpUrl(link.thumbnailUrl) ? (
            <Image
              source={{ uri: link.thumbnailUrl }}
              style={styles.linkThumb}
              contentFit="cover"
            />
          ) : (
            <View
              style={[
                styles.linkThumb,
                {
                  backgroundColor: t.colors.skeleton,
                  alignItems: "center",
                  justifyContent: "center",
                },
              ]}
            >
              <Ionicons name="link" size={18} color={t.colors.textTertiary} />
            </View>
          )}
          <View style={{ flex: 1, marginLeft: 10 }}>
            {post.openGraph?.title ? (
              <Text
                style={[t.type.meta, { color: t.colors.text }]}
                numberOfLines={2}
              >
                {post.openGraph.title}
              </Text>
            ) : null}
            <Text
              style={[
                t.type.small,
                {
                  color: t.colors.textTertiary,
                  marginTop: post.openGraph?.title ? 2 : 0,
                },
              ]}
              numberOfLines={1}
            >
              {hostname(link.url)}
            </Text>
          </View>
          <Ionicons
            name="open-outline"
            size={t.iconSize.sm}
            color={t.colors.textTertiary}
          />
        </Pressable>
      ) : bodyPreview ? (
        <View style={{ marginTop: t.spacing.sm }} pointerEvents="none">
          <Markdown
            source={bodyPreview}
            numberOfLines={3}
            color={t.colors.textSecondary}
          />
        </View>
      ) : null}

      {post.poll ? (
        <View pointerEvents="none">
          <PollView poll={post.poll} />
        </View>
      ) : null}

      {crossPost ? (
        <CrosspostCard
          post={crossPost}
          onPress={() => (onOpenPost ? onOpenPost(crossPost) : onPress())}
        />
      ) : null}

      {companionsBar}
      {footer}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: { borderWidth: 1 },
  headerRow: { flexDirection: "row", alignItems: "center" },
  headerTrail: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 6,
    flexShrink: 0,
  },
  dot: { width: 9, height: 9, borderRadius: radius.pill },
  avatar: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 1.5,
  },
  aiChip: {
    marginLeft: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderWidth: 1,
    borderRadius: radius.sm,
    overflow: "hidden",
  },
  sourceTag: {
    marginLeft: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    flexShrink: 0,
    maxWidth: 120,
  },
  sourceTagText: { letterSpacing: 0.2 },
  scoreGlyph: { marginRight: 2 },
  flair: {
    alignSelf: "flex-start",
    marginTop: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  image: { width: "100%", maxHeight: 360 },
  obscure: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  linkChip: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
    padding: 8,
  },
  linkThumb: { width: 44, height: 44, borderRadius: radius.sm },
  companions: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  footer: { flexDirection: "row", alignItems: "center" },
  stat: { flexDirection: "row", alignItems: "center" },
  // compact
  compactRow: { flexDirection: "row", alignItems: "flex-start" },
  compactMain: { flex: 1, minWidth: 0 },
  compactThumbWrap: { marginLeft: 12 },
  compactThumb: { width: COMPACT_THUMB, height: COMPACT_THUMB },
  compactLinkBox: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    marginLeft: 12,
  },
  compactObscure: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  compactPlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});

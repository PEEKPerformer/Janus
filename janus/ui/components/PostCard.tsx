import React from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type AccessibilityActionInfo,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import type { Post } from "../../core/model";
import { Vote } from "../../core/vote";
import { radius, readableOn, readableText, useTheme } from "../theme";
import { sourceFill as fillOf } from "../sourceLook";
import { held } from "../haptics";
import {
  feedPictureWidth,
  gridSource,
  isGifMedia,
  measureAspectOnLoad,
  mediaAspectRatio,
  targetPixels,
} from "../mediaSize";
import { isPackedPost } from "../../app/offlinePack";
import { usePictureSaving } from "../dataSaver";
import { useOffline } from "../hooks";
import { useQueuedVote } from "../outboxPending";
import { useIsSeen, useViewerPost } from "../postState";
import { Icon } from "./Icon";
import { usePackImage } from "../usePackImage";
import { MediaBadge } from "./MediaBadge";
import { NotInPack, NOT_IN_PACK_LABEL } from "./NotInPack";
import { useSettings } from "../SettingsContext";
import { blursNsfw } from "../../app/settingsStore";
import {
  compactNumber,
  compactQuantity,
  relativeTime,
  spokenCount,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import { lemmyHome } from "../federation";
import { nameBesideOrigin, originKeyOf } from "../drawerData";
import { chipLabelFor } from "../../app/aiLensPolicy";
import { AiLensChip } from "./AiLensChip";
import { a11yActionProps } from "../a11y";
import { SPRING } from "../motion";
import { usePaneWidth } from "../layout";
import { Markdown } from "./Markdown";
import { imageDetails, type ImageDetails } from "../imageViewer";
import { isVideoLink } from "../videoHosts";
import { InlineVideo } from "./InlineVideo";
import { PlayBadge } from "./PlayBadge";
import { PollView } from "./PollView";
import { CrosspostCard } from "./CrosspostCard";
import { CommunityHeaderIcon } from "./CommunityHeaderIcon";
import { openExternal, openLink, isHttpUrl, hostname } from "../links";
import { getVisit } from "../../app/threadVisits";
import { markPostsSeen } from "../../app/seenPosts";
import { isJobAd } from "../../sources/hn/ids";

/** Compact layout thumbnail edge (pt). */
const COMPACT_THUMB = 60;
/** How far a read post's picture steps back (its text goes grey instead). */
const READ_MEDIA_OPACITY = 0.7;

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
    details?: ImageDetails,
  ) => void;
  /** Open another post (used for the crosspost original). Falls back to onPress. */
  onOpenPost?: (post: Post) => void;
  /** Tap the community name/icon → that community's feed. */
  onOpenCommunity?: (community: Post["community"]) => void;
  /** Dense single-row layout (thumbnail on the right). Default false (comfortable). */
  compact?: boolean;
  /**
   * Show a small origin tag — used in merged feeds. Reddit shows "reddit" and
   * Hacker News "HN" (one host each); Lemmy shows its actual instance
   * (hexbear.net, lemmy.ml, …) so a post is attributed to where it surfaced
   * from, not a generic "lemmy".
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
  /** VoiceOver name of that action when it isn't the post menu (default "More actions"). */
  moreLabel?: string;
  /**
   * Dim the card once you've read the post (feeds). Off by default: a profile
   * or the settings preview isn't something you're working through.
   */
  dimRead?: boolean;
  /**
   * The post open in the split-view detail pane (I4): reported to VoiceOver
   * as selected. The visual highlight is drawn by FeedRow.
   */
  selected?: boolean;
  /**
   * Look a missing community icon up over the network (shared resolver,
   * batched). Off by default — feed listings carry icons, so a gap there
   * almost always means the community has none; on for sources that arrive
   * without icons (archived profile history). Cached icons show either way.
   */
  resolveCommunityIcon?: boolean;
}

export const PostCard = React.memo(function PostCard({
  post: given,
  onPress,
  onLongPress: openMenu,
  moreLabel = "More actions",
  dimRead = false,
  selected,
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
  resolveCommunityIcon = false,
}: PostCardProps) {
  const t = useTheme();
  const { settings } = useSettings();
  // Your vote and save, wherever you made them (the thread, the Reel, a swipe).
  const post = useViewerPost(given);
  const read = useIsSeen(given) && dimRead;
  // Everything tappable inside the card takes the touch from it, so each has
  // to open the menu itself: holding a picture used to open the picture.
  const onLongPress = React.useMemo(() => held(openMenu), [openMenu]);
  const hold = { onLongPress, delayLongPress: 300 };
  // I12: size renditions by the pane the card sits in (split view), not the window.
  const winW = usePaneWidth();
  const { height: winH } = useWindowDimensions();
  // Reactive: a memoized card already on screen re-picks its source when
  // connectivity drops or returns.
  const offline = useOffline();
  // O4: a vote queued offline shows as cast, marked pending until it sends.
  const votePending = useQueuedVote(post.id) !== null;
  const packed = offline && isPackedPost(post.id);
  const saving = usePictureSaving(post.id);
  const from = { offline, packed, saving };
  const companionCount = companions?.length ?? 0;
  // A compact summary of where else this is being discussed (source + community).
  const companionLabel = (companions ?? [])
    .slice(0, 2)
    .map((c) =>
      c.source === "lemmy"
        ? lemmyHome(c.community.handle, c.instance)
        : c.community.handle,
    )
    .join(", ");
  const companionsBar =
    companionCount > 0 && onOpenMerged ? (
      <Pressable
        onPress={onOpenMerged}
        {...hold}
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
  // The pin glyph is a status mark on the card surface: text-safe tone.
  const pinColor = t.colors.lemmyText;
  // Filled tag: the darker "active" brand tones clear 4.5:1 under white text.
  const sourceFill = fillOf(t.colors, post.source);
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
  const link = post.media.find((m) => m.kind === "link");
  // The off-site URL of a link post, if any. A link post can also carry a
  // preview image, so this is what decides "link post" — not the media kind.
  const externalUrl = post.externalLink ?? (link ? link.url : undefined);
  const videoLink = isVideoLink(externalUrl);
  const image =
    post.media.find((m) => m.kind === "image" || m.kind === "gallery") ??
    // Lemmy sends a link's still with the link, not as an image. A video's is
    // worth the full width either way.
    (videoLink && isHttpUrl(link?.thumbnailUrl) ? link : undefined);
  // Post data's shape, else one measured on an earlier load — pinned per post
  // so a measurement landing mid-session never resizes a card on screen.
  const imageAspect = React.useMemo(
    () => mediaAspectRatio(image) ?? (videoLink ? 16 / 9 : undefined),
    [post.id, image?.url],
  );
  // Sized renditions (see mediaSize.ts): the cached thumbnail is the
  // placeholder, so images sharpen in place and offline packs still render.
  const compactPx = targetPixels(COMPACT_THUMB);
  const cardW = feedPictureWidth(winW);
  const fullPx = targetPixels(cardW);
  const imageSrc = image
    ? gridSource(image, compact ? compactPx : fullPx, from)
    : undefined;
  const imageUri = imageSrc?.uri;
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
  // Where a link post leads. Its picture would otherwise pass for a photo.
  const linkHost = isLinkPost ? hostname(externalUrl!) : undefined;
  const isGallery = galleryImages.length > 1;
  // A GIF drawn as a still (or, in Compact, any clip that is one).
  const isGif = video ? !!video.isGif : !!image && isGifMedia(image);
  // Cards: a portrait picture shows whole up to 3:4, as long as the title and
  // votes still fit on screen with it. What's cut off beyond that says so.
  const maxImageH = Math.min((cardW * 4) / 3, winH * 0.62);
  const cutOff = !!imageAspect && cardW / imageAspect > maxImageH * 1.05;
  const videoPosterSrc = imageSrc
    ? imageSrc
    : video
      ? gridSource(video, compact ? compactPx : fullPx, from)
      : undefined;
  const videoPoster = videoPosterSrc?.uri;
  // A Lemmy link's preview is stored full size: ask for a thumbnail of it.
  const linkThumbSrc =
    link && isHttpUrl(link.thumbnailUrl)
      ? gridSource(link, compactPx, from)
      : undefined;
  const linkThumbUri = linkThumbSrc?.uri;
  // Compact thumbnail: the media's own still, else a crosspost/link preview.
  const compactThumbUri = imageUri ?? videoPoster ?? crossThumb ?? linkThumbUri;
  const compactThumbPlaceholder = imageUri
    ? imageSrc?.placeholder
    : videoPoster
      ? videoPosterSrc?.placeholder
      : undefined;
  // Offline: the pack's durable files first, then the image cache, then a
  // quiet "Not in your pack" instead of a blank box (never online).
  const packImg = usePackImage(
    compact ? compactThumbUri : imageUri,
    compact ? compactThumbPlaceholder : imageSrc?.placeholder,
    videoPosterSrc?.other ?? linkThumbSrc?.other,
  );
  // The card's link chip has a picture of its own, from the same places.
  const linkImg = usePackImage(
    compact ? undefined : linkThumbUri,
    undefined,
    linkThumbSrc?.other,
  );
  const linkThumb = linkImg.missing || linkImg.failed ? undefined : linkImg.uri;
  // Reading it reads the copies folded into the card: with "Hide read posts"
  // on, one of them would come back in its place.
  const markRead = () => markPostsSeen([post, ...(companions ?? [])]);
  // Tapping a thumbnail: a video opens the post (where it plays); a link post
  // clicks through to the LINK (even when it has a preview image); an image-only
  // post opens the in-app image viewer. Distinct from tapping the card body,
  // but it still counts as reading the post.
  const openThumb = () => {
    markRead();
    if (isVideo) {
      onPress();
    } else if (isLinkPost) {
      openLink(externalUrl!);
    } else if (galleryImages.length) {
      const details = imageDetails(galleryMedia);
      if (onOpenImage)
        onOpenImage(
          galleryImages,
          0,
          galleryPlaceholders,
          ...(details ? [details] : []),
        );
      else void openExternal(galleryImages[0]);
    } else {
      // Compact shows a crosspost's picture, which belongs to the original.
      openCrossPost();
    }
  };
  const followLink = (url: string) => {
    markRead();
    openLink(url);
  };
  const openCrossPost = () => {
    if (!crossPost || !onOpenPost) return onPress();
    markRead();
    onOpenPost(crossPost);
  };
  const thumbA11y =
    (isVideo
      ? "Play video"
      : videoLink
        ? "Open video"
        : isLinkPost
          ? "Open link"
          : galleryImages.length || !crossPost
            ? "View image"
            : "Open original post") +
    (packImg.missing ? `, ${NOT_IN_PACK_LABEL.toLowerCase()}` : "");
  // Both NSFW and spoiler blur are user-controlled (Blur NSFW / Blur spoilers).
  const blurs = (p: Pick<Post, "isNSFW" | "isSpoiler">) =>
    (p.isNSFW && blursNsfw(settings)) || (p.isSpoiler && settings.blurSpoilers);
  const obscured =
    blurs(post) ||
    // Compact draws the original's picture for a crosspost: its flags count.
    (compact && !!crossPost && compactThumbUri === crossThumb
      ? blurs(crossPost)
      : false);
  const obscureLabel = post.isNSFW ? "NSFW" : "SPOILER";
  // The text is only given away by a spoiler; "NSFW" on the card is warning
  // enough for words.
  const bodyHidden = post.isSpoiler && settings.blurSpoilers;

  // "+N new" since your last visit to this thread (RIF-style).
  const visit = getVisit(post.id);
  const grownComments = visit ? post.commentCount - visit.commentCount : 0;

  // Same origin key as the drawer and the Reel's tag (reelSourceTag). With
  // the tag shown, the name drops its "@home" — the pill already says it.
  const originLabel = originKeyOf({
    source: post.source,
    instance: post.instance,
    handle: post.community.handle,
  });
  // One site, and "HN" is short for its name: the tag stands in for both.
  const tagIsName = showSource && post.source === "hn";
  // A Hacker News job ad takes no votes and no comments: nothing to count.
  const jobAd = isJobAd(post);
  const aiChipLabel = aiVerdict
    ? chipLabelFor(aiVerdict.index, showHumanChip)
    : aiPending
      ? "judging"
      : null;

  const voteWord =
    (post.userVote === Vote.Up
      ? ", upvoted"
      : post.userVote === Vote.Down
        ? ", downvoted"
        : "") + (votePending ? ", vote pending" : "");
  // What kind of media the card shows (VoiceOver can't see the thumbnail).
  const mediaKind = isVideo
    ? video?.isGif
      ? "GIF"
      : "Video"
    : isLinkPost
      ? `Link to ${hostname(externalUrl!)}`
      : isGallery
        ? `Gallery, ${galleryImages.length} images`
        : imageUri
          ? isGif
            ? "GIF"
            : "Image"
          : post.poll
            ? "Poll"
            : crossPost
              ? `Crosspost from ${crossPost.community.handle}`
              : "";
  // Title first (A10). A pinned post leads with "Pinned." so the status is
  // heard before the title (and stays a stable, regex-friendly prefix).
  const a11y = [
    post.isStickied ? "Pinned" : "",
    post.title,
    `${post.community.handle}${
      showSource && !tagIsName ? ` on ${originLabel}` : ""
    }, ` +
      spokenRelativeTime(post.createdAt) +
      (post.isNSFW ? ", NSFW" : "") +
      (post.isSpoiler ? ", spoiler" : "") +
      (post.flair?.text ? `, flair: ${post.flair.text}` : ""),
    mediaKind,
    aiChipLabel ? `AI Lens: ${aiChipLabel}` : "",
    [
      post.scoreHidden
        ? ""
        : `${spokenQuantity(post.score, "point")}${voteWord}`,
      jobAd ? "" : spokenQuantity(post.commentCount, "comment"),
      grownComments > 0 ? `${spokenCount(grownComments)} new` : "",
      `by ${post.author.handle}`,
      post.saved ? "saved" : "",
      read ? "read" : "",
    ]
      .filter(Boolean)
      .join(", "),
  ]
    .filter(Boolean)
    .join(". ");

  // VoiceOver can't reach the swipe gestures or the nested community button,
  // so expose them as actions on the card itself.
  const more = onMore ?? openMenu;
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
  // Nested controls hidden inside the single card element (A6).
  const mediaAction = isVideo
    ? "Play video"
    : isLinkPost || (link && !galleryImages.length)
      ? videoLink
        ? "Open video"
        : "Open link"
      : galleryImages.length > 1
        ? "View images"
        : galleryImages.length
          ? "View image"
          : null;
  if (mediaAction) a11yActions.push({ name: "media", label: mediaAction });
  if (companionCount > 0 && onOpenMerged)
    a11yActions.push({ name: "merged", label: "View all discussions" });
  if (crossPost)
    a11yActions.push({ name: "crosspost", label: "Open original post" });
  if (more) a11yActions.push({ name: "more", label: moreLabel });
  const onA11yAction = (name: string) => {
    switch (name) {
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
      case "media":
        markRead();
        if (!isVideo && !isLinkPost && !galleryImages.length && link)
          followLink(link.url);
        else openThumb();
        break;
      case "merged":
        onOpenMerged?.();
        break;
      case "crosspost":
        openCrossPost();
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
    accessibilityState: selected ? { selected: true } : undefined,
    ...a11yActionProps(a11yActions, onA11yAction),
    testID: "post-card",
  };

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
        tagIsName ? { marginLeft: 0 } : null,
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

  // Glyph + short label, contrast-stepped per scheme (AiLensChip). It sits
  // at the trailing end of the header, so a verdict arriving takes free
  // space instead of shifting the community/time; the card's a11y label
  // already says "AI Lens: …", so the chip itself is silent.
  const aiChip = aiChipLabel ? (
    <AiLensChip
      kind={aiVerdict ? "verdict" : "pending"}
      index={aiVerdict?.index}
      label={aiChipLabel}
      itemKey={post.id}
      style={styles.aiChip}
    />
  ) : null;

  // A read post steps back: grey title, faded picture. The score, the vote
  // and the "+N new" count keep their colour, since those are why you'd
  // come back.
  const titleColor = read ? t.colors.textTertiary : t.colors.text;
  const readMedia = read ? { opacity: READ_MEDIA_OPACITY } : null;

  const header = (
    <View
      style={styles.headerRow}
      importantForAccessibility="no-hide-descendants"
    >
      <Pressable
        onPress={
          onOpenCommunity ? () => onOpenCommunity(post.community) : undefined
        }
        {...hold}
        disabled={!onOpenCommunity}
        hitSlop={6}
        style={{ flexDirection: "row", alignItems: "center", flexShrink: 1 }}
      >
        {tagIsName ? (
          sourceTag
        ) : (
          <>
            <CommunityHeaderIcon
              community={post.community}
              source={post.source}
              resolve={resolveCommunityIcon}
            />
            <Text
              style={[
                t.type.label,
                {
                  color: read ? t.colors.textSecondary : t.colors.text,
                  flexShrink: 1,
                },
              ]}
              numberOfLines={1}
            >
              {communityLabel}
            </Text>
          </>
        )}
      </Pressable>
      {tagIsName ? null : sourceTag}
      <View style={styles.headerTrail}>
        <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
          · {relativeTime(post.createdAt)}
        </Text>
        {post.isStickied ? (
          <Ionicons
            name="pin"
            size={12}
            color={pinColor}
            style={{ marginLeft: 6 }}
          />
        ) : null}
      </View>
      {aiChip}
    </View>
  );

  // Compact has no room for a link's chip, so its site goes by the author.
  const byline =
    compact && linkHost ? `${linkHost} · ${post.author.handle}` : undefined;

  // Said on every card, blurred picture or not: a text post, a link, or
  // anything with blurring turned off gave no warning before you opened it.
  const tags = [
    ...(post.isNSFW ? [{ label: "NSFW", color: t.colors.danger }] : []),
    ...(post.isSpoiler
      ? [{ label: "SPOILER", color: t.colors.textSecondary }]
      : []),
  ].map(({ label, color }) => (
    <View
      key={label}
      style={[styles.tag, { borderColor: color }]}
      testID={`post-card-tag-${label.toLowerCase()}`}
    >
      <Text
        style={[t.type.micro, styles.sourceTagText, { color }]}
        maxFontSizeMultiplier={t.maxFontScale.micro}
      >
        {label}
      </Text>
    </View>
  ));

  // Your vote, at a glance: the score takes the vote colour.
  const scoreColor =
    post.userVote === Vote.Up
      ? t.colors.upvoteText
      : post.userVote === Vote.Down
        ? t.colors.downvoteText
        : t.colors.textSecondary;
  const footer = (
    <View
      style={[styles.footer, compact ? null : { marginTop: t.spacing.md }]}
      importantForAccessibility="no-hide-descendants"
    >
      {jobAd ? null : (
        <>
          <ScoreArrow
            postId={post.id}
            vote={post.userVote}
            color={scoreColor}
          />
          <Text style={[t.type.label, { color: scoreColor }]}>
            {post.scoreHidden
              ? "• points"
              : compactQuantity(post.score, "point")}
          </Text>
        </>
      )}
      {votePending ? (
        <Icon
          testID="post-vote-pending"
          name="time-outline"
          size={t.iconSize.xs}
          color={t.colors.textTertiary}
          style={{ marginLeft: t.spacing.xxs }}
        />
      ) : null}
      <View
        style={[
          styles.stat,
          { marginLeft: compact ? t.spacing.md : t.spacing.lg },
          jobAd ? styles.none : null,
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
        {grownComments > 0 ? (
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
            +{compactNumber(grownComments)}
          </Text>
        ) : null}
      </View>
      {post.saved ? (
        <Ionicons
          name="bookmark"
          size={t.iconSize.xs}
          color={t.colors.accentText}
          style={{ marginLeft: compact ? t.spacing.md : t.spacing.lg }}
        />
      ) : null}
      {compact && tags.length ? (
        <View style={styles.compactTags}>{tags}</View>
      ) : null}
      <View style={{ flex: 1 }} />
      <Text
        style={[
          t.type.small,
          { color: t.colors.textTertiary, flexShrink: 1, marginLeft: 8 },
        ]}
        numberOfLines={1}
      >
        {byline ?? post.author.handle}
      </Text>
    </View>
  );

  // Server flair colours are arbitrary: on a server fill, use the legible
  // ink for that fill; on our surface, step the server ink to 4.5:1.
  const flairBg = post.flair?.backgroundColor;
  const flairHex = flairBg && /^#[0-9a-f]{6}$/i.test(flairBg) ? flairBg : null;
  const flairFill = flairHex ?? t.colors.bgElevated;
  const flairInk = flairHex
    ? readableOn(flairHex)
    : post.flair?.textColor
      ? readableText(post.flair.textColor, t.colors)
      : t.colors.textSecondary;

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
    const thumbUri = compactThumbUri;
    return (
      <Pressable onPress={onPress} {...hold} {...cardA11y} style={cardStyle}>
        <View style={styles.compactRow}>
          <View style={styles.compactMain}>
            {header}
            <Text
              style={[t.type.headline, { color: titleColor, marginTop: 4 }]}
              numberOfLines={settings.titleMaxLines}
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
              {...hold}
              accessibilityRole={isLinkPost ? "link" : "imagebutton"}
              accessibilityLabel={thumbA11y}
              style={[styles.compactThumbWrap, readMedia]}
            >
              {packImg.missing ? (
                <NotInPack
                  compact
                  style={[styles.compactThumb, { borderRadius: t.radius.md }]}
                />
              ) : (
                <Image
                  source={{ uri: packImg.uri }}
                  // expo-image never blurs the placeholder — none while obscured.
                  placeholder={
                    !obscured && packImg.placeholder
                      ? { uri: packImg.placeholder }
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
                  onError={packImg.onError}
                  recyclingKey={post.id}
                  blurRadius={obscured ? 30 : 0}
                  cachePolicy="memory-disk"
                  transition={150}
                />
              )}
              {obscured && !packImg.missing ? (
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
              ) : ((isVideo && !isGif) || videoLink) && !packImg.missing ? (
                <View
                  style={styles.compactPlay}
                  pointerEvents="none"
                  testID="post-card-play"
                >
                  <View
                    style={[
                      styles.compactPlayDisc,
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
              {packImg.missing ? null : isLinkPost ? (
                <MediaBadge
                  compact
                  corner="bottomRight"
                  icon="link"
                  testID="post-card-link-badge"
                />
              ) : isGallery ? (
                <MediaBadge
                  compact
                  corner="bottomRight"
                  icon="copy-outline"
                  label={String(galleryImages.length)}
                  testID="post-card-gallery-badge"
                />
              ) : isGif && !obscured ? (
                <MediaBadge compact corner="bottomRight" label="GIF" />
              ) : null}
            </Pressable>
          ) : link ? (
            <Pressable
              onPress={() => followLink(link.url)}
              accessibilityRole="link"
              {...hold}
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
    <Pressable onPress={onPress} {...hold} {...cardA11y} style={cardStyle}>
      {header}

      <Text
        style={[t.type.title, { color: titleColor, marginTop: t.spacing.sm }]}
        numberOfLines={settings.titleMaxLines}
        testID="post-card-title"
      >
        {post.title}
      </Text>

      {tags.length || post.flair?.text ? (
        <View style={styles.tagRow}>
          {tags}
          {post.flair?.text ? (
            <View
              style={[
                styles.flair,
                {
                  backgroundColor: flairFill,
                  borderColor: t.colors.border,
                },
              ]}
            >
              <Text
                style={[t.type.small, { color: flairInk }]}
                numberOfLines={1}
              >
                {post.flair.text}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {isVideo ? (
        <View style={{ marginTop: t.spacing.md }}>
          <InlineVideo
            // Lists recycle cards: "playing" belongs to the post, not the row.
            key={post.id}
            itemId={post.id}
            uri={videoUri!}
            fallbackUri={isHttpUrl(video?.url) ? video!.url : undefined}
            poster={videoPoster}
            otherPoster={videoPosterSrc?.other}
            aspectRatio={clampRatio(mediaAspectRatio(video))}
            obscured={obscured}
            obscureLabel={obscureLabel}
            onStart={markRead}
            onLongPress={onLongPress}
            autoplay={settings.autoplayVideo}
            gif={!!video?.isGif}
          />
        </View>
      ) : imageUri ? (
        <Pressable
          onPress={openThumb}
          {...hold}
          accessibilityRole={isLinkPost ? "link" : "imagebutton"}
          accessibilityLabel={post.isNSFW ? `${thumbA11y}, NSFW` : thumbA11y}
          style={[{ marginTop: t.spacing.md }, readMedia]}
        >
          {packImg.missing ? (
            <NotInPack
              style={[
                styles.image,
                {
                  aspectRatio: clampRatio(imageAspect),
                  maxHeight: maxImageH,
                  borderRadius: t.radius.md,
                },
              ]}
            />
          ) : (
            <Image
              source={{ uri: packImg.uri }}
              // expo-image never blurs the placeholder — none while obscured.
              placeholder={
                !obscured && packImg.placeholder
                  ? { uri: packImg.placeholder }
                  : undefined
              }
              placeholderContentFit="cover"
              style={[
                styles.image,
                {
                  aspectRatio: clampRatio(imageAspect),
                  maxHeight: maxImageH,
                  borderRadius: t.radius.md,
                  backgroundColor: t.colors.skeleton,
                },
              ]}
              contentFit="cover"
              onError={packImg.onError}
              onLoad={measureAspectOnLoad(image)}
              recyclingKey={post.id}
              blurRadius={obscured ? 55 : 0}
              cachePolicy="memory-disk"
              transition={150}
            />
          )}
          {videoLink && !obscured && !packImg.missing ? (
            <PlayBadge testID="post-card-video-link" />
          ) : null}
          {obscured && !packImg.missing ? (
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
          {isGallery && !isLinkPost ? (
            <MediaBadge
              corner="topRight"
              icon="copy-outline"
              label={String(galleryImages.length)}
              testID="post-card-gallery-badge"
            />
          ) : null}
          {packImg.missing ? null : linkHost ? (
            <MediaBadge
              corner="bottomLeft"
              icon="link"
              label={linkHost}
              testID="post-card-link-badge"
            />
          ) : isGif && !obscured ? (
            <MediaBadge corner="bottomLeft" label="GIF" />
          ) : cutOff && !obscured ? (
            <MediaBadge
              corner="bottomRight"
              icon="expand-outline"
              label="Full image"
              testID="post-card-cut-off"
            />
          ) : null}
        </Pressable>
      ) : link ? (
        <Pressable
          onPress={() => followLink(link.url)}
          accessibilityRole="link"
          {...hold}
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
          {linkThumb ? (
            <Image
              source={{ uri: linkThumb }}
              style={styles.linkThumb}
              contentFit="cover"
              onError={linkImg.onError}
              blurRadius={obscured ? 30 : 0}
              recyclingKey={post.id}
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
          {obscured && linkThumb ? (
            <View style={styles.linkObscure} pointerEvents="none">
              <View
                style={[
                  styles.linkThumb,
                  styles.center,
                  { backgroundColor: t.colors.mediaScrim },
                ]}
              >
                <Ionicons
                  name="eye-off"
                  size={t.iconSize.sm}
                  color={t.colors.onMedia}
                />
              </View>
            </View>
          ) : null}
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
      ) : bodyPreview && bodyHidden ? (
        <Text
          style={[
            t.type.body,
            { color: t.colors.textTertiary, marginTop: t.spacing.sm },
          ]}
        >
          Spoiler. Open the post to read it.
        </Text>
      ) : bodyPreview ? (
        <View style={{ marginTop: t.spacing.sm }} pointerEvents="none">
          <Markdown
            source={bodyPreview}
            numberOfLines={3}
            color={read ? t.colors.textTertiary : t.colors.textSecondary}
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
          onPress={openCrossPost}
          onLongPress={onLongPress}
        />
      ) : null}

      {companionsBar}
      {footer}
    </Pressable>
  );
});

/** The arrow by the score, with a small bounce as your vote lands. */
function ScoreArrow({
  postId,
  vote,
  color,
}: {
  postId: string;
  vote: Vote;
  color: string;
}) {
  const t = useTheme();
  const scale = useSharedValue(1);
  const last = React.useRef({ postId, vote });
  React.useEffect(() => {
    const was = last.current;
    last.current = { postId, vote };
    // Lists recycle cards: another post's vote isn't one landing.
    if (was.postId !== postId || was.vote === vote || vote === Vote.None)
      return;
    scale.value = 1.6;
    scale.value = withSpring(1, SPRING.playful);
  }, [postId, vote]);
  const bounce = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  return (
    <Animated.View style={[styles.scoreGlyph, bounce]}>
      <Ionicons
        name={vote === Vote.Down ? "arrow-down" : "arrow-up"}
        size={t.iconSize.xs}
        color={color}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1 },
  headerRow: { flexDirection: "row", alignItems: "center" },
  headerTrail: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: 6,
    flexShrink: 0,
  },
  // Trailing, right-aligned: takes the header's free space when it lands.
  aiChip: { marginLeft: "auto", paddingLeft: 6 },
  none: { display: "none" },
  sourceTag: {
    marginLeft: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    flexShrink: 0,
    maxWidth: 120,
  },
  sourceTagText: { letterSpacing: 0.2 },
  scoreGlyph: { marginRight: 2 },
  tagRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 8,
  },
  tag: {
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  flair: {
    maxWidth: "100%",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  image: { width: "100%" },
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
  // Over the thumbnail, which the chip centres in its height.
  linkObscure: {
    position: "absolute",
    left: 8,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  center: { alignItems: "center", justifyContent: "center" },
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
  compactTags: { flexDirection: "row", gap: 6, marginLeft: 12 },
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
  compactPlayDisc: {
    width: 26,
    height: 26,
    borderRadius: radius.pill,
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

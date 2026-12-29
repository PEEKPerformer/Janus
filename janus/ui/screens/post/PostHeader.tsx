import React from "react";
import { Pressable, StyleSheet, View, type Text } from "react-native";
import { Image } from "expo-image";
import type { Post } from "../../../core/model";
import { sourceName } from "../../../core/ids";
import type { Vote } from "../../../core/vote";
import type { UserTag } from "../../../app/userTags";
import { radius, readableText, spacing, useTheme } from "../../theme";
import { sourceIcon, sourceTint } from "../../sourceLook";
import {
  compactNumber,
  relativeTime,
  spokenQuantity,
  spokenRelativeTime,
} from "../../format";
import { isHttpUrl } from "../../links";
import { a11yActionProps } from "../../a11y";
import { isMediaPost } from "../../mediaSize";
import { markdownLinks } from "../../markdownText";
import { useOffline } from "../../hooks";
import { isPackedPost } from "../../../app/offlinePack";
import { JText } from "../../components/JText";
import { Chip } from "../../components/Chip";
import { ListRow } from "../../components/ListRow";
import { Markdown } from "../../components/Markdown";
import { CollapsibleBody } from "../../components/CollapsibleBody";
import { PollView } from "../../components/PollView";
import { CrosspostCard } from "../../components/CrosspostCard";
import { PostMedia } from "./PostMedia";
import { LinkCard } from "./LinkCard";
import { PostActionBar } from "./PostActionBar";
import { SiteBar } from "./SiteBar";
import { isJobAd } from "../../../sources/hn/ids";

/** Stable callbacks for the header (built once per screen). */
export interface PostHeaderActions {
  openCommunity: () => void;
  openAuthor: () => void;
  tagAuthor: () => void;
  openImage: React.ComponentProps<typeof PostMedia>["onOpenImage"];
  checkPost: () => void;
  openCrosspost: (p: Post) => void;
  openDiscussions: () => void;
  vote: (next: Vote) => void;
  reply: () => void;
  toggleSave: () => void;
  share: () => void;
  /** The post on its own site. */
  openSite: () => void;
  openHackerNews: () => void;
}

function MicroTag({ label, color }: { label: string; color: string }) {
  return (
    <JText
      variant="micro"
      style={[styles.tag, { color, borderColor: color }]}
      numberOfLines={1}
    >
      {label}
    </JText>
  );
}

/**
 * The post at the top of the thread (T22): community · time · tags, author,
 * the title (a header for VoiceOver), media or a link card, the body
 * (clamped only when huge, T23), poll, crosspost, "Discussed in N other
 * communities" (T20), "Discussed on Hacker News", and the vote/comment/save/
 * share bar. Memoized — the header doesn't rebuild on every comment-list
 * render (T10).
 */
export const PostHeader = React.memo(function PostHeader({
  post,
  postBody,
  authorTag,
  blurNsfw,
  blurSpoilers,
  locked,
  pinned,
  vote,
  votePending = false,
  score,
  saved,
  canSave = true,
  allowDownvote,
  canVote,
  replyLocked,
  aiLensOn,
  postAiVerdict,
  companions,
  hackerNewsComments,
  readOnly = false,
  bodyClampHeight,
  actions,
  titleRef,
}: {
  post: Post;
  postBody: string | undefined;
  authorTag?: UserTag;
  blurNsfw: boolean;
  blurSpoilers: boolean;
  locked: boolean;
  pinned: boolean;
  vote: Vote;
  /** The vote is queued in the outbox (offline), not yet sent. */
  votePending?: boolean;
  score: number;
  saved: boolean;
  /** There's an account to save it to (Hacker News' has no such list). */
  canSave?: boolean;
  allowDownvote: boolean;
  canVote: boolean;
  replyLocked: boolean;
  aiLensOn: boolean;
  postAiVerdict: string | null;
  companions: number;
  /** How many comments the link has on Hacker News, when it was found there. */
  hackerNewsComments?: number;
  /** Nothing can be sent to this site from here, signed in or not. */
  readOnly?: boolean;
  /** Clamp the body only past this height (≈2.5 screens). */
  bodyClampHeight: number;
  actions: PostHeaderActions;
  /** The title heading, for VoiceOver focus (the iPad detail pane, A30). */
  titleRef?: React.Ref<Text>;
}) {
  const t = useTheme();
  const sourceColor = sourceTint(t.colors, post.source);
  const edited = !!post.editedAt && post.editedAt > post.createdAt;
  const crossPost =
    post.ext.source === "reddit" ? post.ext.crossPost : undefined;
  const linkUrl =
    post.externalLink ?? post.media.find((m) => m.kind === "link")?.url;
  const offline = useOffline();
  // A text post's picture is one from its text, so show it there, once. (A
  // pack holds only this copy of it.)
  const shownInText =
    post.media.length > 0 &&
    post.media.every((m) => m.fromText) &&
    !(offline && isPackedPost(post.id)) &&
    markdownLinks(postBody ?? "").some(
      (l) => l.kind === "image" && isHttpUrl(l.url),
    );
  const showMedia = (isMediaPost(post) || !linkUrl) && !shownInText;
  const jobAd = isJobAd(post);

  return (
    <View style={{ padding: t.spacing.lg, backgroundColor: t.colors.bg }}>
      <View style={styles.metaRow}>
        <Pressable
          onPress={actions.openCommunity}
          accessibilityRole="button"
          accessibilityLabel={`Open ${post.community.handle}`}
          testID="post-community-link"
          hitSlop={8}
          style={styles.community}
        >
          {isHttpUrl(post.community.icon) ? (
            <Image
              source={{ uri: post.community.icon }}
              style={[styles.avatar, { borderColor: sourceColor }]}
              contentFit="cover"
            />
          ) : (
            <View style={[styles.dot, { backgroundColor: sourceColor }]} />
          )}
          <JText
            variant="label"
            numberOfLines={1}
            style={{ flexShrink: 1, marginLeft: spacing.sm }}
          >
            {post.community.handle}
          </JText>
        </Pressable>
        <JText
          variant="small"
          tone="tertiary"
          numberOfLines={1}
          style={{ marginLeft: 6 }}
          accessibilityLabel={`${spokenRelativeTime(post.createdAt)}${
            edited ? ", edited" : ""
          }`}
        >
          · {relativeTime(post.createdAt)}
          {edited ? " · edited" : ""}
        </JText>
      </View>
      {post.isNSFW || post.isSpoiler || pinned || locked || post.flair?.text ? (
        <View
          style={styles.tags}
          // One stop for all tags (A32), not one per micro badge.
          accessible
          accessibilityLabel={[
            post.isNSFW ? "NSFW" : null,
            post.isSpoiler ? "Spoiler" : null,
            pinned ? "Pinned" : null,
            locked ? "Locked" : null,
            post.flair?.text ? `Flair: ${post.flair.text}` : null,
          ]
            .filter(Boolean)
            .join(", ")}
        >
          {post.isNSFW ? (
            <MicroTag label="NSFW" color={t.colors.danger} />
          ) : null}
          {post.isSpoiler ? (
            <MicroTag label="SPOILER" color={t.colors.warning} />
          ) : null}
          {pinned ? <MicroTag label="PINNED" color={t.colors.success} /> : null}
          {locked ? <MicroTag label="LOCKED" color={t.colors.warning} /> : null}
          {post.flair?.text ? (
            <JText
              variant="micro"
              tone="tertiary"
              numberOfLines={1}
              style={styles.flair}
            >
              {post.flair.text}
            </JText>
          ) : null}
        </View>
      ) : null}
      <Pressable
        onPress={actions.openAuthor}
        onLongPress={actions.tagAuthor}
        accessibilityRole="button"
        accessibilityLabel={`View ${post.author.handle}'s profile${
          authorTag ? `, tagged ${authorTag.label}` : ""
        }`}
        accessibilityHint="Opens their profile"
        {...a11yActionProps([{ name: "tag", label: "Tag user" }], () =>
          actions.tagAuthor(),
        )}
        hitSlop={8}
        style={styles.author}
      >
        <JText
          variant="small"
          tone="accent"
          numberOfLines={1}
          style={{ flexShrink: 1 }}
        >
          by {post.author.handle}
        </JText>
        {authorTag ? (
          <JText
            variant="micro"
            numberOfLines={1}
            style={[
              styles.tag,
              {
                color: readableText(authorTag.color, t.colors),
                borderColor: authorTag.color,
              },
            ]}
          >
            {authorTag.label}
          </JText>
        ) : null}
      </Pressable>

      <JText
        ref={titleRef}
        variant="title"
        accessibilityRole="header"
        testID="post-title"
        style={{
          fontSize: t.type.title.fontSize + 3,
          lineHeight: t.type.title.lineHeight + 4,
          marginTop: t.spacing.sm,
        }}
      >
        {post.title}
      </JText>

      {showMedia ? (
        <PostMedia
          post={post}
          blurNsfw={blurNsfw}
          blurSpoilers={blurSpoilers}
          onOpenImage={actions.openImage}
        />
      ) : null}
      {linkUrl ? (
        <LinkCard
          post={post}
          url={linkUrl}
          blurred={
            (post.isNSFW && blurNsfw) || (post.isSpoiler && blurSpoilers)
          }
        />
      ) : null}

      {postBody?.trim() ? (
        <View style={{ marginTop: t.spacing.md }}>
          <CollapsibleBody collapsedHeight={bodyClampHeight}>
            <Markdown
              source={postBody}
              // As PostMedia does for the post's own picture.
              obscurePictures={
                post.isNSFW && blurNsfw
                  ? "NSFW"
                  : post.isSpoiler && blurSpoilers
                    ? "SPOILER"
                    : undefined
              }
            />
          </CollapsibleBody>
          {aiLensOn ? (
            postAiVerdict ? (
              <View style={styles.aiRow}>
                <JText variant="small" tone="secondary" numberOfLines={2}>
                  AI Lens: {postAiVerdict}
                </JText>
              </View>
            ) : (
              <Chip
                label="AI?"
                icon="scan-outline"
                onPress={actions.checkPost}
                accessibilityLabel="Check whether this post reads AI-written"
                style={styles.aiChip}
              />
            )
          ) : null}
        </View>
      ) : null}

      {post.poll ? <PollView poll={post.poll} /> : null}

      {crossPost ? (
        <CrosspostCard
          post={crossPost}
          onPress={() => actions.openCrosspost(crossPost)}
        />
      ) : null}

      {companions > 0 ? (
        <ListRow
          icon="git-merge-outline"
          title={`Discussed in ${companions} other ${
            companions === 1 ? "community" : "communities"
          }`}
          accessory="chevron"
          onPress={actions.openDiscussions}
          position="only"
          style={{ marginTop: t.spacing.md }}
        />
      ) : null}

      {hackerNewsComments !== undefined ? (
        <ListRow
          icon={sourceIcon("hn")}
          iconTint={t.colors.hn}
          title="Discussed on Hacker News"
          subtitle={`${compactNumber(hackerNewsComments)} ${
            hackerNewsComments === 1 ? "comment" : "comments"
          }`}
          accessibilityLabel={`Discussed on Hacker News, ${spokenQuantity(hackerNewsComments, "comment")}`}
          hint="Opens that thread"
          accessory="chevron"
          onPress={actions.openHackerNews}
          position="only"
          style={{ marginTop: t.spacing.md }}
          testID="post-hacker-news"
        />
      ) : null}

      {readOnly ? (
        <SiteBar
          site={sourceName(post.source)}
          score={jobAd ? undefined : score}
          commentCount={jobAd ? undefined : post.commentCount}
          onOpen={actions.openSite}
          onShare={actions.share}
        />
      ) : (
        <PostActionBar
          score={score}
          vote={vote}
          votePending={votePending}
          scoreHidden={post.scoreHidden}
          // Where nobody can downvote, it's always all of them.
          upvoteRatio={allowDownvote ? post.upvoteRatio : undefined}
          allowDownvote={allowDownvote}
          canVote={canVote}
          commentCount={post.commentCount}
          saved={saved}
          replyLocked={replyLocked}
          onVote={actions.vote}
          onReply={actions.reply}
          onToggleSave={canSave ? actions.toggleSave : undefined}
          onShare={actions.share}
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  metaRow: { flexDirection: "row", alignItems: "center" },
  // minHeight keeps the drawn frame ≥ 28pt; hitSlop takes the touch to 44.
  community: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minHeight: 28,
  },
  dot: { width: 9, height: 9, borderRadius: radius.pill },
  avatar: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 1.5,
  },
  tags: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    marginTop: 6,
    marginLeft: -6,
  },
  tag: {
    marginLeft: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.xs,
    overflow: "hidden",
  },
  flair: { marginLeft: 6, flexShrink: 1 },
  author: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: spacing.xxs,
    minHeight: 28,
  },
  aiRow: { flexDirection: "row", alignItems: "center", marginTop: spacing.sm },
  aiChip: { alignSelf: "flex-start", marginTop: spacing.sm },
});

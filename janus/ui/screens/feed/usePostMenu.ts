import { useEffect, useState } from "react";
import { Share } from "react-native";
import * as Clipboard from "expo-clipboard";

import { useHintSeen } from "../../hooks";
import { markHintSeen } from "../../../app/hints";
import { isOffline } from "../../../app/offline";
import { isReadLater, toggleReadLater } from "../../../app/readLater";
import {
  isPostSeen,
  markPostsSeen,
  markPostsUnseen,
} from "../../../app/seenPosts";
import { viewerStateOf } from "../../../app/viewerPosts";
import {
  followSeries,
  isFollowedSeries,
  looksLikeRecurringTitle,
  unfollowSeries,
} from "../../../app/threadSeries";
import { showToast } from "../../components/Toast";
import type { ActionItem } from "../../components/ActionSheet";
import { postShareUrl } from "../../links";
import { openReportFor } from "../../reportFlow";
import { toggleSavePost, voteOnPost } from "../../postState";
import { Vote } from "../../../core/vote";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Post } from "../../../core/model";
import type { AdapterForEntity } from "./types";

/**
 * The long-press menu over a post. What you do most leads (vote, save), then
 * sharing, this post's place in your feed (read, hidden), its author, and
 * last what you'd rather not hit by accident: mutes and Report. For the
 * gallery grid, which has no swipes, it's the only way to vote or save
 * without opening the post.
 *
 * Its items are built only while a post is open in the menu, and read your
 * vote, Read Later and followed-series state at that render. Opening the menu retires the
 * one-time `feed.longPress` tip — a hint SHARED on purpose across mounted
 * feeds (marking it on a pushed Community screen hides the root's tip).
 * `openMenu` is the raw state setter (stable; the row actions memo needs it).
 */
export function usePostMenu({
  adapterForEntity,
  reddit,
  muteCommunity,
  muteUser,
  openMultiPicker,
  onSeriesChanged,
  allowDownvote = () => true,
  openAuthor,
  cardOf = (p) => [p],
  hidePost,
  showsVotes = true,
}: {
  adapterForEntity: AdapterForEntity;
  reddit: SourceAdapter;
  muteCommunity: (p: Post) => void;
  muteUser: (p: Post) => void;
  openMultiPicker: (c: Pick<Community, "id" | "handle">) => Promise<void>;
  /** A series was (un)followed: the strip should re-read. */
  onSeriesChanged: () => void;
  /** Some Lemmy instances (Hexbear) take no downvotes. */
  allowDownvote?: (p: Post) => boolean;
  /** "View u/name". Omitted: not offered. */
  openAuthor?: (p: Post) => void;
  /** A post with the copies folded into its card: read and unread as one. */
  cardOf?: (p: Post) => Post[];
  /** "Hide post", for a list that leaves hidden posts out. */
  hidePost?: (p: Post) => void;
  /**
   * The list shows your vote and save on the post. The grid doesn't, so there
   * a toast confirms them.
   */
  showsVotes?: boolean;
}): {
  menuPost: Post | null;
  openMenu: (post: Post | null) => void;
  closeMenu: () => void;
  items: ActionItem[];
  longPressTipSeen: boolean;
} {
  // Long-press context menu over a post.
  const [menuPost, setMenuPost] = useState<Post | null>(null);
  // One-time teach: the long-press menu gates Read Later, series following...
  // Live from the hints store: marking it on a pushed Community screen hides
  // the tip on the root feed underneath too.
  const longPressTipSeen = useHintSeen("feed.longPress");
  useEffect(() => {
    if (menuPost && !longPressTipSeen) markHintSeen("feed.longPress");
  }, [menuPost, longPressTipSeen]);

  const menuItems = (p: Post): ActionItem[] => {
    const url = postShareUrl(p);
    const adapter = adapterForEntity(p);
    const signedIn = !adapter.account.isGuest;
    const mine = viewerStateOf(p);
    const read = isPostSeen(p);
    const confirm = (message: string) => {
      if (!showsVotes)
        showToast({ message, icon: "checkmark-circle", tone: "success" });
    };
    const voteItem = (dir: Vote, name: string, done: string): ActionItem => {
      const cast = mine.userVote === dir;
      return {
        label: cast ? `Remove ${name}` : name[0].toUpperCase() + name.slice(1),
        icon: dir === Vote.Up ? "arrow-up" : "arrow-down",
        onPress: () => {
          confirm(cast ? "Vote removed" : done);
          void voteOnPost(adapter, p, dir);
        },
      };
    };
    const items: ActionItem[] = [
      // Guests can't vote or save, and nobody can vote on an archived post.
      ...(signedIn && p.interactionStatus !== "archived"
        ? [
            voteItem(Vote.Up, "upvote", "Upvoted"),
            ...(allowDownvote(p)
              ? [voteItem(Vote.Down, "downvote", "Downvoted")]
              : []),
          ]
        : []),
      ...(signedIn
        ? [
            {
              label: mine.saved ? "Unsave" : "Save",
              icon: mine.saved
                ? ("bookmark" as const)
                : ("bookmark-outline" as const),
              onPress: () => {
                if (!isOffline())
                  confirm(mine.saved ? "Removed from saved" : "Saved");
                void toggleSavePost(adapter, p);
              },
            },
          ]
        : []),
      {
        label: "Share",
        icon: "share-outline",
        onPress: () =>
          void Share.share({ url, message: `${p.title}\n${url}` }).catch(
            () => {},
          ),
      },
      {
        label: "Copy link",
        icon: "link-outline",
        onPress: () =>
          void Clipboard.setStringAsync(url).then(
            () =>
              showToast({
                message: "Link copied",
                icon: "checkmark-circle",
                tone: "success",
              }),
            () => showToast({ message: "Couldn't copy link", tone: "danger" }),
          ),
      },
      {
        label: isReadLater(p.id) ? "Remove from Read Later" : "Read later",
        icon: isReadLater(p.id) ? "time" : "time-outline",
        onPress: () => {
          const added = toggleReadLater(p);
          showToast({
            message: added ? "Added to Read Later" : "Removed from Read Later",
            icon: added ? "time" : undefined,
            tone: added ? "success" : "default",
            action: {
              label: "Undo",
              onPress: () => void toggleReadLater(p),
            },
          });
        },
      },
      {
        label: read ? "Mark as unread" : "Mark as read",
        icon: read ? "mail-unread-outline" : "checkmark-done-outline",
        onPress: () => (read ? markPostsUnseen : markPostsSeen)(cardOf(p)),
      },
      ...(hidePost
        ? [
            {
              label: "Hide post",
              icon: "close-circle-outline" as const,
              onPress: () => hidePost(p),
            },
          ]
        : []),
      // Megathread subs only: follow "Daily Question Thread"-style series.
      // Gated so one-off posts don't grow a meaningless follow action.
      ...(isFollowedSeries(p.community.id, p.title) ||
      looksLikeRecurringTitle(p.title)
        ? [
            {
              label: isFollowedSeries(p.community.id, p.title)
                ? "Unfollow thread series"
                : "Follow thread series",
              icon: "calendar-outline" as const,
              onPress: () => {
                if (isFollowedSeries(p.community.id, p.title)) {
                  unfollowSeries(p.community.id, p.title);
                } else {
                  followSeries(p);
                }
                onSeriesChanged();
              },
            },
          ]
        : []),
      ...(openAuthor && p.author.username !== "[deleted]"
        ? [
            {
              label: `View ${p.author.handle}`,
              icon: "person-circle-outline" as const,
              onPress: () => openAuthor(p),
            },
          ]
        : []),
      {
        label: `Mute ${p.community.handle}`,
        icon: "eye-off-outline",
        onPress: () => muteCommunity(p),
      },
      {
        label: `Mute ${p.author.handle}`,
        icon: "person-remove-outline",
        onPress: () => muteUser(p),
      },
    ];
    if (
      p.source === "reddit" &&
      !reddit.account.isGuest &&
      reddit.addToMultireddit
    ) {
      items.push({
        label: "Add to multireddit",
        icon: "albums-outline",
        onPress: () => void openMultiPicker(p.community),
      });
    }
    if (signedIn && adapter.reportContent) {
      items.push({
        label: "Report",
        icon: "flag-outline",
        destructive: true,
        // The adapter-aware sheet: community rules, Reddit's rule_reason,
        // the source's reason limit.
        onPress: () =>
          openReportFor({
            kind: "post",
            target: p.id,
            adapter: adapterForEntity(p),
            community: p.community,
          }),
      });
    }
    return items;
  };

  return {
    menuPost,
    openMenu: setMenuPost,
    closeMenu: () => setMenuPost(null),
    items: menuPost ? menuItems(menuPost) : [],
    longPressTipSeen,
  };
}

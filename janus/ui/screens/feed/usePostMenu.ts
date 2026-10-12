import { useEffect, useState } from "react";
import { Share } from "react-native";
import * as Clipboard from "expo-clipboard";

import { useHintSeen } from "../../hooks";
import { markHintSeen } from "../../../app/hints";
import { isReadLater, toggleReadLater } from "../../../app/readLater";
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
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Post } from "../../../core/model";
import type { AdapterForEntity } from "./types";

/**
 * The long-press menu over a post: Share, Copy link, Read Later, follow a
 * thread series, mute community/user, add to multireddit, Report.
 *
 * Its items are built only while a post is open in the menu, and read Read
 * Later / followed-series state at that render. Opening the menu retires the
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
}: {
  adapterForEntity: AdapterForEntity;
  reddit: SourceAdapter;
  muteCommunity: (p: Post) => void;
  muteUser: (p: Post) => void;
  openMultiPicker: (c: Pick<Community, "id" | "handle">) => Promise<void>;
  /** A series was (un)followed: the strip should re-read. */
  onSeriesChanged: () => void;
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
    const items: ActionItem[] = [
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

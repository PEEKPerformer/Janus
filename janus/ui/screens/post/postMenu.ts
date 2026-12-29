/**
 * The thread's "More" menu (nav-bar ⋯, T4): everything that used to crowd the
 * post footer and comments toolbar. Pure, so the gating unit-tests.
 */
import type { ActionItem } from "../../components/ActionSheet";

export interface PostMenuState {
  queued: boolean;
  live: boolean;
  hasBody: boolean;
  /** AI Lens is installed and ready. */
  aiLensOn: boolean;
  aiScanning: boolean;
  /** Same content posted in N other communities (MergedDiscussion). */
  companions: number;
  canReport: boolean;
  canModerate: boolean;
  isOwn: boolean;
  /** Where the clip came from ("redgifs.com"), when this is a copy of it. */
  original?: string;
  /** That copy is a silent loop, whatever the original has. */
  silentCopy?: boolean;
  /** The author's handle (absent: deleted). */
  author?: string;
  /** You've muted the author (on this device). */
  authorMuted?: boolean;
}

export interface PostMenuHandlers {
  toggleReadLater: () => void;
  share: () => void;
  copyLink: () => void;
  openInBrowser: () => void;
  selectText: () => void;
  toggleLive: () => void;
  scanThread: () => void;
  otherDiscussions: () => void;
  report: () => void;
  /** Mute the author, or unmute them. */
  muteAuthor?: () => void;
  moderate: () => void;
  edit: () => void;
  remove: () => void;
  openOriginal?: () => void;
}

export function postMenuItems(
  s: PostMenuState,
  on: PostMenuHandlers,
): ActionItem[] {
  const items: ActionItem[] = [
    {
      label: "Read later",
      icon: s.queued ? "time" : "time-outline",
      selected: s.queued,
      onPress: on.toggleReadLater,
    },
    { label: "Share post", icon: "share-outline", onPress: on.share },
    { label: "Copy link", icon: "link-outline", onPress: on.copyLink },
    {
      label: "Open in browser",
      icon: "globe-outline",
      onPress: on.openInBrowser,
    },
  ];
  if (s.original && on.openOriginal)
    items.push({
      label: `Open on ${s.original}`,
      icon: "open-outline",
      subtitle: s.silentCopy ? "Reddit's copy has no sound" : undefined,
      onPress: on.openOriginal,
    });
  if (s.hasBody)
    items.push({
      label: "Select text",
      icon: "text-outline",
      onPress: on.selectText,
    });
  items.push({
    label: "Live mode",
    icon: "radio-outline",
    subtitle: "Refresh comments automatically",
    selected: s.live,
    onPress: on.toggleLive,
  });
  if (s.aiLensOn)
    items.push({
      label: s.aiScanning ? "Stop AI Lens scan" : "Scan thread with AI Lens",
      icon: "scan-outline",
      onPress: on.scanThread,
    });
  if (s.companions > 0)
    items.push({
      label: "Other discussions",
      icon: "git-merge-outline",
      subtitle: `Discussed in ${s.companions} other ${
        s.companions === 1 ? "community" : "communities"
      }`,
      onPress: on.otherDiscussions,
    });
  if (s.author && on.muteAuthor && !s.isOwn)
    items.push({
      label: `${s.authorMuted ? "Unmute" : "Mute"} ${s.author}`,
      icon: s.authorMuted ? "person-add-outline" : "person-remove-outline",
      onPress: on.muteAuthor,
    });
  if (s.canReport && !s.isOwn)
    items.push({
      label: "Report post",
      icon: "flag-outline",
      onPress: on.report,
    });
  if (s.canModerate)
    items.push({
      label: "Moderate post",
      icon: "shield-outline",
      onPress: on.moderate,
    });
  if (s.isOwn) {
    items.push({
      label: "Edit post",
      icon: "create-outline",
      onPress: on.edit,
    });
    items.push({
      label: "Delete post",
      icon: "trash-outline",
      destructive: true,
      onPress: on.remove,
    });
  }
  return items;
}

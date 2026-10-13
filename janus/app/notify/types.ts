import type { Notification, NotificationKind } from "../../core/model";

/**
 * Local-tier inbox notifications (no server): a shared poller over every
 * signed-in account, a per-account seen-ledger so nothing alerts twice, then
 * an in-app toast / "while you were away" digest in the foreground and local
 * notifications from opportunistic background fetch.
 */

/** The three things you can be notified about, per account. */
export type NotifyKind = "replies" | "mentions" | "messages";

export const NOTIFY_KINDS: readonly NotifyKind[] = [
  "replies",
  "mentions",
  "messages",
];

/** Which inbox kinds map to which toggle. Mod actions etc. never alert. */
export function notifyKindOf(kind: NotificationKind): NotifyKind | null {
  switch (kind) {
    case "commentReply":
    case "postReply":
      return "replies";
    case "mention":
      return "mentions";
    case "privateMessage":
      return "messages";
    default:
      return null;
  }
}

export type AccountNotifyPrefs = Record<NotifyKind, boolean>;

/** How much of an item a notification on the lock screen reveals. */
export type NotifyContent = "full" | "sender" | "count";

export interface QuietHours {
  enabled: boolean;
  /** Minutes after local midnight. start > end wraps past midnight. */
  start: number;
  end: number;
}

export interface NotifyPrefs {
  /** Master switch: system notifications + background checks. */
  enabled: boolean;
  /** Per-account toggles (JanusId of the account → kinds). Missing = all on. */
  accounts: Record<string, AccountNotifyPrefs>;
  content: NotifyContent;
  quietHours: QuietHours;
  /** In-app toast for new items while you're using Janus. */
  inAppBanners: boolean;
  /** "While you were away" card after ≥30 min. */
  digest: boolean;
}

export const DEFAULT_ACCOUNT_PREFS: AccountNotifyPrefs = {
  replies: true,
  mentions: true,
  messages: true,
};

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  enabled: false,
  accounts: {},
  content: "full",
  quietHours: { enabled: false, start: 22 * 60, end: 7 * 60 },
  inAppBanners: true,
  digest: true,
};

/** A new inbox item for one account, ready to surface. */
export interface FreshItem {
  accountId: string;
  /** "u/alice" / "alice@lemmy.world" — names the account in titles. */
  accountLabel: string;
  kind: NotifyKind;
  item: Notification;
}

import * as Notifications from "expo-notifications";
import { requireOptionalNativeModule } from "expo-modules-core";

import type { Notification } from "../../core/model";
import { buildQuery } from "../deepLinks";
import { notificationTarget } from "../inboxTarget";
import type { FreshItem, NotifyContent } from "./types";

/**
 * Turning fresh inbox items into notification content (pure), and the only
 * code that talks to the notification system: permission, posting, the icon
 * badge, the foreground presentation rule. Everything else in notify/ is
 * testable without native modules.
 */

export const EXCERPT_MAX = 180;
/** Past this many new items for one account, post the newest few + a summary. */
export const PER_ACCOUNT_DETAILED = 3;

export interface LocalContent {
  /** The notification id (the inbox item's JanusId), so a repost replaces. */
  identifier: string;
  title: string;
  subtitle?: string;
  body: string;
  /** Notification Center stacks one thread per account. */
  threadIdentifier: string;
  /** "N more notifications from <summaryArgument>". */
  summaryArgument: string;
  /** Lands in userInfo; `url` is routed by DeepLinkHandler on tap. */
  data: Record<string, string>;
  passive: boolean;
}

/** Plain, single-line excerpt of an inbox item's text. */
export function excerpt(n: Notification, max = EXCERPT_MAX): string {
  const raw = n.body.text ?? n.body.markdown ?? "";
  const flat = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function sender(n: Notification): string {
  if (!n.author) return "Someone";
  return n.source === "reddit" ? `u/${n.author.username}` : n.author.handle;
}

/** "u/alice replied to your comment", "bob@lemmy.ml mentioned you". */
export function actionLine(n: Notification): string {
  const who = sender(n);
  switch (n.kind) {
    case "commentReply":
      return `${who} replied to your comment`;
    case "postReply":
      return `${who} replied to your post`;
    case "mention":
      return `${who} mentioned you`;
    case "privateMessage":
      return `Message from ${who}`;
    default:
      return `${who}: new activity`;
  }
}

const COUNT_TITLE = {
  replies: ["New reply", "new replies"],
  mentions: ["New mention", "new mentions"],
  messages: ["New message", "new messages"],
} as const;

/**
 * The deep link a notification opens: the thread at the comment, or the DM
 * conversation, marking the item read on the way (see DeepLinkHandler).
 */
export function notificationUrl(f: FreshItem): string {
  const n = f.item;
  const base = { account: f.accountId, id: n.id };
  if (n.kind === "privateMessage" && n.author)
    return `janus://inbox/open?${buildQuery({
      ...base,
      dm: n.author.id,
      handle: n.author.handle,
    })}`;
  const target = notificationTarget(n);
  return `janus://inbox/open?${buildQuery({
    ...base,
    post: target?.postId,
    comment: target?.commentId,
  })}`;
}

/**
 * One item's notification at a content level:
 *  - full: who did what, the post title (or the account, when several are
 *    signed in), and the text;
 *  - sender: who did what, no text;
 *  - count: "New reply" — nothing about who or what.
 */
export function contentFor(
  f: FreshItem,
  level: NotifyContent,
  opts: { multiAccount: boolean; passive: boolean },
): LocalContent {
  const n = f.item;
  const common = {
    identifier: n.id,
    threadIdentifier: f.accountId,
    summaryArgument: f.accountLabel,
    data: { url: notificationUrl(f), accountId: f.accountId, id: n.id },
    passive: opts.passive,
  };
  if (level === "count")
    return {
      ...common,
      title: COUNT_TITLE[f.kind][0],
      subtitle: opts.multiAccount ? f.accountLabel : undefined,
      body: "",
    };
  const subtitle = opts.multiAccount
    ? f.accountLabel
    : n.kind !== "privateMessage"
      ? n.subject
      : undefined;
  return {
    ...common,
    title: actionLine(n),
    subtitle: subtitle || undefined,
    body: level === "full" ? excerpt(n) : "",
  };
}

/**
 * The notifications for one background pass: per account, the newest
 * {@link PER_ACCOUNT_DETAILED} items individually and, past that, one summary
 * ("4 more replies and messages for u/you") that opens the Inbox.
 */
export function planNotifications(
  fresh: readonly FreshItem[],
  level: NotifyContent,
  opts: { passive: boolean; now: number },
): LocalContent[] {
  const byAccount = new Map<string, FreshItem[]>();
  for (const f of fresh) {
    const list = byAccount.get(f.accountId) ?? [];
    list.push(f);
    byAccount.set(f.accountId, list);
  }
  const multiAccount = byAccount.size > 1;
  const out: LocalContent[] = [];
  for (const [accountId, items] of byAccount) {
    const newest = [...items].sort(
      (a, b) => b.item.createdAt - a.item.createdAt,
    );
    const detailed = newest.slice(0, PER_ACCOUNT_DETAILED);
    for (const f of detailed)
      out.push(contentFor(f, level, { multiAccount, passive: opts.passive }));
    const rest = newest.slice(PER_ACCOUNT_DETAILED);
    if (rest.length === 0) continue;
    const kinds = [...new Set(rest.map((f) => f.kind))];
    const what =
      kinds.length === 1 ? COUNT_TITLE[kinds[0]][1] : "notifications";
    out.push({
      identifier: `${accountId}#more#${opts.now}`,
      title: `${rest.length} more ${what}`,
      subtitle: multiAccount ? newest[0].accountLabel : undefined,
      body: "",
      threadIdentifier: accountId,
      summaryArgument: newest[0].accountLabel,
      data: { url: "janus://inbox", accountId },
      passive: opts.passive,
    });
  }
  return out;
}

// --- The notification system -------------------------------------------------

interface JanusNotifyNative {
  schedule(req: LocalContent & { sound: boolean }): Promise<string>;
  environment(): Promise<Record<string, unknown>>;
}

/** The local module (modules/janus-notify); absent in Jest and old builds. */
export function nativeNotify(): JanusNotifyNative | null {
  try {
    return requireOptionalNativeModule<JanusNotifyNative>("JanusNotify");
  } catch {
    return null;
  }
}

export type PermissionState = "granted" | "denied" | "undetermined";

export async function getPermission(): Promise<PermissionState> {
  try {
    const p = await Notifications.getPermissionsAsync();
    if (p.granted) return "granted";
    return p.canAskAgain === false || p.status === "denied"
      ? "denied"
      : "undetermined";
  } catch {
    return "undetermined";
  }
}

export async function requestPermission(): Promise<PermissionState> {
  try {
    const p = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    if (p.granted) return "granted";
    return p.status === "denied" ? "denied" : "undetermined";
  } catch {
    return "undetermined";
  }
}

/**
 * Post now. Through JanusNotify when present (threads per account, summary
 * text), else expo-notifications (one stack for the app).
 */
export async function postLocal(c: LocalContent): Promise<void> {
  const native = nativeNotify();
  if (native) {
    await native.schedule({ ...c, sound: !c.passive });
    return;
  }
  await Notifications.scheduleNotificationAsync({
    identifier: c.identifier,
    content: {
      title: c.title,
      subtitle: c.subtitle ?? null,
      body: c.body,
      data: c.data,
      sound: c.passive ? false : "default",
      interruptionLevel: c.passive ? "passive" : "active",
    },
    trigger: null,
  });
}

/** The app icon badge = summed unread. Needs permission; never throws. */
export async function setBadge(count: number): Promise<void> {
  try {
    if ((await getPermission()) !== "granted") return;
    await Notifications.setBadgeCountAsync(Math.max(0, count));
  } catch {
    /* badge is cosmetic */
  }
}

/** Clear delivered alerts (the Inbox is open: you've seen them). */
export async function clearDelivered(): Promise<void> {
  try {
    await Notifications.dismissAllNotificationsAsync();
  } catch {
    /* best effort */
  }
}

export const TEST_NOTIFICATION_ID = "janus-test-notification";

/** The Settings page's "Send test notification". */
export function testContent(): LocalContent {
  return {
    identifier: TEST_NOTIFICATION_ID,
    title: "Janus notifications work",
    body: "Replies, mentions and messages will show up like this.",
    threadIdentifier: "janus-test",
    summaryArgument: "Janus",
    data: { url: "janus://settings/notifications", test: "1" },
    passive: false,
  };
}

let handlerInstalled = false;

/**
 * Foreground presentation: Janus surfaces new items in-app (toast, digest),
 * so a notification that arrives while it's open goes to Notification Center
 * quietly — except the test notification, which should visibly work.
 */
export function installForegroundHandler(): void {
  if (handlerInstalled) return;
  handlerInstalled = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async (n) => {
        const test = n.request.content.data?.test === "1";
        return {
          shouldShowBanner: test,
          shouldShowList: true,
          shouldPlaySound: test,
          shouldSetBadge: false,
        };
      },
    });
  } catch {
    /* native module unavailable */
  }
}

/**
 * Tapped notifications: the launch one (cold start) and every later tap.
 * Calls `onUrl` with the notification's deep link.
 */
export function subscribeNotificationTaps(
  onUrl: (url: string) => void,
): () => void {
  const urlOf = (r: Notifications.NotificationResponse | null) => {
    const url = r?.notification.request.content.data?.url;
    return typeof url === "string" ? url : null;
  };
  let sub: { remove: () => void } | null = null;
  try {
    const last = urlOf(Notifications.getLastNotificationResponse());
    if (last) {
      Notifications.clearLastNotificationResponse();
      onUrl(last);
    }
    sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const url = urlOf(r);
      if (url) onUrl(url);
    });
  } catch {
    /* native module unavailable */
  }
  return () => sub?.remove();
}

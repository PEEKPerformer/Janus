import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import type { NavigationContainerRefWithCurrent } from "@react-navigation/native";

import type { RootStackParamList } from "./types";
import { useAdapters } from "./AdapterContext";
import { showToast } from "./components/Toast";
import type { IoniconName } from "./components/IconButton";
import { routeAppUrl } from "./DeepLinkHandler";
import { publishPoll, publishUnread, sameUser } from "./inboxLive";
import { readConditions } from "../app/aiLensConditions";
import { onForeground } from "../app/foregroundClock";
import { INBOX_CACHE, unreadKey } from "../app/userCaches";
import { getLastActiveAt, setLastActiveAt } from "../app/notify/ledger";
import { pollInbox, type PollResult } from "../app/notify/poller";
import { getNotifyPrefs } from "../app/notify/prefs";
import {
  actionLine,
  clearDelivered,
  excerpt,
  installForegroundHandler,
  notificationUrl,
  setBadge,
} from "../app/notify/present";
import { syncBackgroundFetch } from "../app/notify/background";
import {
  notifyKindOf,
  type FreshItem,
  type NotifyKind,
} from "../app/notify/types";

/**
 * The foreground half of local notifications: polls the inbox of every
 * signed-in account while Janus is open and surfaces what's new without
 * system notifications —
 *
 *  - a toast for new items (1–2 named, more as a count), except those the
 *    screen in front lists itself (it catches up on the poll);
 *  - a "While you were away" digest (feed header) when you come back after
 *    ≥ {@link AWAY_MS} to new items;
 *  - the app icon badge = unread total (with notification permission);
 *  - the bell's count (InboxButton) via {@link useLiveUnread}.
 *
 * Polls on launch (after the feed's first load), on return to the
 * foreground, and every {@link INTERVAL_MS} while active ({@link
 * LOW_POWER_INTERVAL_MS} in Low Power Mode). The poller is single-flight and
 * reads page 1 only when a count moved, so a quiet inbox costs one small
 * request per account per tick.
 */
export const INTERVAL_MS = 2 * 60_000;
export const LOW_POWER_INTERVAL_MS = 6 * 60_000;
export const AWAY_MS = 30 * 60_000;
const LAUNCH_DELAY_MS = 4_000;
/** Screens where the "While you were away" card would be redundant. */
const INBOX_ROUTES = new Set(["Inbox", "Messages", "MessageThread"]);

/**
 * Pure: which new items the screen in front doesn't show by itself. Each list
 * catches up on a poll (inboxLive's onInboxPoll), so a toast would only repeat
 * it: Notifications has replies and mentions (and says so itself when they
 * aren't on the tab it shows), Messages has messages, and a conversation has
 * that one person's.
 */
export function offScreen(
  fresh: readonly FreshItem[],
  route: { name: string; params?: object } | undefined,
): FreshItem[] {
  const open =
    route?.name === "MessageThread"
      ? (route.params as RootStackParamList["MessageThread"] | undefined)
          ?.correspondentId
      : undefined;
  return fresh.filter((f) => {
    if (route?.name === "Inbox") return f.kind === "messages";
    if (route?.name === "Messages") return f.kind !== "messages";
    return !open || f.kind !== "messages" || !sameUser(f.item.author?.id, open);
  });
}

export interface InboxDigest {
  /** Unread items that arrived while you were away, per kind. */
  counts: Record<NotifyKind, number>;
  total: number;
  /** Accounts they arrived on ("u/you", "you@lemmy.world"). */
  accounts: string[];
  awayMs: number;
}

/** Pure: the digest for a poll after being away since `since`. */
export function digestFrom(
  result: PollResult,
  since: number,
  awayMs: number,
): InboxDigest | null {
  const counts: Record<NotifyKind, number> = {
    replies: 0,
    mentions: 0,
    messages: 0,
  };
  const accounts: string[] = [];
  for (const acc of result.accounts) {
    let any = false;
    for (const n of acc.items ?? []) {
      const kind = notifyKindOf(n.kind);
      if (!kind || n.read || n.createdAt < since) continue;
      counts[kind]++;
      any = true;
    }
    if (any) accounts.push(acc.accountLabel);
  }
  const total = counts.replies + counts.mentions + counts.messages;
  return total > 0 ? { counts, total, accounts, awayMs } : null;
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** "3 replies · 1 mention · 2 messages". */
export function digestLine(d: InboxDigest): string {
  return [
    d.counts.replies ? plural(d.counts.replies, "reply", "replies") : "",
    d.counts.mentions ? plural(d.counts.mentions, "mention", "mentions") : "",
    d.counts.messages ? plural(d.counts.messages, "message", "messages") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const KIND_ICON: Record<NotifyKind, IoniconName> = {
  replies: "chatbubble-ellipses-outline",
  mentions: "at-outline",
  messages: "mail-outline",
};

/** Pure: the toast for new items (null for none). */
export function toastFor(fresh: readonly FreshItem[]): {
  message: string;
  icon: IoniconName;
  url: string;
  label: string;
} | null {
  if (fresh.length === 0) return null;
  if (fresh.length === 1) {
    const f = fresh[0];
    const text = excerpt(f.item, 80);
    return {
      message: text ? `${actionLine(f.item)}: “${text}”` : actionLine(f.item),
      icon: KIND_ICON[f.kind],
      url: notificationUrl(f),
      label: "View",
    };
  }
  const onlyMessages = fresh.every((f) => f.kind === "messages");
  const message =
    fresh.length === 2
      ? `${actionLine(fresh[0].item)} · ${actionLine(fresh[1].item)}`
      : `${fresh.length} new ${onlyMessages ? "messages" : "notifications"}`;
  return {
    message,
    icon: onlyMessages ? "mail-outline" : "notifications-outline",
    url: onlyMessages ? "janus://messages" : "janus://inbox",
    label: onlyMessages ? "Messages" : "Inbox",
  };
}

// --- Context -------------------------------------------------------------------

interface PollerContextValue {
  digest: InboxDigest | null;
  dismissDigest: () => void;
}

const PollerContext = createContext<PollerContextValue | null>(null);

/** The "While you were away" digest, or null (also outside the service). */
export function useInboxDigest(): PollerContextValue | null {
  return useContext(PollerContext);
}

export function InboxPollerService({
  navRef,
  children,
}: {
  navRef: NavigationContainerRefWithCurrent<RootStackParamList>;
  children: React.ReactNode;
}) {
  const { manager, accountVersion } = useAdapters();
  const [digest, setDigest] = useState<InboxDigest | null>(null);
  const signedIn = useMemo(
    () => manager.signedInAdapters(),
    [manager, accountVersion],
  );
  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;
  // Set on return after ≥ AWAY_MS: the next poll builds the digest.
  const awayRef = useRef<{ since: number; awayMs: number } | null>(null);

  const currentRoute = useCallback(
    () => (navRef.isReady() ? navRef.getCurrentRoute() : undefined),
    [navRef],
  );

  const poll = useCallback(
    async (force = false) => {
      if (AppState.currentState !== "active") return;
      const adapters = signedInRef.current;
      if (adapters.length === 0) return;
      setLastActiveAt(Date.now());
      const result = await pollInbox(adapters, { budgetMs: 15_000, force });
      if (result.skipped) return;
      const total = result.unread.inbox + result.unread.messages;
      const ids = adapters.map((a) => a.account.id);
      const key = unreadKey(ids);
      INBOX_CACHE.write(key, total, result.at);
      publishUnread({ key, total, at: result.at });
      publishPoll(result);

      const prefs = getNotifyPrefs();
      if (prefs.enabled) void setBadge(total);

      const away = awayRef.current;
      awayRef.current = null;
      const route = currentRoute();
      if (away && prefs.digest && !INBOX_ROUTES.has(route?.name ?? "")) {
        const d = digestFrom(result, away.since, away.awayMs);
        if (d) {
          setDigest(d);
          return;
        }
      }
      if (!prefs.inAppBanners) return;
      const toast = toastFor(offScreen(result.fresh, route));
      if (toast)
        showToast({
          message: toast.message,
          icon: toast.icon,
          durationMs: 6000,
          action: { label: toast.label, onPress: () => routeAppUrl(toast.url) },
        });
    },
    [currentRoute],
  );

  // Launch: install the foreground rule, match the background task to the
  // master switch, and treat a cold start after a long gap like a return.
  useEffect(() => {
    installForegroundHandler();
    void syncBackgroundFetch(getNotifyPrefs().enabled);
    const last = getLastActiveAt();
    const now = Date.now();
    if (last && now - last >= AWAY_MS)
      awayRef.current = { since: last, awayMs: now - last };
    const id = setTimeout(() => void poll(), LAUNCH_DELAY_MS);
    return () => clearTimeout(id);
  }, [poll]);

  // A new account set (sign in/out): poll it soon.
  const firstAccounts = useRef(true);
  useEffect(() => {
    if (firstAccounts.current) {
      firstAccounts.current = false;
      return;
    }
    void poll();
  }, [signedIn, poll]);

  // Foreground / background: stamp when you left, digest on a long return.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") setLastActiveAt(Date.now());
    });
    // A real return: "active" also follows every look at Control Center, and
    // each of those would be a request per account.
    const offForeground = onForeground(() => {
      const now = Date.now();
      const last = getLastActiveAt();
      if (last && now - last >= AWAY_MS)
        awayRef.current = { since: last, awayMs: now - last };
      void poll();
    });
    return () => {
      sub.remove();
      offForeground();
    };
  }, [poll]);

  // While active: every 2 min (6 in Low Power Mode).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      const lowPower = readConditions().lowPower;
      timer = setTimeout(
        () => {
          void poll().finally(schedule);
        },
        lowPower ? LOW_POWER_INTERVAL_MS : INTERVAL_MS,
      );
    };
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [poll]);

  // Opening the Inbox: the digest has done its job, delivered alerts are
  // seen, and the list should be current.
  useEffect(() => {
    if (!navRef.addListener) return;
    return navRef.addListener("state", () => {
      const route = currentRoute()?.name;
      if (route !== "Inbox" && route !== "Messages") return;
      setDigest(null);
      if (getNotifyPrefs().enabled) void clearDelivered();
    });
  }, [navRef, currentRoute]);

  const value = useMemo<PollerContextValue>(
    () => ({ digest, dismissDigest: () => setDigest(null) }),
    [digest],
  );
  return (
    <PollerContext.Provider value={value}>{children}</PollerContext.Provider>
  );
}

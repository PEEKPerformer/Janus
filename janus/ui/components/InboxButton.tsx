import React, { useCallback, useContext, useEffect, useRef } from "react";
import { AppState, View } from "react-native";
import { NavigationContext } from "@react-navigation/native";
import { useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useCachedAsync } from "../hooks";
import { INBOX_CACHE, UNREAD_FRESH_MS, unreadKey } from "../../app/userCaches";
import { IconButton } from "./IconButton";
import { useLiveUnread } from "../inboxLive";
import { atPriority } from "../../core/requestBudget";
import { getAccountLedger } from "../../app/notify/ledger";

/** What the poller last read for an account, for when it can't be asked. */
function lastUnread(accountId: string): number {
  const c = getAccountLedger(accountId).counts;
  return c ? c.inbox + c.messages : 0;
}

/**
 * Header bell with an unread badge. Sums unread counts across signed-in sources.
 * Refetches after login (accountVersion), whenever the hosting screen regains
 * focus (e.g. back from the inbox after "Mark all read") and when the app
 * returns to the foreground — but only once the count is older than
 * UNREAD_FRESH_MS (its own disk cache, shared by every mounted bell, or the
 * inbox poller's last read): every pushed screen has a bell, and closing a
 * thread used to cost one unread request per account. Fetches go out at
 * `visible` priority in each origin's request budget. Navigation is injected via `onPress` so it works
 * inside any header; it reads NavigationContext directly so it also renders
 * outside a navigator.
 *
 * The last count is cached on disk (per signed-in account set) and painted on
 * the first render, so the badge doesn't flash 0 on launch; the inbox's mark
 * read / mark all read patch it, so it never resurrects cleared unread.
 *
 * Signed out it renders an inert 44pt spacer (not null) so neighbouring header
 * icons don't shift when an account is added or removed.
 */
export function InboxButton({ onPress }: { onPress: () => void }) {
  const t = useTheme();
  const { manager, accountVersion } = useAdapters();
  const navigation = useContext(NavigationContext);

  // Sum unread across EVERY signed-in account (Reddit + each Lemmy instance).
  const signedIn = manager.signedInAdapters();
  const key =
    signedIn.length > 0 ? unreadKey(signedIn.map((a) => a.account.id)) : null;
  const fetchedAt = useRef(0);
  const { data: unread, reload } = useCachedAsync<number>(
    INBOX_CACHE,
    key,
    UNREAD_FRESH_MS,
    async () => {
      const counts = await Promise.allSettled(
        signedIn.map((a) => atPriority(a, "visible").getUnreadCount()),
      );
      // Nobody answered: that says nothing, so `fallback` keeps the number.
      const [first] = counts;
      if (
        first?.status === "rejected" &&
        counts.every((c) => c.status === "rejected")
      )
        throw first.reason;
      fetchedAt.current = Date.now();
      return counts.reduce(
        (sum, c, i) =>
          sum +
          (c.status === "fulfilled"
            ? c.value
            : lastUnread(signedIn[i].account.id)),
        0,
      );
    },
    [accountVersion],
    // A fresh cached count (another bell's fetch, < UNREAD_FRESH_MS) is used
    // as is: a pushed screen's bell costs no request.
    {
      cacheFirst: true,
      // The number in hand, minus what was read since (see
      // patchInboxReadState). `fetchedAt` stays: this is no newer than what
      // the poller read.
      fallback: () => {
        const held = key
          ? INBOX_CACHE.read<number>(key, Date.now(), UNREAD_FRESH_MS)
          : null;
        return held
          ? held.value
          : signedIn.reduce((sum, a) => sum + lastUnread(a.account.id), 0);
      },
    },
  );
  // The inbox poller (InboxPollerService) checks every couple of minutes;
  // its count wins when it's newer than this button's own fetch.
  const live = useLiveUnread(key);
  const latest = useRef({ key, live });
  latest.current = { key, live };

  /** Refetch unless a count younger than UNREAD_FRESH_MS is in hand. */
  const reloadIfStale = useCallback(() => {
    const { key: k, live: l } = latest.current;
    if (!k) return;
    const now = Date.now();
    if (l && now - l.at < UNREAD_FRESH_MS) return;
    if (INBOX_CACHE.read(k, now, UNREAD_FRESH_MS)?.fresh) return;
    reload();
  }, [reload]);

  // Refresh when the hosting screen is focused again.
  useEffect(() => {
    if (!navigation?.addListener) return;
    return navigation.addListener("focus", reloadIfStale);
  }, [navigation, reloadIfStale]);

  // Refresh when the app comes back to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") reloadIfStale();
    });
    return () => sub.remove();
  }, [reloadIfStale]);

  if (signedIn.length === 0)
    return (
      <View
        testID="inbox-button-placeholder"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={{ width: t.hit, height: t.hit }}
      />
    );
  const count =
    live && live.at > fetchedAt.current ? live.total : (unread ?? 0);

  return (
    <IconButton
      icon="notifications-outline"
      label="Inbox"
      glyphSize={22}
      badge={count > 0 ? count : undefined}
      onPress={onPress}
      testID="inbox-button"
    />
  );
}

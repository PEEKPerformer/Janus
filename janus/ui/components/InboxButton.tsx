import React, { useContext, useEffect, useRef } from "react";
import { AppState, View } from "react-native";
import { NavigationContext } from "@react-navigation/native";
import { useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useCachedAsync } from "../hooks";
import { INBOX_CACHE, UNREAD_FRESH_MS, unreadKey } from "../../app/userCaches";
import { IconButton } from "./IconButton";
import { useLiveUnread } from "../inboxLive";

/**
 * Header bell with an unread badge. Sums unread counts across signed-in sources.
 * Refetches after login (accountVersion), whenever the hosting screen regains
 * focus (e.g. back from the inbox after "Mark all read") and when the app
 * returns to the foreground. Navigation is injected via `onPress` so it works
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
      const counts = await Promise.all(
        signedIn.map((a) => a.getUnreadCount().catch(() => 0)),
      );
      fetchedAt.current = Date.now();
      return counts.reduce((a, b) => a + b, 0);
    },
    [accountVersion],
  );
  // The inbox poller (InboxPollerService) checks every couple of minutes;
  // its count wins when it's newer than this button's own fetch.
  const live = useLiveUnread(key);

  // Refresh when the hosting screen is focused again.
  useEffect(() => {
    if (!navigation?.addListener) return;
    return navigation.addListener("focus", reload);
  }, [navigation, reload]);

  // Refresh when the app comes back to the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") reload();
    });
    return () => sub.remove();
  }, [reload]);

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

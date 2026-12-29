import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Text, View } from "react-native";

import {
  useDrawerMotion,
  type DrawerMotion,
} from "../../components/CommunityDrawer";
import { focusOn } from "../../a11y";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community } from "../../../core/model";
import type { RootStackParamList } from "../../types";
import type { FeedNavigation } from "./types";

export interface FeedDrawerNav {
  settings: () => void;
  readLater: () => void;
  watches: () => void;
  briefing: () => void;
  planeMode: () => void;
  searchScreen: (q: string) => void;
  about: (c: Community) => void;
  profile: (user: RootStackParamList["Profile"]) => void;
  editGroup: (groupId: string) => void;
}

/**
 * The root feed's community drawer: open state, the "focus the jumper"
 * variant (D30), its motion + left-edge pan, and the stable navigation
 * callbacks it takes (D4: the drawer is React.memo'd, so every callback here
 * keeps its identity across feed renders).
 *
 * Called UNCONDITIONALLY on both routes — a pushed Community screen never
 * renders the drawer, but keeps the same hook structure (and
 * `useDrawerMotion`'s effects run in the same order).
 *
 * A3: when the drawer closes, VoiceOver focus returns to the feed header's
 * title (`returnFocusRef`, the element that names the feed just picked) —
 * unless the close navigated away (Settings, Read Later…).
 */
export function useFeedDrawer({
  navigation,
  ownAccount,
}: {
  navigation: FeedNavigation;
  /** The account whose profile the drawer opens (see useFeedSource). */
  ownAccount: SourceAdapter["account"] | undefined;
}): {
  open: boolean;
  focusSearch: boolean;
  onOpenChange: (next: boolean) => void;
  openDrawer: () => void;
  openDrawerSearch: () => void;
  motion: DrawerMotion;
  openOwnProfile: (() => void) | undefined;
  nav: FeedDrawerNav;
  /** Pass as the feed header's `titleRef`. */
  returnFocusRef: RefObject<View | Text | null>;
} {
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Title tap opens the drawer with its "Jump to community…" field focused;
  // the hamburger and the edge swipe open it without (D30).
  const [drawerFocusSearch, setDrawerFocusSearch] = useState(false);
  const onDrawerOpenChange = useCallback((next: boolean) => {
    setDrawerOpen(next);
    if (!next) setDrawerFocusSearch(false);
  }, []);
  const openDrawer = useCallback(() => {
    setDrawerFocusSearch(false);
    setDrawerOpen(true);
  }, []);
  const openDrawerSearch = useCallback(() => {
    setDrawerFocusSearch(true);
    setDrawerOpen(true);
  }, []);
  // The edge swipe lives on the feed content itself (not the drawer's sibling
  // strip, which swallowed taps and scrolls starting in it): this hook owns the
  // drawer's motion and hands us the edge pan to wrap the list with.
  const drawerMotion = useDrawerMotion(drawerOpen, onDrawerOpenChange);

  const returnFocusRef = useRef<View | Text | null>(null);
  const wasOpen = useRef(drawerOpen);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = drawerOpen;
    if (!was || drawerOpen) return;
    // Wait out the slide; skip it when the close pushed another screen.
    const timer = setTimeout(() => {
      if (navigation.isFocused?.() === false) return;
      focusOn(returnFocusRef, 0);
    }, 400);
    return () => clearTimeout(timer);
  }, [drawerOpen]);

  const ownAccountId = ownAccount?.id;
  const ownAccountRef = useRef(ownAccount);
  ownAccountRef.current = ownAccount;
  const openOwnProfile = useMemo(
    () =>
      ownAccountId
        ? () => {
            const a = ownAccountRef.current;
            if (!a) return;
            navigation.navigate("Profile", {
              userId: a.id,
              source: a.source,
              handle: a.source === "reddit" ? `u/${a.username}` : a.username,
            });
          }
        : undefined,
    [ownAccountId, navigation],
  );
  const drawerNav = useMemo(
    () => ({
      settings: () => navigation.navigate("Settings"),
      readLater: () => navigation.navigate("ReadLater"),
      watches: () => navigation.navigate("Watches"),
      briefing: () => navigation.navigate("Briefing"),
      planeMode: () => navigation.navigate("PlaneMode"),
      searchScreen: (q: string) => navigation.navigate("Search", { query: q }),
      about: (c: Community) =>
        navigation.navigate("CommunityAbout", {
          community: c,
          offerPosts: true,
        }),
      profile: ({ userId, source, handle }: RootStackParamList["Profile"]) =>
        navigation.navigate("Profile", { userId, source, handle }),
      editGroup: (groupId: string) =>
        navigation.navigate("SettingsPage", { page: "group", groupId }),
    }),
    [navigation],
  );

  return {
    open: drawerOpen,
    focusSearch: drawerFocusSearch,
    onOpenChange: onDrawerOpenChange,
    openDrawer,
    openDrawerSearch,
    motion: drawerMotion,
    openOwnProfile,
    nav: drawerNav,
    returnFocusRef,
  };
}

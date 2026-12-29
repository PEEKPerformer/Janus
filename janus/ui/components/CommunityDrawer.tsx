import React, {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
} from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import {
  Gesture,
  GestureDetector,
  type PanGesture,
} from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { createMMKV } from "react-native-mmkv";
import { radius, singleLineInputType, useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useHackerNews } from "../useHackerNews";
import { useAsync } from "../hooks";
import { DURATION, SPRING, rubberBand, useReduceMotion } from "../motion";
import { playHaptic } from "../haptics";
import {
  buildOriginChips,
  capOriginChips,
  communityKey,
  filterByOrigin,
  groupByLetter,
  matchesQuery,
  originKeyOf,
  pickActiveCommunities,
  sortCommunities,
} from "../drawerData";
import { useSubscriptions } from "../useSubscriptions";
import { useSettings } from "../SettingsContext";
import {
  MIN_SEARCH_CHARS,
  nameMatchTier,
  useCommunitySearch,
} from "../useCommunitySearch";
import { describeUnsearched } from "../feedFailures";
import { localMatches, returnTarget, type LocalMatch } from "../drawerSearch";
import { useJump, type JumpPlace } from "../jumpTo";
import { useSearchField } from "../useSearchField";
import { isCommunitySnapshot, resolveCommunityRef } from "../communityNav";
import {
  backfillCommunityNsfw,
  frequentHidesNsfw,
  hideFromFavorites,
  loadPinnedAndFrequent,
  pinCommunity,
  subscribeFavorites,
  unhideFavorite,
  unpinCommunity,
  type CommunityVisit,
  type FavoriteEntry,
} from "../../app/communityAffinity";
import { emitSubscriptionChanged } from "../../app/subscriptionEvents";
import { subscriptionOf, withSubscription } from "../../app/communityAbout";
import {
  loadHistoryRanking,
  subscribeHistory,
} from "../../app/historyAffinity";
import {
  jumpLabel,
  parseJump,
  redditJump,
  type JumpTarget,
} from "../../app/jumpTarget";
import { outboxCount } from "../../app/outbox";
import { track } from "../../app/analytics";
import {
  removeGroup,
  saveGroup,
  updateGroup,
  type CommunityAddress,
  type FeedGroup,
} from "../../app/feedGroups";
import { QuickSwitchSheet } from "./QuickSwitchSheet";
import { ActionSheet, type ActionItem } from "./ActionSheet";
import { CommunityRow, DrawerRow, type CommunityRowData } from "./CommunityRow";
import { JumpRow } from "./JumpRow";
import { SectionHeader } from "./SectionHeader";
import { SegmentedControl } from "./SegmentedControl";
import { IconButton, type IoniconName } from "./IconButton";
import { Chip } from "./Chip";
import { Button } from "./Button";
import { JText } from "./JText";
import { SourcePill } from "./SourcePill";
import { ListSkeleton } from "./StateViews";
import { showToast } from "./Toast";
import { a11yActionProps, focusOn, useAnnounce } from "../a11y";
import { Icon } from "./Icon";
import type { Community, Multireddit } from "../../core/model";
import {
  invalidateMultireddits,
  loadMultireddits,
  multisSpec,
  peekExtras,
} from "../../app/communityExtras";
import {
  isAccountSource,
  parseId,
  type JanusId,
  type SourceKind,
} from "../../core/ids";
import { HN_COMMUNITIES, HN_NAME } from "../../sources/hn";
import type { FeedMode } from "../feedSources";
import type { FeedScope } from "../AdapterContext";
import { hasHome } from "../../core/adapter";

/**
 * Typing must pause this long before the jump field's text re-renders the
 * drawer (local filter; the remote search debounces further), so the keys of
 * a fast burst don't each swap the whole list, and the first key's heavy
 * render doesn't compete with UIKit still inserting the rest.
 */
export const JUMP_SETTLE_MS = 150;

/** Width of the left-edge grab strip (the feed's swipe-to-vote must start right of it). */
export const DRAWER_EDGE_WIDTH = 20;
// How far the panel may be over-dragged to the right (rubber-banded).
const OVERDRAG = 40;
// Lists re-fetch on open once they're older than this.
const STALE_MS = 5 * 60 * 1000;
// A–Z headers + scrubber kick in past this many communities.
const SCRUBBER_MIN = 30;
// "Your active communities" shows once the A–Z list is long enough to bury them.
const ACTIVE_MIN = 12;
const FREQUENT_LIMIT = 5;
/** Draw the closed panel this long after launch, once the feed has painted. */
const WARM_AFTER_MS = 2500;

const prefs = createMMKV({ id: "janus.drawer.v1" });
const FREQUENT_COLLAPSED = "frequentCollapsed";
const HN_COLLAPSED = "hnCollapsed";

/**
 * Hacker News' lists, under its name. As in the sort pickers: Top is what's
 * hot there now, Best what got the most votes.
 */
const HN_ICONS: Record<string, IoniconName> = {
  top: "flame-outline",
  new: "sparkles-outline",
  best: "trophy-outline",
  ask: "help-circle-outline",
  show: "construct-outline",
  jobs: "briefcase-outline",
};

const SCOPE_OPTIONS: { id: FeedScope; label: string }[] = [
  { id: "all", label: "All sources" },
  { id: "reddit", label: "Reddit" },
  { id: "lemmy", label: "Lemmy" },
];

export interface CommunityDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: FeedGroup[];
  currentMode: FeedMode;
  currentGroupId?: string;
  /** The selected community OR multireddit id. */
  currentCommunityId?: string;
  /** A community, group or multi is selected, so no feed row is "current". */
  hasActiveSelection: boolean;
  onSelectScope: (mode: FeedMode) => void;
  onSelectGroup: (group: FeedGroup) => void;
  onSelectCommunity: (community: Community) => void;
  /** A Reddit multireddit was tapped (scopes the feed to it). Omit to hide multis. */
  onSelectMulti?: (multi: Multireddit) => void;
  /**
   * A pinned/frequent snapshot that is NOT in your subscriptions was tapped
   * (subscribed ones route through onSelectCommunity with the full object).
   */
  onSelectFavorite: (favorite: CommunityVisit) => void;
  /**
   * @deprecated The drawer's own "Jump to community…" field replaced the
   * picker; accepted so existing callers compile, never called.
   */
  onOpenSearch?: () => void;
  /** Header gear + footer tile. Hidden when omitted. */
  onOpenSettings?: () => void;
  /** Open the signed-in user's own profile (absent when browsing as guest). */
  onOpenProfile?: () => void;
  /** Open the local Read Later queue (works for guests too). */
  onOpenReadLater?: () => void;
  readLaterCount?: number;
  /** Open the saved-searches ("watches") list. */
  onOpenWatches?: () => void;
  /** Open the Briefing (megathread digest). */
  onOpenBriefing?: () => void;
  /** Open Plane Mode (pack threads + images for offline reading). */
  onOpenPlaneMode?: () => void;
  /** Open global search for posts with this query ("Search posts for …" row). */
  onOpenSearchScreen?: (query: string) => void;
  /** Open a community's About page (row long-press menu). */
  onOpenAbout?: (community: Community) => void;
  /** Open a custom feed's own page: its communities, name, delete. */
  onEditGroup?: (groupId: string) => void;
  /** Open someone's profile ("u/name" typed in the jump field). */
  onOpenUser?: (user: {
    userId: JanusId;
    source: SourceKind;
    handle: string;
  }) => void;
  /** When the drawer opens, focus the "Jump to community…" field (title tap). */
  focusSearch?: boolean;
  /** Left-edge swipe-to-open via the drawer's own 20pt strip (default on). */
  edgeSwipeEnabled?: boolean;
  /**
   * Motion owned by the host (from {@link useDrawerMotion}). Lets the host wrap
   * its OWN content in `motion.edgePan`, so the edge swipe lives on the feed
   * itself instead of a sibling strip that swallows taps and scrolls — pass
   * `edgeSwipeEnabled={false}` alongside it.
   */
  motion?: DrawerMotion;
  /**
   * "overlay" (default): the sliding modal panel. "sidebar": a persistent
   * column on iPad's expanded layout (I17) — always live, not modal, no
   * scrim/motion; `open`/`onOpenChange` are ignored and closing is a no-op.
   */
  variant?: "overlay" | "sidebar";
  /** The sidebar's width (variant "sidebar"). */
  width?: number;
  /** Sidebar: each new non-zero value focuses the "Jump to community…" field. */
  focusSearchNonce?: number;
}

export interface DrawerMotion {
  /** Panel translateX: 0 = open, -width = closed. */
  tx: SharedValue<number>;
  /** Panel/scrim opacity (Reduce Motion fades instead of sliding). */
  fade: SharedValue<number>;
  /** Panel width for the current window. */
  width: number;
  /** Set when a gesture already animated the panel, so the open effect doesn't. */
  gestureDriven: React.MutableRefObject<boolean>;
  /**
   * Left-edge pan that drags the closed drawer open with the finger. Its hit
   * area is only the leftmost {@link DRAWER_EDGE_WIDTH}pt of whatever view it
   * wraps; it activates on horizontal movement and fails on vertical, so taps
   * and scrolls that start in the strip pass through to the content.
   */
  edgePan: PanGesture;
  /** Called when an edge swipe starts, before the panel is open. */
  onPull: React.MutableRefObject<() => void>;
}

/**
 * The drawer's motion state + edge-open gesture. The drawer calls it for
 * itself; a host that wants the edge swipe on its own content calls it too
 * and passes the result as `motion`.
 */
export function useDrawerMotion(
  open: boolean,
  onOpenChange: (open: boolean) => void,
): DrawerMotion {
  const { width: winW } = useWindowDimensions();
  const W = Math.round(Math.min(winW * 0.86, 360));
  const tx = useSharedValue(open ? 0 : -W);
  const fade = useSharedValue(open ? 1 : 0);
  const gestureDriven = useRef(false);
  const openChangeRef = useRef(onOpenChange);
  openChangeRef.current = onOpenChange;

  const openFromEdge = useCallback(() => {
    gestureDriven.current = true;
    playHaptic("light");
    openChangeRef.current(true);
  }, []);

  const onPull = useRef<() => void>(() => {});
  const pulled = useCallback(() => onPull.current(), []);

  const edgePan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!open)
        .hitSlop({ left: 0, width: DRAWER_EDGE_WIDTH })
        .activeOffsetX(10)
        .failOffsetY([-12, 12])
        .onStart(() => {
          runOnJS(pulled)();
        })
        .onUpdate((e) => {
          fade.value = 1;
          tx.value = Math.min(0, -W + Math.max(0, e.translationX));
        })
        .onEnd((e, success) => {
          if (success && (e.translationX > W * 0.33 || e.velocityX > 500)) {
            tx.value = withSpring(0, {
              ...SPRING.gentle,
              velocity: e.velocityX,
            });
            runOnJS(openFromEdge)();
          } else {
            tx.value = withSpring(-W, {
              ...SPRING.gentle,
              velocity: e.velocityX,
            });
          }
        }),
    [W, open, openFromEdge, pulled],
  );

  return useMemo(
    () => ({ tx, fade, width: W, gestureDriven, edgePan, onPull }),
    [tx, fade, W, edgePan],
  );
}

type Item =
  | {
      type: "section";
      key: string;
      title: string;
      first?: boolean;
      action?: { label: string; spoken?: string; onPress: () => void };
    }
  | {
      type: "feed";
      key: string;
      mode: FeedMode;
      label: string;
      icon: IoniconName;
      subtitle?: string;
    }
  | { type: "signinFeed"; key: string }
  | { type: "scope"; key: string }
  | { type: "fav"; key: string; fav: FavoriteEntry; frequent: boolean }
  | { type: "sub"; key: string; c: Community; active?: boolean }
  | { type: "remote"; key: string; c: Community }
  | { type: "group"; key: string; g: FeedGroup }
  | { type: "multi"; key: string; m: Multireddit }
  | { type: "hn"; key: string; c: Community }
  | { type: "newFeed"; key: string }
  | { type: "chips"; key: string }
  | { type: "letter"; key: string; letter: string }
  | { type: "activeHeader"; key: string }
  | { type: "skeleton"; key: string }
  | { type: "failure"; key: string; source: SourceKind; instance: string }
  | { type: "guest"; key: string }
  | { type: "note"; key: string; text: string }
  | { type: "searching"; key: string }
  | { type: "searchPosts"; key: string; q: string }
  | { type: "goTo"; key: string; target: JumpTarget };

/** Rows that count as a search hit in the spoken result count (A29). */
const SEARCH_RESULT_TYPES: ReadonlySet<Item["type"]> = new Set([
  "sub",
  "fav",
  "remote",
  "group",
  "multi",
]);

function snapshotOf(c: CommunityRowData) {
  return {
    id: c.id,
    source: c.source,
    instance: c.instance,
    name: c.name,
    handle: c.handle,
    icon: c.icon,
  };
}

function addressOf(c: CommunityRowData): CommunityAddress {
  return c.source === "reddit"
    ? { source: "reddit", name: c.name }
    : c.source === "hn"
      ? // By its id: rows stored before posts knew it are named for the site.
        { source: "hn", name: parseId(c.id as JanusId).nativeId }
      : { source: "lemmy", instance: originKeyOf(c), name: c.name };
}

function sameAddress(a: CommunityAddress, b: CommunityAddress): boolean {
  return (
    a.source === b.source &&
    a.name.toLowerCase() === b.name.toLowerCase() &&
    (a.source === "reddit" ||
      (a.instance ?? "").toLowerCase() === (b.instance ?? "").toLowerCase())
  );
}

/**
 * The community drawer — THE community jumper for the feed (product decision
 * #2). Left-edge swipe or the hamburger opens it; it's controlled by the feed
 * (`open` / `onOpenChange`).
 *
 * Layout (top → bottom):
 *  - Fixed header: account line (→ account switcher) + a separate 44pt
 *    Settings gear.
 *  - Fixed "Jump to community…" field: filters everything below instantly; at
 *    2+ characters adds an "Everywhere" section (Reddit + EVERY Lemmy instance)
 *    and a "Search posts for …" row. An address ("r/pics", "u/spez",
 *    "linux@lemmy.ml", a pasted link) gets a "Go to …" row that needs no search.
 *  - One virtualized FlashList: FEEDS (+ the global source-scope control),
 *    PINNED, FREQUENT (collapsible), CUSTOM FEEDS (groups + multireddits),
 *    HACKER NEWS (collapsible; not there when it's switched off),
 *    COMMUNITIES (N) with origin chips, A–Z sections and a scrubber.
 *  - Fixed footer tiles: Profile, Later, Watches, Briefing, Plane, Settings.
 *
 * Motion: Reanimated + gesture-handler on the UI thread. A 20pt edge pan
 * (horizontal-only, so vertical scrolls fail it) opens with velocity hand-off;
 * the open panel and scrim drag closed; springs come from SPRING; Reduce Motion
 * swaps the slide for a fade. Rows long-press into an action menu.
 */
function CommunityDrawerImpl({
  open,
  onOpenChange,
  groups,
  currentMode,
  currentGroupId,
  currentCommunityId,
  hasActiveSelection,
  onSelectScope,
  onSelectGroup,
  onSelectCommunity,
  onSelectMulti,
  onSelectFavorite,
  onOpenSettings,
  onOpenProfile,
  onOpenReadLater,
  readLaterCount = 0,
  onOpenWatches,
  onOpenBriefing,
  onOpenPlaneMode,
  onOpenSearchScreen,
  onOpenAbout,
  onOpenUser,
  onEditGroup,
  focusSearch = false,
  edgeSwipeEnabled = true,
  motion,
  variant = "overlay",
  width: sidebarWidth = 300,
  focusSearchNonce = 0,
}: CommunityDrawerProps) {
  const t = useTheme();
  const c = t.colors;
  const insets = useSafeAreaInsets();
  // Sidebar (I17): always showing, so its data stays live; never modal.
  const sidebar = variant === "sidebar";
  const live = sidebar || open;
  const sidebarRef = useRef(sidebar);
  sidebarRef.current = sidebar;
  const ownMotion = useDrawerMotion(open, onOpenChange);
  const {
    tx,
    fade,
    width: W,
    gestureDriven,
    edgePan,
    onPull,
  } = motion ?? ownMotion;
  const reduceMotion = useReduceMotion();
  const {
    manager,
    accounts,
    accountVersion,
    requestLogin,
    addLemmyAccount,
    adapterForEntity,
    lemmyAdapters,
    feedScope,
    setFeedScope,
    reloadGroups,
  } = useAdapters();

  const [everOpened, setEverOpened] = useState(live);
  // Drawn ahead of the first open, from what's stored on the phone: the first
  // edge swipe used to pull out a blank panel, and the first tap paid for
  // mounting the whole list mid-slide. The network waits for a real open.
  const [warm, setWarm] = useState(false);
  onPull.current = () => setWarm(true);
  useEffect(() => {
    if (everOpened || sidebarRef.current) return;
    const timer = setTimeout(
      () => startTransition(() => setWarm(true)),
      WARM_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, []);
  const drawn = everOpened || warm;
  const [switchOpen, setSwitchOpen] = useState(false);
  const [menu, setMenu] = useState<{
    title?: string;
    items: ActionItem[];
  } | null>(null);
  const [origin, setOrigin] = useState("all");
  // The jump field is UNCONTROLLED (useSearchField): `query` is its settled
  // text, updated in a transition, so a keystroke never re-renders this
  // drawer synchronously or echoes a stale `value` back over keys UIKit has
  // already accepted (a fast burst kept only "l" of "linux").
  const jump = useSearchField({ debounceMs: JUMP_SETTLE_MS });
  const query = jump.query;
  const [frequentCollapsed, setFrequentCollapsed] = useState(
    () => prefs.getString(FREQUENT_COLLAPSED) === "1",
  );
  const [hnCollapsed, setHnCollapsed] = useState(
    () => prefs.getString(HN_COLLAPSED) === "1",
  );
  const inputRef = jump.inputRef;
  const accountRef = useRef<View>(null);
  const listRef = useRef<FlashListRef<Item>>(null);

  // Latest callbacks for the gesture → JS hops (stable function identities).
  const openChangeRef = useRef(onOpenChange);
  openChangeRef.current = onOpenChange;
  const openRef = useRef(open);
  openRef.current = open;
  // A persistent sidebar has nothing to close: picking a row just selects it.
  const close = useCallback(() => {
    if (!sidebarRef.current) openChangeRef.current(false);
  }, []);
  const choose = (fn: () => void) => {
    fn();
    close();
  };

  // ── Motion ────────────────────────────────────────────────────────────────
  // Only a real open → closed transition dismisses the keyboard: the overlay
  // drawer is remounted closed when the iPad sidebar hides (rotation, Stage
  // Manager resize), and that mount must not kill a keyboard elsewhere.
  const prevOpen = useRef(open);
  useEffect(() => {
    const wasOpen = prevOpen.current;
    prevOpen.current = open;
    // The sidebar doesn't slide, and keeps its query across selections.
    if (sidebarRef.current) {
      setEverOpened(true);
      return;
    }
    if (open) {
      setEverOpened(true);
    } else if (wasOpen) {
      Keyboard.dismiss();
      jump.clear();
    }
    if (gestureDriven.current) {
      gestureDriven.current = false;
      return;
    }
    if (reduceMotion) {
      if (open) {
        tx.value = 0;
        fade.value = withTiming(1, { duration: DURATION.fade });
      } else {
        fade.value = withTiming(0, { duration: DURATION.fade }, (done) => {
          if (done) tx.value = -W;
        });
      }
    } else {
      fade.value = 1;
      tx.value = withSpring(open ? 0 : -W, SPRING.gentle);
    }
    // W is handled by the resize effect below.
  }, [open, reduceMotion]);

  // Rotation / split view: keep a closed panel parked exactly off-screen.
  useEffect(() => {
    if (!open) tx.value = -W;
  }, [W]);

  const closeFromDrag = useCallback(() => {
    gestureDriven.current = true;
    openChangeRef.current(false);
  }, []);

  const makeClosePan = useCallback(
    () =>
      Gesture.Pan()
        .activeOffsetX(-10)
        .failOffsetY([-12, 12])
        .onUpdate((e) => {
          const x = e.translationX;
          tx.value = x <= 0 ? Math.max(-W, x) : rubberBand(x, OVERDRAG);
        })
        .onEnd((e, success) => {
          if (success && (e.translationX < -W * 0.3 || e.velocityX < -500)) {
            tx.value = withSpring(-W, {
              ...SPRING.gentle,
              velocity: e.velocityX,
            });
            runOnJS(closeFromDrag)();
          } else {
            tx.value = withSpring(0, {
              ...SPRING.snappy,
              velocity: e.velocityX,
            });
          }
        }),
    [W, closeFromDrag],
  );
  const panelPan = useMemo(() => makeClosePan(), [makeClosePan]);
  const scrimPan = useMemo(() => makeClosePan(), [makeClosePan]);

  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }],
    opacity: fade.value,
  }));
  const scrimStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, (tx.value + W) / W)) * fade.value,
  }));

  // Title-tap entry: focus the jump field once the panel is in.
  useEffect(() => {
    if (!open || !focusSearch) return;
    const timer = setTimeout(
      () => inputRef.current?.focus(),
      reduceMotion ? 0 : 260,
    );
    return () => clearTimeout(timer);
  }, [open, focusSearch, reduceMotion]);

  // A3: VoiceOver starts on the account row when the panel opens (the title
  // tap's search entry focuses the field itself instead).
  useEffect(() => {
    if (sidebarRef.current || !open || focusSearch) return;
    return focusOn(accountRef, reduceMotion ? 50 : 350);
  }, [open]);

  // Sidebar: the feed title focuses the jump field (no panel to open). Only
  // a NEW nonce counts — the nonce outlives the sidebar (FeedScreen state),
  // so a remount (Hide → Show, rotation) must not grab focus again.
  const seenNonce = useRef(focusSearchNonce);
  useEffect(() => {
    if (focusSearchNonce === seenNonce.current) return;
    seenNonce.current = focusSearchNonce;
    if (!sidebarRef.current || !focusSearchNonce) return;
    inputRef.current?.focus();
  }, [focusSearchNonce]);

  // ── Data ──────────────────────────────────────────────────────────────────
  const subsState = useSubscriptions({
    enabled: everOpened,
    active: live,
    peek: warm,
  });
  const { subscriptions, failed, reload: reloadSubs, patch } = subsState;
  const subsById = useMemo(
    () => new Map<string, Community>(subscriptions.map((s) => [s.id, s])),
    [subscriptions],
  );

  // Favorites: manual pins, then usage-ranked auto picks. Re-read on each open
  // and after any pin/hide (the always-open sidebar: on each selection).
  // NSFW communities stay out of Frequent per Sensitive Content settings;
  // visits recorded before the NSFW flag existed learn it from the
  // subscription list already in hand first (no network).
  // Learned post/comment/vote history (when "Use my post history for
  // Frequent" is on) blends into Frequent and ranks "Your active communities".
  const { settings } = useSettings();
  const excludeNsfw = frequentHidesNsfw(settings);
  const useHistory = settings.historyFrequent;
  const hn = useHackerNews();
  const [favVersion, setFavVersion] = useState(0);
  const refreshFavorites = useCallback(() => setFavVersion((v) => v + 1), []);
  useEffect(() => subscribeHistory(refreshFavorites), [refreshFavorites]);
  useEffect(() => subscribeFavorites(refreshFavorites), [refreshFavorites]);
  const { data: favs } = useAsync(async () => {
    if (!drawn) return { pinned: [], frequent: [], history: [] };
    if (subscriptions.length)
      await backfillCommunityNsfw(subscriptions).catch(() => 0);
    const now = Date.now();
    const lists = await loadPinnedAndFrequent(now, FREQUENT_LIMIT, {
      excludeNsfw,
      useHistory,
      hackerNews: !!hn,
    });
    return { ...lists, history: useHistory ? loadHistoryRanking(now) : [] };
  }, [
    drawn,
    open,
    accountVersion,
    favVersion,
    excludeNsfw,
    useHistory,
    !!hn,
    subscriptions,
    sidebar ? currentCommunityId : undefined,
  ]);
  const pinned = favs?.pinned ?? [];
  const frequent = favs?.frequent ?? [];
  const history = favs?.history ?? [];
  const pinnedIds = useMemo(() => new Set(pinned.map((f) => f.id)), [pinned]);

  // Reddit multireddits (when signed in and the caller handles them).
  const reddit = manager.reddit();
  const [multiVersion, setMultiVersion] = useState(0);
  const multisFetchedAt = useRef(0);
  const { data: multis } = useAsync<Multireddit[]>(async () => {
    if (!drawn || !onSelectMulti) return [];
    const r = manager.reddit();
    if (r.account.isGuest || !r.getMultireddits) return [];
    if (!everOpened) return peekExtras(multisSpec(r.account.id))?.value ?? [];
    multisFetchedAt.current = Date.now();
    try {
      // Disk-cached per account: paints instantly, a stale list refetches in
      // the background and re-runs this load when it lands.
      return await loadMultireddits(r, {
        onRefresh: () => setMultiVersion((v) => v + 1),
      });
    } catch {
      return [];
    }
  }, [drawn, everOpened, accountVersion, multiVersion]);
  const multireddits = multis ?? [];
  useEffect(() => {
    if (
      live &&
      multisFetchedAt.current &&
      Date.now() - multisFetchedAt.current > STALE_MS
    ) {
      setMultiVersion((v) => v + 1);
    }
  }, [live]);
  const canManageMultis =
    !!onSelectMulti && !reddit.account.isGuest && !!reddit.createMultireddit;

  const q = query.trim();
  // The text already says where to go ("r/pics", "u/spez", a pasted link).
  const dest = useMemo(
    () => parseJump(q, manager.defaultLemmy),
    [q, manager.defaultLemmy],
  );
  // Remote "Everywhere" search (Reddit + every Lemmy instance, and Hacker
  // News' lists by name): for names, not for people or links.
  const searchable =
    (!dest || dest.kind === "community") && !/^https?:|\.com\//i.test(q);
  const remote = useCommunitySearch(q, {
    enabled: live && searchable,
    limit: 10,
    hn,
  });
  const unsearched = describeUnsearched(remote.failures);

  // Origin chips (D7: ignored while a query is active; reset when stale).
  const chips = useMemo(() => buildOriginChips(subscriptions), [subscriptions]);
  const showChips = chips.length > 2;
  useEffect(() => {
    if (origin !== "all" && !chips.some((ch) => ch.key === origin)) {
      setOrigin("all");
    }
  }, [chips, origin]);
  const effectiveOrigin = showChips ? origin : "all";
  const cappedChips = useMemo(
    () => capOriginChips(chips, effectiveOrigin),
    [chips, effectiveOrigin],
  );

  // Nothing followed, so no Subscribed feed. A Hacker News account alone
  // doesn't change that: it only votes and replies.
  const isGuest = manager.signedInAdapters().length === 0;
  // Local is a Lemmy-only listing: hide it with no Lemmy in the pool, or while
  // the source scope is Reddit (it would silently fall back to All — D15).
  const hasLemmy = lemmyAdapters.length > 0 && feedScope !== "reddit";

  // ── Actions ───────────────────────────────────────────────────────────────
  const togglePin = useCallback(
    (row: CommunityRowData) => {
      playHaptic("selection");
      const op = pinnedIds.has(row.id)
        ? unpinCommunity(row.id)
        : pinCommunity(snapshotOf(row), Date.now());
      void op.then(refreshFavorites);
    },
    [pinnedIds, refreshFavorites],
  );

  const hideFrequent = (row: CommunityRowData) => {
    void hideFromFavorites(row.id).then(() => {
      refreshFavorites();
      showToast({
        message: `Hid ${row.handle} from Frequent`,
        action: {
          label: "Undo",
          onPress: () => void unhideFavorite(row.id).then(refreshFavorites),
        },
      });
    });
  };

  const selectRow = (row: CommunityRowData, full?: Community) => {
    // D10: prefer the full subscription object so the header knows you follow it.
    const sub = full ?? subsById.get(row.id);
    choose(() => {
      if (sub) onSelectCommunity(sub);
      else onSelectFavorite({ ...snapshotOf(row), count: 0, lastTs: 0 });
    });
  };

  const jumpTo = useJump((place: JumpPlace) => {
    // Closed while it was looking: they went somewhere else.
    if (!sidebarRef.current && !openRef.current) return;
    if (place.kind === "opened") close();
    else if (place.kind === "user") choose(() => onOpenUser?.(place));
    else {
      const id = place.ref.id.toLowerCase();
      // Typed in any case, "r/askreddit" is the r/AskReddit you follow.
      const sub = subscriptions.find((s) => s.id.toLowerCase() === id);
      if (sub) selectRow(sub, sub);
      else selectRow({ ...place.ref, ...parseId(place.ref.id) });
    }
  });

  const openAbout = (row: CommunityRowData, full?: Community) => {
    if (!onOpenAbout) return;
    const known = full ?? subsById.get(row.id);
    if (known) {
      choose(() => onOpenAbout(known));
      return;
    }
    void resolveCommunityRef(adapterForEntity, {
      id: row.id as JanusId,
    }).then((resolved) => {
      if (resolved) choose(() => onOpenAbout(resolved));
      else
        showToast({ message: `Couldn't load ${row.handle}`, tone: "danger" });
    });
  };

  /** Follow or unfollow, on the list at once and undone if it's refused. */
  const setFollowed = async (
    com: Community,
    next: boolean,
  ): Promise<boolean> => {
    const change = (subscribed: boolean) => ({
      communityId: com.id,
      subscribed,
      ...(subscribed ? { community: withSubscription(com, true) } : null),
    });
    playHaptic("light");
    patch(change(next));
    track("subscribe", { source: com.source, on: next });
    try {
      await adapterForEntity(com).setSubscription(com.id, next);
      emitSubscriptionChanged(change(next));
      return true;
    } catch {
      patch(change(!next));
      showToast({
        message: `Couldn't ${next ? "follow" : "unfollow"} ${com.handle}`,
        tone: "danger",
      });
      return false;
    }
  };

  const follow = async (com: Community) => {
    if (await setFollowed(com, true))
      showToast({
        message: `Following ${com.handle}`,
        icon: "checkmark-circle",
        tone: "success",
      });
  };

  const unfollow = async (sub: Community) => {
    if (await setFollowed(sub, false))
      showToast({
        message: `Unfollowed ${sub.handle}`,
        action: { label: "Undo", onPress: () => void setFollowed(sub, true) },
      });
  };

  const confirmUnfollow = (sub: Community) => {
    Alert.alert(
      `Unfollow ${sub.handle}?`,
      "You can follow it again any time.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Unfollow",
          style: "destructive",
          onPress: () => void unfollow(sub),
        },
      ],
    );
  };

  /** A search result you could follow: signed in there, and not followed yet. */
  const canFollow = (com: Community | undefined): com is Community =>
    !!com &&
    !subsById.has(com.id) &&
    !isCommunitySnapshot(com) &&
    subscriptionOf(com) !== "subscribed" &&
    hasHome(adapterForEntity(com));

  const promptNewGroup = (seed?: CommunityRowData) => {
    Alert.prompt?.("New custom feed", "Name (e.g. Privacy)", async (name) => {
      const trimmed = (name ?? "").trim();
      if (!trimmed) return;
      const made: FeedGroup = {
        id: `g${Date.now()}`,
        name: trimmed,
        members: seed ? [addressOf(seed)] : [],
      };
      await saveGroup(made);
      await reloadGroups();
      if (!seed && onEditGroup) {
        // An empty feed is no use yet: fill it now, and come back to it.
        choose(() => {
          onSelectGroup(made);
          onEditGroup(made.id);
        });
        return;
      }
      showToast({
        message: seed
          ? `Created ${trimmed} with ${seed.handle}`
          : `Created ${trimmed}`,
        icon: "checkmark-circle",
        tone: "success",
      });
    });
  };

  /** Edit the STORED group (serialized); false + a toast on a storage error. */
  const editGroup = async (
    id: string,
    fn: (g: FeedGroup) => FeedGroup | null,
  ): Promise<boolean> => {
    try {
      await updateGroup(id, fn);
    } catch {
      showToast({ message: "Couldn't save the group.", tone: "warning" });
      return false;
    }
    await reloadGroups();
    return true;
  };

  const addToGroup = async (g: FeedGroup, row: CommunityRowData) => {
    const addr = addressOf(row);
    const ok = await editGroup(g.id, (cur) =>
      cur.members.some((m) => sameAddress(m, addr))
        ? null
        : { ...cur, members: [...cur.members, addr] },
    );
    if (!ok) return;
    showToast({
      message: `Added ${row.handle} to ${g.name}`,
      icon: "checkmark-circle",
      tone: "success",
    });
  };

  const openAddToGroup = (row: CommunityRowData) => {
    const addr = addressOf(row);
    setMenu({
      title: `Add ${row.handle} to…`,
      items: [
        ...groups.map((g) => {
          const has = g.members.some((m) => sameAddress(m, addr));
          return {
            label: g.name,
            icon: "albums-outline" as const,
            subtitle: has
              ? "Already in this feed"
              : `${g.members.length} communities`,
            disabled: has,
            onPress: () => void addToGroup(g, row),
          };
        }),
        {
          label: "New custom feed…",
          icon: "add",
          onPress: () => promptNewGroup(row),
        },
      ],
    });
  };

  const openAddToMulti = (row: CommunityRowData) => {
    setMenu({
      title: `Add ${row.handle} to…`,
      items: multireddits.map((m) => {
        const has = m.communities.some((x) => x.id === row.id);
        return {
          label: m.name,
          icon: "albums-outline" as const,
          subtitle: has ? "Already in this multireddit" : undefined,
          disabled: has,
          onPress: () => {
            if (!reddit.addToMultireddit) return;
            reddit
              .addToMultireddit(m.id, row.id as JanusId)
              .then(() => {
                invalidateMultireddits(reddit);
                setMultiVersion((v) => v + 1);
                showToast({
                  message: `Added ${row.handle} to ${m.name}`,
                  icon: "checkmark-circle",
                  tone: "success",
                });
              })
              .catch(() =>
                showToast({
                  message: `Couldn't add to ${m.name}`,
                  tone: "danger",
                }),
              );
          },
        };
      }),
    });
  };

  const openRowMenu = (
    row: CommunityRowData,
    full: Community | undefined,
    isFrequent: boolean,
  ) => {
    const isPinned = pinnedIds.has(row.id);
    const sub = subsById.get(row.id);
    const items: ActionItem[] = [
      {
        label: isPinned ? "Unpin" : "Pin to top",
        icon: isPinned ? "star" : "star-outline",
        onPress: () => togglePin(row),
      },
      {
        label: "Add to custom feed…",
        icon: "albums-outline",
        onPress: () => openAddToGroup(row),
      },
    ];
    if (
      row.source === "reddit" &&
      canManageMultis &&
      reddit.addToMultireddit &&
      multireddits.length > 0
    ) {
      items.push({
        label: "Add to multireddit…",
        icon: "albums-outline",
        onPress: () => openAddToMulti(row),
      });
    }
    if (onOpenAbout && isAccountSource(row.source)) {
      items.push({
        label: "About community",
        icon: "information-circle-outline",
        onPress: () => openAbout(row, full),
      });
    }
    if (isFrequent) {
      items.push({
        label: "Hide from Frequent",
        icon: "eye-off-outline",
        onPress: () => hideFrequent(row),
      });
    }
    if (canFollow(full)) {
      items.push({
        label: "Follow",
        icon: "add-circle-outline",
        onPress: () => void follow(full),
      });
    }
    if (sub && hasHome(adapterForEntity(sub))) {
      items.push({
        label: "Unfollow",
        icon: "exit-outline",
        destructive: true,
        onPress: () => confirmUnfollow(sub),
      });
    }
    setMenu({ title: row.handle, items });
  };

  // Search hits get a stable id ("drawer-result-linux@lemmy.ml") for UI tests.
  const resultTestID = (row: CommunityRowData) =>
    q
      ? `drawer-result-${row.name.toLowerCase()}@${originKeyOf(row)}`
      : undefined;

  const rowA11y = (
    row: CommunityRowData,
    full: Community | undefined,
    isFrequent: boolean,
  ) => ({
    accessibilityActions: [
      {
        name: "togglePin",
        label: pinnedIds.has(row.id) ? "Unpin" : "Pin to top",
      },
      ...(subsById.has(row.id)
        ? [{ name: "unfollow", label: "Unfollow" }]
        : canFollow(full)
          ? [{ name: "follow", label: "Follow" }]
          : []),
      { name: "longpress", label: "More actions" },
    ],
    onAccessibilityAction: (e: AccessibilityActionEvent) => {
      const name = e.nativeEvent.actionName;
      if (name === "togglePin") togglePin(row);
      else if (name === "follow" && full) void follow(full);
      else if (name === "unfollow") {
        const sub = subsById.get(row.id);
        if (sub) confirmUnfollow(sub);
      } else if (name === "longpress") openRowMenu(row, full, isFrequent);
    },
    // No "long press" hint: the actions rotor already offers every action (A26).
  });

  // A26: a long-press-only menu, reachable from the VoiceOver actions rotor.
  const moreActionsA11y = (openMenu: () => void) => ({
    accessibilityActions: [{ name: "longpress", label: "More actions" }],
    onAccessibilityAction: (e: AccessibilityActionEvent) => {
      if (e.nativeEvent.actionName === "longpress") openMenu();
    },
  });

  const newMultireddit = () => {
    Alert.prompt?.("New multireddit", "Name", async (name) => {
      const trimmed = (name ?? "").trim();
      if (!trimmed || !reddit.createMultireddit) return;
      try {
        await reddit.createMultireddit(trimmed);
        invalidateMultireddits(reddit);
        setMultiVersion((v) => v + 1);
      } catch {
        Alert.alert("Couldn't create", "Try a different name.");
      }
    });
  };

  const openNewFeed = () =>
    setMenu({
      title: "New custom feed",
      items: [
        {
          label: "Cross-source feed",
          subtitle: "Mix Reddit and Lemmy communities",
          icon: "albums-outline",
          onPress: () => promptNewGroup(),
        },
        ...(canManageMultis
          ? [
              {
                label: "Reddit multireddit",
                subtitle: "Saved to your Reddit account",
                icon: "logo-reddit" as const,
                onPress: newMultireddit,
              },
            ]
          : []),
      ],
    });

  const openGroupMenu = (g: FeedGroup) =>
    setMenu({
      title: g.name,
      items: [
        {
          label: "Rename",
          icon: "pencil-outline",
          onPress: () =>
            Alert.prompt?.(
              "Rename custom feed",
              undefined,
              async (name) => {
                const trimmed = (name ?? "").trim();
                if (!trimmed) return;
                await editGroup(g.id, (cur) => ({ ...cur, name: trimmed }));
              },
              "plain-text",
              g.name,
            ),
        },
        ...(onEditGroup
          ? [
              {
                label: "Edit communities",
                icon: "list-outline" as const,
                subtitle: `${g.members.length} communities`,
                onPress: () => choose(() => onEditGroup(g.id)),
              },
            ]
          : []),
        {
          label: "Delete custom feed",
          icon: "trash-outline",
          destructive: true,
          onPress: () =>
            Alert.alert("Delete custom feed", `Delete "${g.name}"?`, [
              { text: "Cancel", style: "cancel" },
              {
                text: "Delete",
                style: "destructive",
                onPress: async () => {
                  await removeGroup(g.id);
                  await reloadGroups();
                },
              },
            ]),
        },
      ],
    });

  const openMultiMenu = (m: Multireddit) => {
    if (!canManageMultis) return;
    const items: ActionItem[] = [];
    if (reddit.removeFromMultireddit && m.communities.length > 0) {
      items.push({
        label: "Edit members",
        icon: "list-outline",
        subtitle: `${m.communities.length} communities`,
        onPress: () =>
          setMenu({
            title: `${m.name} — tap to remove`,
            items: m.communities.map((ref) => ({
              label: ref.handle,
              icon: "remove-circle-outline" as const,
              destructive: true,
              onPress: () => {
                reddit
                  .removeFromMultireddit?.(m.id, ref.id)
                  .then(() => {
                    invalidateMultireddits(reddit);
                    setMultiVersion((v) => v + 1);
                  })
                  .catch(() =>
                    showToast({
                      message: `Couldn't remove ${ref.handle}`,
                      tone: "danger",
                    }),
                  );
              },
            })),
          }),
      });
    }
    if (reddit.deleteMultireddit) {
      items.push({
        label: "Delete multireddit",
        icon: "trash-outline",
        destructive: true,
        onPress: () =>
          Alert.alert("Delete multireddit", `Delete "${m.name}"?`, [
            { text: "Cancel", style: "cancel" },
            {
              text: "Delete",
              style: "destructive",
              onPress: async () => {
                try {
                  await reddit.deleteMultireddit?.(m.id);
                  invalidateMultireddits(reddit);
                  setMultiVersion((v) => v + 1);
                } catch {
                  showToast({ message: "Couldn't delete", tone: "danger" });
                }
              },
            },
          ]),
      });
    }
    if (items.length) setMenu({ title: m.name, items });
  };

  const openSignIn = () =>
    setMenu({
      title: "Sign in",
      items: [
        {
          label: "Reddit",
          icon: "logo-reddit",
          onPress: () => choose(() => requestLogin("reddit")),
        },
        {
          label: "Lemmy",
          icon: "planet",
          subtitle: "Any instance",
          onPress: () => choose(() => requestLogin("lemmy")),
        },
      ],
    });

  const toggleFrequent = () => {
    setFrequentCollapsed((v) => {
      prefs.set(FREQUENT_COLLAPSED, v ? "0" : "1");
      return !v;
    });
  };
  const toggleHn = () => {
    setHnCollapsed((v) => {
      prefs.set(HN_COLLAPSED, v ? "0" : "1");
      return !v;
    });
  };

  // ── List model ────────────────────────────────────────────────────────────
  const { items, letterIndex, letters } = useMemo(() => {
    const out: Item[] = [];
    const letterIdx: Record<string, number> = {};
    const lettersOut: string[] = [];

    if (q) {
      // Yours first: favorites + subscriptions, one row per id.
      const local = localMatches(subscriptions, [...pinned, ...frequent], q);
      const feedMatches = [
        ...groups.filter((g) =>
          matchesQuery({ name: g.name, handle: g.name }, q),
        ),
      ];
      const multiMatches = onSelectMulti
        ? multireddits.filter((m) =>
            matchesQuery({ name: m.name, handle: m.name }, q),
          )
        : [];
      // What Return opens leads: the address itself, unless it's one of yours.
      if (dest && local[0]?.tier !== 0)
        out.push({ type: "goTo", key: "go-to", target: dest });
      if (local.length) {
        out.push({
          type: "section",
          key: "s-local",
          title: "Your communities",
          first: out.length === 0,
        });
        for (const l of local) {
          if (l.full)
            out.push({ type: "sub", key: `q-${l.row.id}`, c: l.full });
          else if (l.fav)
            out.push({
              type: "fav",
              key: `q-${l.row.id}`,
              fav: l.fav,
              frequent: !l.fav.pinned,
            });
        }
      }
      if (feedMatches.length || multiMatches.length) {
        out.push({
          type: "section",
          key: "s-qfeeds",
          title: "Custom feeds",
          first: out.length === 0,
        });
        for (const g of feedMatches)
          out.push({ type: "group", key: `q-g-${g.id}`, g });
        for (const m of multiMatches)
          out.push({ type: "multi", key: `q-m-${m.id}`, m });
      }
      // Above "Everywhere", whose rows arrive one source at a time: below it,
      // a late answer pushed this out from under a finger.
      if (onOpenSearchScreen) {
        out.push({ type: "searchPosts", key: "search-posts", q });
      }
      if (!searchable) {
        // Nothing to look for: the text is an address.
      } else if (q.length >= MIN_SEARCH_CHARS) {
        // Only what's listed above is left out: one you follow that just the
        // server matched (r/autos for "cars") stays, as your own copy of it.
        const listed = new Set(
          local.flatMap((l) => [l.row.id, l.full?.dedupKey ?? l.row.id]),
        );
        const yours = new Map(subscriptions.map((s) => [s.dedupKey, s]));
        const others = remote.results
          .filter((r) => !listed.has(r.id) && !listed.has(r.dedupKey))
          .map((r) => yours.get(r.dedupKey) ?? r);
        out.push({
          type: "section",
          key: "s-remote",
          title: "Everywhere",
          first: out.length === 0,
        });
        if (others.length === 0) {
          if (remote.loading) out.push({ type: "searching", key: "searching" });
          else
            out.push({
              type: "note",
              key: "remote-none",
              text:
                remote.error ??
                unsearched ??
                `No other communities match “${q}”.`,
            });
        } else {
          for (const r of others)
            out.push({ type: "remote", key: `r-${r.id}`, c: r });
          if (remote.loading) out.push({ type: "searching", key: "searching" });
        }
        // Reddit's search skips communities, and is refused outright some
        // days: when the exact name didn't turn up, offer it anyway.
        const word = dest ? null : redditJump(q, "community");
        if (
          word &&
          !remote.loading &&
          remote.resultsQuery === q &&
          ![...local.map((l) => l.row), ...others].some(
            (r) => r.source === "reddit" && nameMatchTier(r, q) === 0,
          )
        )
          out.push({ type: "goTo", key: "go-to-word", target: word });
      } else if (!local.length && !feedMatches.length && !multiMatches.length) {
        out.push({
          type: "note",
          key: "keep-typing",
          text: "Keep typing to search Reddit and Lemmy.",
        });
      }
      return { items: out, letterIndex: letterIdx, letters: lettersOut };
    }

    // FEEDS
    out.push({ type: "section", key: "s-feeds", title: "Feeds", first: true });
    if (isGuest) out.push({ type: "signinFeed", key: "signin-feed" });
    else
      out.push({
        type: "feed",
        key: "f-subscribed",
        mode: "subscribed",
        label: "Subscribed",
        icon: "home-outline",
      });
    out.push({
      type: "feed",
      key: "f-all",
      mode: "all",
      label: "All",
      icon: "layers-outline",
    });
    if (hasLemmy)
      out.push({
        type: "feed",
        key: "f-local",
        mode: "local",
        label: "Local",
        icon: "location-outline",
        subtitle: "Each instance's local feed",
      });
    out.push({ type: "scope", key: "scope" });

    // PINNED
    if (pinned.length) {
      out.push({ type: "section", key: "s-pinned", title: "Pinned" });
      for (const f of pinned)
        out.push({ type: "fav", key: `p-${f.id}`, fav: f, frequent: false });
    }

    // FREQUENT
    if (frequent.length) {
      out.push({
        type: "section",
        key: "s-frequent",
        title: "Frequent",
        action: {
          label: frequentCollapsed ? "Show" : "Hide",
          spoken: frequentCollapsed ? "Show Frequent" : "Hide Frequent",
          onPress: toggleFrequent,
        },
      });
      if (!frequentCollapsed)
        for (const f of frequent)
          out.push({ type: "fav", key: `fr-${f.id}`, fav: f, frequent: true });
    }

    // CUSTOM FEEDS
    out.push({ type: "section", key: "s-custom", title: "Custom feeds" });
    for (const g of groups) out.push({ type: "group", key: `g-${g.id}`, g });
    if (onSelectMulti)
      for (const m of multireddits)
        out.push({ type: "multi", key: `m-${m.id}`, m });
    out.push({ type: "newFeed", key: "new-feed" });

    // HACKER NEWS: above the communities, which can run to hundreds.
    if (hn) {
      out.push({
        type: "section",
        key: "s-hn",
        title: HN_NAME,
        action: {
          label: hnCollapsed ? "Show" : "Hide",
          spoken: `${hnCollapsed ? "Show" : "Hide"} ${HN_NAME}`,
          onPress: toggleHn,
        },
      });
      if (!hnCollapsed)
        for (const s of HN_COMMUNITIES)
          out.push({ type: "hn", key: s.id, c: s });
    }

    // COMMUNITIES
    out.push({
      type: "section",
      key: "s-communities",
      title: subscriptions.length
        ? `Communities (${subscriptions.length})`
        : "Communities",
    });
    if (isGuest) {
      out.push({ type: "guest", key: "guest" });
    } else {
      for (const f of failed)
        out.push({
          type: "failure",
          key: `fail-${f.source}-${f.instance}`,
          ...f,
        });
      if (subsState.loading) {
        // Not while it waits off screen: its pulse would run for nobody.
        if (everOpened) out.push({ type: "skeleton", key: "skeleton" });
      } else if (subscriptions.length === 0) {
        if (!failed.length)
          out.push({
            type: "note",
            key: "empty",
            text: "Communities you follow on Reddit and Lemmy show up here. Search above to find more.",
          });
      } else {
        if (showChips) out.push({ type: "chips", key: "chips" });
        const visible = sortCommunities(
          filterByOrigin(subscriptions, effectiveOrigin),
        );
        // YOUR ACTIVE COMMUNITIES: where you post/comment/vote most, above
        // the A–Z list (which stays complete, so the scrubber still works).
        const shown = [...pinned, ...frequent];
        const active =
          visible.length > ACTIVE_MIN
            ? pickActiveCommunities(visible, history, {
                shownIds: new Set(shown.map((f) => f.id)),
                shownKeys: new Set(shown.map(communityKey)),
                excludeNsfw,
              })
            : [];
        if (active.length) {
          out.push({ type: "activeHeader", key: "active-header" });
          for (const s of active)
            out.push({ type: "sub", key: `a-${s.id}`, c: s, active: true });
        }
        if (visible.length > SCRUBBER_MIN) {
          for (const sec of groupByLetter(visible)) {
            letterIdx[sec.letter] = out.length;
            lettersOut.push(sec.letter);
            out.push({
              type: "letter",
              key: `l-${sec.letter}`,
              letter: sec.letter,
            });
            for (const s of sec.items)
              out.push({ type: "sub", key: s.id, c: s });
          }
        } else {
          for (const s of visible) out.push({ type: "sub", key: s.id, c: s });
        }
      }
    }
    return { items: out, letterIndex: letterIdx, letters: lettersOut };
  }, [
    q,
    dest,
    searchable,
    subscriptions,
    pinned,
    frequent,
    history,
    excludeNsfw,
    groups,
    multireddits,
    onSelectMulti,
    remote.results,
    remote.loading,
    remote.resultsQuery,
    remote.error,
    unsearched,
    onOpenSearchScreen,
    isGuest,
    hasLemmy,
    frequentCollapsed,
    !!hn,
    hnCollapsed,
    failed,
    subsState.loading,
    everOpened,
    showChips,
    effectiveOrigin,
  ]);

  // A29: speak the result count once a search settles (local-only queries
  // settle at once; a remote search when its answer for THIS query lands).
  const searchSummary = useMemo(() => {
    if (!q) return null;
    if (
      searchable &&
      q.length >= MIN_SEARCH_CHARS &&
      (remote.loading || remote.resultsQuery !== q)
    )
      return null;
    const n = items.filter((i) => SEARCH_RESULT_TYPES.has(i.type)).length;
    if (n > 0) return `${n} ${n === 1 ? "result" : "results"}`;
    if (dest) return jumpLabel(dest);
    return remote.error ?? unsearched ?? `No communities match ${q}`;
  }, [
    q,
    dest,
    searchable,
    items,
    remote.loading,
    remote.resultsQuery,
    remote.error,
    unsearched,
  ]);
  useAnnounce(searchSummary, { delayMs: 500 });
  // Return can beat the transition that settles the typed text: settle it
  // now and submit once the list for THAT text has rendered.
  const pendingSubmit = useRef(false);
  const onSubmitSearch = () => {
    if (jump.draft.current.trim() !== q) {
      pendingSubmit.current = true;
      jump.flush();
      return;
    }
    // Return opens the best of your own matches when there is a clear one;
    // otherwise the remote section is already running, so just get the
    // keyboard out of the way.
    const mine = items.flatMap((i): LocalMatch[] =>
      i.type === "sub"
        ? [{ row: i.c, full: i.c, tier: nameMatchTier(i.c, q) }]
        : i.type === "fav"
          ? [{ row: i.fav, fav: i.fav, tier: nameMatchTier(i.fav, q) }]
          : [],
    );
    // An address names one place: that one, or yours if it's the same.
    const own = returnTarget(dest ? mine.filter((m) => m.tier === 0) : mine);
    if (dest && !own) {
      jumpTo.go(dest);
      return;
    }
    if (own) {
      selectRow(own.row, own.full);
      return;
    }
    // No community of yours, but one of your custom feeds.
    const feeds = items.flatMap((i) =>
      i.type === "group" || i.type === "multi" ? [i] : [],
    );
    if (mine.length === 0 && feeds.length === 1) {
      const [f] = feeds;
      if (f.type === "group") choose(() => onSelectGroup(f.g));
      else choose(() => onSelectMulti?.(f.m));
      return;
    }
    // Only a FINISHED answer to THIS query: during the debounce (or while more
    // sources are still answering) the rows on screen belong to the previous
    // query, or may not stay a single match.
    const remoteSettled = remote.resultsQuery === q && !remote.loading;
    const found =
      remoteSettled && mine.length === 0
        ? returnTarget(
            items.flatMap((i) =>
              i.type === "remote"
                ? [{ c: i.c, tier: nameMatchTier(i.c, q) }]
                : [],
            ),
            0, // from the whole network: only that exact name
          )
        : null;
    if (found) {
      selectRow(found.c, found.c);
      return;
    }
    Keyboard.dismiss();
  };

  // Typing on means the address being looked up isn't wanted any more.
  // (Before the submit below, which may start a new one.)
  useEffect(() => jumpTo.cancel(), [q]);
  useEffect(() => {
    if (!pendingSubmit.current) return;
    pendingSubmit.current = false;
    onSubmitSearch();
  }, [q]);

  // Results start at the top: the list keeps its offset when its rows change,
  // so searching from down in the S's left the matches above the screen.
  const shownQ = useRef(q);
  useEffect(() => {
    if (shownQ.current === q) return;
    shownQ.current = q;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [q]);
  // A closed drawer opens at the top again (once it has slid out of sight).
  useEffect(() => {
    if (sidebarRef.current || open || !everOpened) return;
    const timer = setTimeout(
      () => listRef.current?.scrollToOffset({ offset: 0, animated: false }),
      400,
    );
    return () => clearTimeout(timer);
  }, [open]);

  const jumpToLetter = useCallback(
    (letter: string) => {
      const idx = letterIndex[letter];
      if (idx == null) return;
      listRef.current?.scrollToIndex({ index: idx, animated: false });
    },
    [letterIndex],
  );

  // ── Rendering ─────────────────────────────────────────────────────────────
  const renderItem = ({ item }: { item: Item }) => {
    switch (item.type) {
      case "section":
        return (
          <SectionHeader
            title={item.title}
            first={item.first}
            action={item.action}
            style={item.first ? undefined : { marginTop: t.spacing.lg }}
          />
        );
      case "feed": {
        const active = !hasActiveSelection && currentMode === item.mode;
        return (
          <DrawerRow
            title={item.label}
            subtitle={item.subtitle}
            icon={item.icon}
            selected={active}
            accessibilityLabel={`${item.label} feed`}
            onPress={() => choose(() => onSelectScope(item.mode))}
          />
        );
      }
      case "signinFeed":
        return (
          <DrawerRow
            title="Sign in to see your Home feed"
            subtitle="Your subscriptions across Reddit and Lemmy"
            icon="log-in-outline"
            iconTint={c.accentText}
            titleTone="accent"
            onPress={openSignIn}
          />
        );
      case "scope":
        return (
          <View
            style={{
              paddingHorizontal: t.spacing.lg,
              paddingTop: t.spacing.sm,
              paddingBottom: t.spacing.xs,
            }}
          >
            <SegmentedControl
              label="Sources"
              value={feedScope}
              onChange={setFeedScope}
              options={SCOPE_OPTIONS}
              testID="drawer-scope"
            />
          </View>
        );
      case "fav": {
        const f = item.fav;
        const full = subsById.get(f.id);
        const row: CommunityRowData = full ?? f;
        return (
          <CommunityRow
            community={row}
            selected={f.id === currentCommunityId}
            onPress={() => selectRow(row, full)}
            onLongPress={() => openRowMenu(row, full, item.frequent)}
            {...rowA11y(row, full, item.frequent)}
            testID={resultTestID(row)}
            trailing={
              f.pinned ? (
                <IconButton
                  icon="star"
                  label={`Unpin ${f.handle}`}
                  size="sm"
                  tone="accent"
                  selected
                  onPress={() => togglePin(row)}
                />
              ) : undefined
            }
          />
        );
      }
      case "sub":
      case "remote": {
        const com = item.c;
        const isPinned = pinnedIds.has(com.id);
        return (
          <CommunityRow
            community={com}
            selected={com.id === currentCommunityId}
            showMembers={item.type === "remote"}
            onPress={() => selectRow(com, com)}
            onLongPress={() => openRowMenu(com, com, false)}
            {...rowA11y(com, com, false)}
            accessibilityLabel={
              item.type === "sub" && item.active
                ? `${com.handle} on ${originKeyOf(com)}, active here`
                : undefined
            }
            testID={
              item.type === "sub" && item.active
                ? `drawer-active-${com.id}`
                : resultTestID(com)
            }
            trailing={
              item.type === "sub" ? (
                <IconButton
                  icon={isPinned ? "star" : "star-outline"}
                  label={isPinned ? `Unpin ${com.handle}` : `Pin ${com.handle}`}
                  size="sm"
                  tone={isPinned ? "accent" : "tertiary"}
                  selected={isPinned}
                  onPress={() => togglePin(com)}
                />
              ) : canFollow(com) ? (
                <IconButton
                  icon="add-circle-outline"
                  label={`Follow ${com.handle}`}
                  size="sm"
                  tone="accent"
                  onPress={() => void follow(com)}
                />
              ) : undefined
            }
          />
        );
      }
      case "group": {
        const g = item.g;
        return (
          <DrawerRow
            title={g.name}
            icon="albums-outline"
            iconTint={c.accentText}
            selected={g.id === currentGroupId}
            accessibilityLabel={`${g.name} group`}
            onPress={() => choose(() => onSelectGroup(g))}
            onLongPress={() => openGroupMenu(g)}
            {...moreActionsA11y(() => openGroupMenu(g))}
            subtitle={
              <View style={[styles.originLine, { marginTop: t.spacing.xxs }]}>
                <SourcePill source="mixed" instance="" size="xs" />
                <JText
                  variant="small"
                  tone="tertiary"
                  style={{ marginLeft: t.spacing.xs + 2 }}
                >
                  {g.members.length} communities
                </JText>
              </View>
            }
          />
        );
      }
      case "multi": {
        const m = item.m;
        return (
          <DrawerRow
            title={m.name}
            icon="albums-outline"
            iconTint={c.reddit}
            selected={m.id === currentCommunityId}
            accessibilityLabel={`Multireddit: ${m.name}, ${m.communities.length} communities`}
            onPress={() => onSelectMulti && choose(() => onSelectMulti(m))}
            onLongPress={canManageMultis ? () => openMultiMenu(m) : undefined}
            {...(canManageMultis
              ? moreActionsA11y(() => openMultiMenu(m))
              : {})}
            subtitle={
              <View style={[styles.originLine, { marginTop: t.spacing.xxs }]}>
                <SourcePill
                  source="reddit"
                  instance={reddit.instance}
                  size="xs"
                />
                <JText
                  variant="small"
                  tone="tertiary"
                  style={{ marginLeft: t.spacing.xs + 2 }}
                >
                  {m.communities.length} communities
                </JText>
              </View>
            }
          />
        );
      }
      case "hn": {
        const com = item.c;
        return (
          <DrawerRow
            title={com.title ?? com.handle}
            icon={HN_ICONS[com.name]}
            iconTint={c.hn}
            selected={com.id === currentCommunityId}
            onPress={() => selectRow(com, com)}
            onLongPress={() => openRowMenu(com, com, false)}
            {...rowA11y(com, com, false)}
            accessibilityLabel={com.handle}
            testID={`drawer-hn-${com.name}`}
          />
        );
      }
      case "newFeed":
        return (
          <DrawerRow
            title="New custom feed"
            icon="add-circle-outline"
            iconTint={c.accentText}
            titleTone="accent"
            accessibilityLabel="New custom feed"
            onPress={openNewFeed}
          />
        );
      case "chips":
        return (
          <View
            style={[
              styles.chips,
              {
                paddingHorizontal: t.spacing.lg,
                paddingBottom: t.spacing.sm,
                gap: t.spacing.xs + 2,
              },
            ]}
          >
            {cappedChips.visible.map((ch) => (
              <Chip
                key={ch.key}
                label={ch.label}
                count={ch.key === "all" ? undefined : ch.count}
                selected={ch.key === effectiveOrigin}
                role="radio"
                tone={
                  ch.key === "reddit"
                    ? "reddit"
                    : ch.key === "all"
                      ? "accent"
                      : "lemmy"
                }
                accessibilityLabel={`Filter to ${ch.label}, ${ch.count}`}
                onPress={() => setOrigin(ch.key)}
              />
            ))}
            {cappedChips.overflow.length > 0 ? (
              <Chip
                label="More…"
                trailingIcon="chevron-down"
                accessibilityLabel={`More instances, ${cappedChips.overflow.length}`}
                onPress={() =>
                  setMenu({
                    title: "Filter by instance",
                    items: cappedChips.overflow.map((ch) => ({
                      label: ch.label,
                      subtitle: `${ch.count} communities`,
                      icon: "planet",
                      selected: ch.key === effectiveOrigin,
                      onPress: () => setOrigin(ch.key),
                    })),
                  })
                }
              />
            ) : null}
          </View>
        );
      case "letter":
        return (
          <View
            style={[
              styles.letter,
              {
                paddingHorizontal: t.spacing.lg,
                backgroundColor: c.bgElevated,
              },
            ]}
          >
            <JText variant="caption" tone="tertiary" accessibilityRole="header">
              {item.letter}
            </JText>
          </View>
        );
      case "activeHeader":
        return (
          <View
            style={[
              styles.letter,
              {
                paddingHorizontal: t.spacing.lg,
                backgroundColor: c.bgElevated,
              },
            ]}
          >
            <JText variant="caption" tone="tertiary" accessibilityRole="header">
              Your active communities
            </JText>
          </View>
        );
      case "skeleton":
        return <ListSkeleton variant="row" count={6} />;
      case "failure":
        return (
          <DrawerRow
            title={`Couldn't load ${item.source === "reddit" ? "Reddit" : item.instance}`}
            subtitle="Showing your last saved list"
            icon="cloud-offline-outline"
            iconTint={c.warning}
            accessibilityLabel={`Couldn't load ${item.instance}. Retry`}
            onPress={reloadSubs}
            trailing={
              <JText variant="label" tone="accent">
                Retry
              </JText>
            }
          />
        );
      case "guest":
        return (
          <View style={{ paddingHorizontal: t.spacing.lg, gap: t.spacing.sm }}>
            <JText variant="small" tone="secondary">
              Sign in to Reddit or Lemmy to see the communities you follow.
            </JText>
            <View style={[styles.guestButtons, { gap: t.spacing.sm }]}>
              <Button
                title="Reddit"
                icon="logo-reddit"
                size="sm"
                variant="secondary"
                accessibilityLabel="Sign in to Reddit"
                onPress={() => choose(() => requestLogin("reddit"))}
              />
              <Button
                title="Lemmy"
                icon="planet"
                size="sm"
                variant="secondary"
                accessibilityLabel="Sign in to Lemmy"
                onPress={() => choose(() => requestLogin("lemmy"))}
              />
            </View>
          </View>
        );
      case "note":
        return (
          <JText
            variant="small"
            tone="tertiary"
            style={{
              paddingHorizontal: t.spacing.lg,
              paddingVertical: t.spacing.sm,
            }}
          >
            {item.text}
          </JText>
        );
      case "searching":
        return (
          <View
            style={[
              styles.searching,
              {
                paddingHorizontal: t.spacing.lg,
                paddingVertical: t.spacing.md,
              },
            ]}
            accessible
            accessibilityLabel="Searching Reddit and Lemmy"
          >
            <ActivityIndicator color={c.accentText} />
            <JText
              variant="small"
              tone="tertiary"
              style={{ marginLeft: t.spacing.sm }}
            >
              Searching Reddit and Lemmy…
            </JText>
          </View>
        );
      case "goTo":
        return (
          <JumpRow
            target={item.target}
            busy={jumpTo.busy}
            onPress={() => jumpTo.go(item.target)}
          />
        );
      case "searchPosts":
        return (
          <DrawerRow
            title={`Search posts for “${item.q}”`}
            icon="search"
            iconTint={c.accentText}
            titleTone="accent"
            onPress={() => choose(() => onOpenSearchScreen?.(item.q))}
          />
        );
    }
  };

  // With several accounts signed in, lead with the Reddit one being browsed
  // as (it changes on a switch); the pills below show the rest.
  const activeReddit = accounts.find((a) => a.source === "reddit");
  const accountLine =
    accounts.length === 0
      ? "Browsing as guest"
      : accounts.length === 1
        ? accounts[0].username
        : activeReddit
          ? `u/${activeReddit.username}`
          : `${accounts.length} accounts`;
  const accountLabel =
    accounts.length > 1 && activeReddit
      ? `Browsing as u/${activeReddit.username}, plus ${accounts.length - 1} more`
      : accountLine;
  const showContent = drawn || live;

  const tiles: {
    key: string;
    icon: IoniconName;
    label: string;
    badge?: number;
    onPress: () => void;
  }[] = [];
  if (onOpenProfile && accounts.length > 0)
    tiles.push({
      key: "profile",
      icon: "person-outline",
      label: "Profile",
      onPress: onOpenProfile,
    });
  if (onOpenReadLater)
    tiles.push({
      key: "later",
      icon: "time-outline",
      label: "Later",
      badge: readLaterCount,
      onPress: onOpenReadLater,
    });
  if (onOpenWatches)
    tiles.push({
      key: "watches",
      icon: "notifications-outline",
      label: "Watches",
      onPress: onOpenWatches,
    });
  if (onOpenBriefing)
    tiles.push({
      key: "briefing",
      icon: "newspaper-outline",
      label: "Briefing",
      onPress: onOpenBriefing,
    });
  if (onOpenPlaneMode)
    tiles.push({
      key: "plane",
      icon: "airplane-outline",
      label: "Plane",
      // Votes/replies made offline, waiting to send ("N queued").
      badge: outboxCount(),
      onPress: onOpenPlaneMode,
    });
  if (onOpenSettings)
    tiles.push({
      key: "settings",
      icon: "settings-outline",
      label: "Settings",
      onPress: onOpenSettings,
    });

  // The panel body, shared by the overlay panel and the sidebar column.
  const content = showContent ? (
    <>
      {/* Header: account switcher + a separate Settings gear (S3/X6). */}
      <View
        style={[
          styles.header,
          {
            paddingLeft: t.spacing.lg,
            paddingRight: t.spacing.xs,
            paddingVertical: t.spacing.xs,
          },
        ]}
      >
        <Pressable
          ref={accountRef}
          onPress={() => setSwitchOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`${accountLabel}. Switch account`}
          style={({ pressed }) => [
            styles.account,
            {
              minHeight: t.hit + 8,
              borderRadius: t.radius.md,
              backgroundColor: pressed ? c.cardPressed : "transparent",
            },
          ]}
        >
          <Icon name="person-circle" size={34} color={c.accentText} />
          <View style={[styles.accountText, { marginLeft: t.spacing.sm }]}>
            <JText variant="headline" numberOfLines={1}>
              {accountLine}
            </JText>
            {accounts.length > 0 ? (
              <View style={[styles.pills, { gap: t.spacing.xs }]}>
                {accounts.slice(0, 3).map((a) => (
                  <SourcePill
                    key={a.id}
                    source={a.source}
                    instance={a.instance}
                    size="xs"
                  />
                ))}
                {accounts.length > 3 ? (
                  <JText variant="micro" tone="tertiary">
                    +{accounts.length - 3}
                  </JText>
                ) : null}
              </View>
            ) : (
              <JText variant="small" tone="tertiary" numberOfLines={1}>
                Switch or add an account
              </JText>
            )}
          </View>
          <Icon
            name="chevron-expand"
            size={t.iconSize.sm}
            color={c.textTertiary}
            style={{ marginLeft: t.spacing.xs }}
          />
        </Pressable>
        {/* No header gear: Settings is the footer tile (one entry,
                      not two side by side); this row is accounts only. */}
        {/* A4: an explicit way out besides the escape gesture
                      (the scrim isn't a VoiceOver element). */}
        {sidebar ? null : (
          <IconButton
            icon="close"
            label="Close menu"
            size="md"
            tone="secondary"
            onPress={close}
            testID="drawer-close"
          />
        )}
      </View>

      {/* Jump to community — fixed above the list, so it never scrolls away. */}
      <View
        style={[
          styles.searchBox,
          {
            marginHorizontal: t.spacing.md,
            marginBottom: t.spacing.xs,
            paddingHorizontal: t.spacing.sm + 2,
            minHeight: 40,
            backgroundColor: c.bg,
            borderColor: c.border,
            borderRadius: t.radius.md,
          },
        ]}
      >
        {/* A28: decorative — not an empty VoiceOver stop. */}
        <Icon name="search" size={t.iconSize.sm} color={c.textTertiary} />
        <TextInput
          // Uncontrolled: no `value` (see `jump` above).
          {...jump.inputProps}
          placeholder="Jump to community…"
          placeholderTextColor={c.textTertiary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          clearButtonMode="never"
          onSubmitEditing={onSubmitSearch}
          testID="drawer-jump-input"
          accessibilityLabel="Jump to community"
          accessibilityHint="Filters your communities and searches Reddit and Lemmy"
          style={[
            // No lineHeight: it made iOS drop a fast burst of
            // keystrokes after the first (see singleLineInputType).
            singleLineInputType(t.type.body),
            styles.searchInput,
            { color: c.text, marginLeft: t.spacing.sm },
          ]}
        />
        {jump.hasText ? (
          <IconButton
            icon="close-circle"
            label="Clear search"
            size="sm"
            tone="tertiary"
            onPress={jump.clear}
            testID="drawer-jump-clear"
            style={styles.clear}
          />
        ) : null}
      </View>

      {/* The scrubber gets its own gutter beside the list instead
                    of floating over the rows' trailing pin stars. */}
      <View style={styles.listWrap}>
        <View style={styles.listFill}>
          <FlashList
            ref={listRef}
            data={items}
            renderItem={renderItem}
            keyExtractor={(it) => it.key}
            getItemType={(it) => it.type}
            extraData={{
              currentCommunityId,
              currentGroupId,
              currentMode,
              hasActiveSelection,
              feedScope,
              pinnedIds,
              origin: effectiveOrigin,
              jumping: jumpTo.busy,
            }}
            keyboardShouldPersistTaps="handled"
            // Off screen or beside the feed, the status-bar tap is the feed's.
            scrollsToTop={!sidebar && open}
            keyboardDismissMode="on-drag"
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={{ paddingBottom: t.spacing.lg }}
            showsVerticalScrollIndicator={letters.length === 0}
          />
        </View>
        {!q && letters.length > 1 ? (
          <AlphabetScrubber letters={letters} onLetter={jumpToLetter} />
        ) : null}
      </View>

      {/* Footer tiles (D28): fixed, ≥48pt, always reachable. */}
      {tiles.length > 0 ? (
        <View
          style={[
            styles.footer,
            {
              borderTopColor: c.border,
              paddingBottom: insets.bottom,
              paddingHorizontal: t.spacing.xs,
            },
          ]}
        >
          {tiles.map((tile) => (
            <FooterTile
              key={tile.key}
              testID={`drawer-tile-${tile.key}`}
              icon={tile.icon}
              label={tile.label}
              badge={tile.badge}
              onPress={() => choose(tile.onPress)}
            />
          ))}
        </View>
      ) : (
        <View style={{ height: insets.bottom }} />
      )}
    </>
  ) : null;

  // Sheets are RN Modals: they present above whichever wrapper hosts them.
  const sheets = (
    <>
      <QuickSwitchSheet
        visible={switchOpen}
        onClose={() => setSwitchOpen(false)}
        // An expired Lemmy account's row also names its server.
        onAddAccount={(s, server) =>
          choose(() =>
            s === "lemmy" && !server
              ? addLemmyAccount()
              : requestLogin(s, server),
          )
        }
        onOpenSettings={
          onOpenSettings ? () => choose(onOpenSettings) : undefined
        }
      />
      <ActionSheet
        visible={!!menu}
        title={menu?.title}
        items={menu?.items ?? []}
        onClose={() => setMenu(null)}
      />
    </>
  );

  // I17: iPad's persistent sidebar — a plain column beside the feed. Not
  // modal (the feed stays reachable), no scrim, no slide.
  if (sidebar) {
    return (
      <View
        testID="community-drawer"
        style={[
          styles.sidebar,
          {
            width: sidebarWidth,
            paddingTop: insets.top,
            backgroundColor: c.bgElevated,
            borderRightColor: c.border,
          },
        ]}
      >
        {content}
        {sheets}
      </View>
    );
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        {/* Edge grab strip: horizontal pans only (vertical moves fail it). */}
        {!open && edgeSwipeEnabled ? (
          <GestureDetector gesture={edgePan}>
            <View
              style={[styles.edge, { width: DRAWER_EDGE_WIDTH }]}
              accessible={false}
              testID="drawer-edge"
            />
          </GestureDetector>
        ) : null}

        {/* Scrim — tap or drag to close. Not a VoiceOver element: the panel is
            modal, so VO closes via the escape gesture or the header. */}
        <GestureDetector gesture={scrimPan}>
          <Animated.View
            pointerEvents={open ? "auto" : "none"}
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: c.scrim },
              scrimStyle,
            ]}
          >
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={close}
              accessible={false}
              testID="drawer-scrim"
            />
          </Animated.View>
        </GestureDetector>

        {/* Panel */}
        <GestureDetector gesture={panelPan}>
          <Animated.View
            pointerEvents={open ? "auto" : "none"}
            accessibilityViewIsModal={open}
            accessibilityElementsHidden={!open}
            importantForAccessibility={open ? "auto" : "no-hide-descendants"}
            onAccessibilityEscape={close}
            testID="community-drawer"
            style={[
              styles.panel,
              {
                left: -OVERDRAG,
                width: W + OVERDRAG,
                paddingLeft: OVERDRAG,
                paddingTop: insets.top,
                backgroundColor: c.bgElevated,
                borderRightColor: c.border,
              },
              panelStyle,
            ]}
          >
            {content}
          </Animated.View>
        </GestureDetector>
      </View>

      {/* Sheets live outside the modal panel's sibling set. */}
      {sheets}
    </View>
  );
}

/** Footer icon tile: glyph + caption, optional count badge. */
function FooterTile({
  icon,
  label,
  badge,
  onPress,
  testID,
}: {
  icon: IoniconName;
  label: string;
  badge?: number;
  onPress: () => void;
  testID?: string;
}) {
  const t = useTheme();
  const c = t.colors;
  const count =
    badge && badge > 0 ? (badge > 99 ? "99+" : String(badge)) : null;
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={
        label === "Later"
          ? "Read later"
          : label === "Plane"
            ? "Plane Mode"
            : label
      }
      accessibilityValue={count ? { text: `${count} queued` } : undefined}
      style={({ pressed }) => [
        styles.tile,
        {
          minHeight: 52,
          borderRadius: t.radius.md,
          backgroundColor: pressed ? c.cardPressed : "transparent",
        },
      ]}
    >
      <View>
        <Icon name={icon} size={t.iconSize.md} color={c.textSecondary} />
        {count ? (
          <View
            style={[
              styles.badge,
              { backgroundColor: c.accentActive, borderColor: c.bgElevated },
            ]}
          >
            <JText variant="micro" tone="onAccent">
              {count}
            </JText>
          </View>
        ) : null}
      </View>
      <JText
        variant="micro"
        tone="secondary"
        numberOfLines={1}
        style={{ marginTop: t.spacing.xxs }}
      >
        {label}
      </JText>
    </Pressable>
  );
}

/**
 * Right-edge A–Z index (D26): touch or drag to jump; a selection haptic per
 * letter crossed. VoiceOver: an adjustable element (swipe up/down). Each touch
 * starts fresh, so tapping the same letter again (after scrolling away by
 * hand) jumps again. Exported for tests.
 */
export function AlphabetScrubber({
  letters,
  onLetter,
}: {
  letters: string[];
  onLetter: (letter: string) => void;
}) {
  const t = useTheme();
  const [current, setCurrent] = useState<string>();
  const last = useRef<string | undefined>(undefined);
  // Read through refs so the gesture is built once and never goes stale.
  const height = useRef(0);
  const latest = useRef({ letters, onLetter });
  latest.current = { letters, onLetter };

  const pick = useCallback((y: number) => {
    const { letters: ls, onLetter: jump } = latest.current;
    if (!height.current || ls.length === 0) return;
    const i = Math.max(
      0,
      Math.min(ls.length - 1, Math.floor((y / height.current) * ls.length)),
    );
    const l = ls[i];
    if (l !== last.current) {
      last.current = l;
      setCurrent(l);
      playHaptic("selection");
      jump(l);
    }
  }, []);
  // The touch ended: forget the letter, so the next touch on it jumps again.
  const endScrub = useCallback(() => {
    last.current = undefined;
    setCurrent(undefined);
  }, []);
  const step = (dir: 1 | -1) => {
    const i = current ? letters.indexOf(current) : -1;
    const next = letters[Math.max(0, Math.min(letters.length - 1, i + dir))];
    if (next) {
      setCurrent(next);
      onLetter(next);
    }
  };

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .withTestId("drawer-scrubber-pan")
        .minDistance(0)
        .onBegin((e) => {
          runOnJS(pick)(e.y);
        })
        .onUpdate((e) => {
          runOnJS(pick)(e.y);
        })
        .onFinalize(() => {
          runOnJS(endScrub)();
        }),
    [pick, endScrub],
  );

  return (
    <GestureDetector gesture={pan}>
      <View
        onLayout={(e) => {
          height.current = e.nativeEvent.layout.height;
        }}
        style={[styles.scrubber, { paddingVertical: t.spacing.xs }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Jump to letter"
        accessibilityValue={{ text: current ?? letters[0] }}
        {...a11yActionProps(
          [
            { name: "increment", label: "Next letter" },
            { name: "decrement", label: "Previous letter" },
          ],
          (name) => step(name === "increment" ? 1 : -1),
        )}
        testID="drawer-scrubber"
      >
        {letters.map((l) => (
          <JText
            key={l}
            variant="micro"
            style={{
              color:
                l === current ? t.colors.accentText : t.colors.textTertiary,
              textAlign: "center",
            }}
          >
            {l}
          </JText>
        ))}
      </View>
    </GestureDetector>
  );
}

/**
 * Memoized: FeedScreen re-renders constantly (vote overlays, scroll state);
 * with stable callbacks from the caller the drawer skips those renders.
 */
export const CommunityDrawer = React.memo(CommunityDrawerImpl);

const styles = StyleSheet.create({
  edge: { position: "absolute", left: 0, top: 0, bottom: 0 },
  sidebar: { borderRightWidth: StyleSheet.hairlineWidth },
  panel: {
    position: "absolute",
    top: 0,
    bottom: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  header: { flexDirection: "row", alignItems: "center" },
  account: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 4,
    marginLeft: -4,
  },
  accountText: { flex: 1, minWidth: 0 },
  pills: { flexDirection: "row", alignItems: "center", marginTop: 3 },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: { flex: 1, paddingVertical: 8 },
  clear: { marginRight: -8 },
  listWrap: { flex: 1, flexDirection: "row" },
  listFill: { flex: 1 },
  originLine: { flexDirection: "row", alignItems: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap" },
  letter: { paddingVertical: 4 },
  guestButtons: { flexDirection: "row" },
  searching: { flexDirection: "row", alignItems: "center" },
  footer: {
    flexDirection: "row",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 4,
  },
  tile: { flex: 1, alignItems: "center", justifyContent: "center" },
  badge: {
    position: "absolute",
    top: -6,
    right: -12,
    minWidth: 18,
    paddingHorizontal: 4,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    alignItems: "center",
  },
  scrubber: {
    width: 18,
    alignSelf: "stretch",
    justifyContent: "space-around",
  },
});

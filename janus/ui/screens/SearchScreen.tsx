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
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { usePushCommunity } from "../communityNav";
import { useHackerNews } from "../useHackerNews";
import { HN_CAPABILITIES } from "../../sources/hn";
import { sourceIcon, sourceInk } from "../sourceLook";
import { singleLineInputType, spacing, useTheme } from "../theme";
import { PostCard } from "../components/PostCard";
import {
  EmptyView,
  ErrorView,
  ListSkeleton,
  LoadingView,
} from "../components/StateViews";
import { IconButton } from "../components/IconButton";
import { JumpRow } from "../components/JumpRow";
import { HiddenPostsRow } from "../components/HiddenPostsRow";
import { JText } from "../components/JText";
import { BACK_GLYPH } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import { useJump } from "../jumpTo";
import { usePostListMenu } from "../usePostListMenu";
import {
  commentHits,
  postHits,
  useCommentHits,
  usePostHits,
} from "../usePostHits";
import { useSettings } from "../SettingsContext";
import { MIN_SEARCH_CHARS, useCommunitySearch } from "../useCommunitySearch";
import { useSearchResults } from "../useSearchResults";
import type { SearchView } from "../searchRun";
import { everywhereLabel } from "../runWatch";
import { track } from "../../app/analytics";
import { parseJump, redditJump } from "../../app/jumpTarget";
import {
  clearRecentSearches,
  forgetSearch,
  listRecentSearches,
  rememberSearch,
} from "../../app/recentSearches";
import { Banner } from "../components/Banner";
import {
  AggregateFeedError,
  describePartialFailures,
  failureCode,
  failureName,
  sourceFailure,
  type SourceFailure,
} from "../feedFailures";
import { announce, visuallyHidden } from "../a11y";
import type { Comment, Post, Community, User } from "../../core/model";
import type { SourceAdapter } from "../../core/adapter";
import type { TimeWindow } from "../../core/capabilities";
import { TIME_WINDOWS, TIME_WINDOW_LABELS } from "../../core/capabilities";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import {
  initSavedSearches,
  isWatched,
  toggleSearch,
  type WatchSource,
} from "../../app/savedSearches";
import { useReadableInsets } from "../layout";
import { useScrollOdometer } from "../useScrollOdometer";
import { FeedFooter } from "./feed/FeedFooter";
import { CommentHit, CommunityHit, PersonHit } from "./search/HitRow";
import { RecentSearches } from "./search/RecentSearches";
import { useOpenComment } from "./search/useOpenComment";
import { useTrending } from "./search/useTrending";

type Props = NativeStackScreenProps<RootStackParamList, "Search">;

type Scope = "posts" | "comments" | "communities" | "users";
const SCOPES: { id: Scope; label: string }[] = [
  { id: "posts", label: "Posts" },
  { id: "comments", label: "Comments" },
  { id: "communities", label: "Communities" },
  { id: "users", label: "People" },
];
type Hit = Post | Comment | Community | User;
const NO_POSTS: Post[] = [];
const NO_COMMENTS: Comment[] = [];

/**
 * How long typing must pause before the query "settles" and a search runs.
 * The field itself is uncontrolled: keystrokes never re-render the screen
 * (see the input comment), only this settled value does.
 */
export const SEARCH_DEBOUNCE_MS = 350;

// A small cross-source post-sort set (each adapter maps these onto its own
// native sorts; unknown ones fall back to the source default).
const SEARCH_SORTS: { id: string; label: string; needsTimeWindow?: boolean }[] =
  [
    { id: "relevance", label: "Relevance" },
    { id: "hot", label: "Hot" },
    { id: "top", label: "Top", needsTimeWindow: true },
    { id: "new", label: "New" },
  ];

/**
 * Cross-source search. The scope selector switches between posts, comments,
 * communities (subreddits + Lemmy communities) and people. In "All" feed
 * scope it asks Reddit, Lemmy and (while it's switched on) Hacker News
 * together, otherwise just the active network. "Lemmy" is every instance you have an account on
 * plus the one you're browsing.
 *
 * Posts, comments and people come from `useSearchResults` (paged, shown as
 * each source answers); communities from the drawer's `useCommunitySearch` (every known
 * instance, best name match first). Before you type: your recent searches, and
 * what's trending on the Communities tab.
 */
export function SearchScreen({ navigation, route }: Props) {
  // "Your Janus" distance scrolled.
  const odometer = useScrollOdometer("search");
  const readable = useReadableInsets();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { adapters, adapterForEntity, lemmyAdapters, feedScope, manager } =
    useAdapters();
  const { settings } = useSettings();
  const hn = useHackerNews();
  const pushCommunity = usePushCommunity(navigation);

  // When opened with a community, the search is scoped to it (posts only).
  const inCommunity = route.params?.community ?? null;
  // Or with a multireddit: to the communities in it, on Reddit alone.
  const inMulti = route.params?.multireddit ?? null;
  const within = inCommunity ?? inMulti;
  const withinName = inCommunity?.handle ?? inMulti?.name;
  const multiIds = useMemo(
    () => inMulti?.communities.map((c) => c.id),
    [inMulti],
  );

  const [scope, setScope] = useState<Scope>("posts");
  // `query` is the SETTLED query (updated SEARCH_DEBOUNCE_MS after typing
  // pauses), not the live field text. The TextInput is uncontrolled: its live
  // text lives in `draft` (a ref), so a keystroke never re-renders this screen
  // or pushes a `value` back to the native field. A controlled field that
  // re-renders per keystroke loses keys in a fast burst whenever JS is busy
  // (the debounced search kicking off, results mounting): the stale `value`
  // echoed back from JS overwrites characters UIKit already accepted.
  const initialQuery = route.params?.query ?? "";
  // A recent search fills the field: a new key mounts it with that text (an
  // uncontrolled field can't be told).
  const [field, setField] = useState({ key: 0, text: initialQuery });
  const [query, setQuery] = useState(initialQuery);
  const draft = useRef(initialQuery);
  const inputRef = useRef<TextInput>(null);
  // Only flips at empty <-> non-empty, so typing doesn't re-render per key.
  const [hasText, setHasText] = useState(initialQuery.length > 0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );
  const jump = useJump((place) => {
    if (place.kind === "community") pushCommunity(place.ref);
    else if (place.kind === "user")
      navigation.navigate("Profile", {
        userId: place.userId,
        source: place.source,
        handle: place.handle,
      });
  });
  const { cancel: cancelJump } = jump;
  // Something else was opened while it looked: finding the place now would
  // cover what you're reading.
  useEffect(
    () => navigation.addListener("blur", cancelJump),
    [navigation, cancelJump],
  );
  const onChangeText = useCallback((text: string) => {
    cancelJump(); // an address still being looked up isn't wanted any more
    draft.current = text;
    setHasText(text.length > 0);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      // A transition: React may interrupt this render for input events.
      startTransition(() => setQuery(draft.current));
    }, SEARCH_DEBOUNCE_MS);
  }, []);
  const clearQuery = useCallback(() => {
    cancelJump();
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    draft.current = "";
    inputRef.current?.clear();
    setHasText(false);
    setQuery("");
  }, []);
  const searchFor = (text: string) => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    draft.current = text;
    setField((f) => ({ key: f.key + 1, text }));
    setHasText(true);
    setQuery(text);
    setRecents(rememberSearch(text));
  };
  const [recents, setRecents] = useState(listRecentSearches);
  const [sort, setSort] = useState("relevance");
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("all");
  const [windowPickerOpen, setWindowPickerOpen] = useState(false);
  // Saved-search ("watch") toggle for the current post query + scope.
  const [watchVersion, setWatchVersion] = useState(0);
  useEffect(() => {
    void initSavedSearches().then(() => setWatchVersion((v) => v + 1));
  }, []);

  const mixed = !within && feedScope === "all";
  const effectiveScope: Scope = within ? "posts" : scope;
  const sortMeta = SEARCH_SORTS.find((s) => s.id === sort);
  const showSorts = effectiveScope === "posts";
  // Inside Hacker News there's no "Hot" to offer; elsewhere every source has
  // something for each of these.
  const sorts =
    inCommunity?.source === "hn"
      ? SEARCH_SORTS.filter((s) =>
          HN_CAPABILITIES.sorts.search.some((has) => has.id === s.id),
        )
      : SEARCH_SORTS;
  const q = query.trim();
  const typed = q.length >= MIN_SEARCH_CHARS;

  // Who gets asked for posts, comments and people. Search inside a community
  // asks only its own instance: a Lemmy community's id means nothing
  // elsewhere.
  const sources = useMemo<SourceAdapter[]>(() => {
    if (within) return [adapterForEntity(within)];
    const lemmy = lemmyAdapters.filter((a) => !a.account.isGuest);
    if (!lemmy.some((a) => a.instance === adapters.lemmy.instance))
      lemmy.push(adapters.lemmy);
    return [
      ...(feedScope === "lemmy" ? [] : [adapters.reddit]),
      ...(feedScope === "reddit" ? [] : lemmy),
      ...(feedScope === "all" && hn ? [hn] : []),
    ];
  }, [within, adapterForEntity, adapters, lemmyAdapters, feedScope, hn]);
  // Results name their network when they can come from more than one place.
  const showSource =
    mixed ||
    sources.length > 1 ||
    (feedScope === "lemmy" && lemmyAdapters.length > 1 && !within);

  // A post query (2+ chars) can be saved as a cross-network watch. A watch
  // knows one community, not a multireddit's.
  const watchSource: WatchSource = inCommunity
    ? inCommunity.source
    : feedScope === "all"
      ? "all"
      : feedScope;
  const canWatch =
    effectiveScope === "posts" && !inMulti && query.trim().length >= 2;
  const watched =
    canWatch &&
    (void watchVersion, isWatched(query, watchSource, inCommunity?.id));
  const onToggleWatch = () => {
    const now = toggleSearch({
      query: query.trim(),
      source: watchSource,
      communityId: inCommunity?.id,
      communityHandle: inCommunity?.handle,
    });
    setWatchVersion((v) => v + 1);
    return now;
  };

  /** VoiceOver hears how a search came out (A21); analytics counts it. */
  const report = (
    count: number,
    asked: number,
    failures: SourceFailure[],
    spoken = count,
  ) => {
    if (failures.length < asked)
      announce(
        spoken === 0
          ? "No results"
          : `${spoken} result${spoken === 1 ? "" : "s"}`,
        { delayMs: 300 },
      );
    track("search_performed", {
      scope: effectiveScope,
      unified: mixed, // searched every network together
      sources: asked,
      result_count: count,
      zero_results: count === 0,
      failed_sources: failures.length,
      failed_codes: failures
        .map((f) => `${f.source}:${failureCode(f.error)}`)
        .join(","),
    });
  };

  const found = useSearchResults({
    q,
    kind: effectiveScope === "communities" ? "posts" : effectiveScope,
    sources,
    sort: showSorts ? sort : undefined,
    timeWindow: showSorts && sortMeta?.needsTimeWindow ? timeWindow : undefined,
    communityId: inCommunity?.id,
    communityIds: multiIds,
    enabled: effectiveScope !== "communities",
    onSettled: (view: SearchView<Post | Comment | User>) =>
      report(
        view.items.length,
        sources.length,
        view.error instanceof AggregateFeedError
          ? view.error.failures
          : view.error
            ? [sourceFailure(sources[0], view.error)]
            : view.failures,
        effectiveScope === "posts"
          ? postHits(view.items as Post[], settings, inCommunity).posts.length
          : effectiveScope === "comments"
            ? commentHits(view.items as Comment[], settings).comments.length
            : undefined,
      ),
  });
  const posts = usePostHits(
    effectiveScope === "posts" ? (found.items as Post[]) : NO_POSTS,
    inCommunity,
  );
  const onComments = effectiveScope === "comments";
  const comments = useCommentHits(
    onComments ? (found.items as Comment[]) : NO_COMMENTS,
  );
  // What your settings left out, of whichever of the two is showing.
  const hits = onComments ? comments : posts;

  /** Who `useCommunitySearch` asks: every known instance, like the drawer. */
  const communitySources = [
    ...(feedScope === "lemmy" ? [] : [adapters.reddit]),
    ...(feedScope === "reddit" ? [] : lemmyAdapters),
    ...(feedScope === "all" && hn ? [hn] : []),
  ];
  // Kept on for this query once the tab has asked it, so a look at another
  // tab and back doesn't ask everyone again.
  const communitiesAsked = useRef<string | null>(null);
  if (effectiveScope === "communities") communitiesAsked.current = q;
  const communities = useCommunitySearch(q, {
    scope: feedScope,
    enabled: communitiesAsked.current === q,
    limit: 25,
    debounceMs: 0, // the field already waited
    hn,
  });
  const communitiesSettled =
    effectiveScope === "communities" &&
    communities.active &&
    !communities.loading &&
    communities.resultsQuery === q;
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!communitiesSettled || reported.current === q) return;
    reported.current = q;
    report(
      communities.results.length,
      // Hacker News having no such list doesn't make it "No results".
      communities.allFailed
        ? communities.failures.length
        : communitySources.length,
      communities.failures,
    );
  }, [communitiesSettled, q]);

  // Before typing, the Communities tab is an Explore surface.
  const showTrending = effectiveScope === "communities" && !typed;
  // Hacker News has no communities to trend: asking it would only hide that
  // everyone else failed.
  const trending = useTrending(
    sources.filter((s) => s.source !== "hn"),
    showTrending,
  );

  // Text that already names a place ("u/spez", a pasted link) can go straight
  // there; so can a plain word read as what the tab is looking for, which
  // still works while Reddit is refusing to search.
  const address = useMemo(
    () => (within ? null : parseJump(query, manager.defaultLemmy)),
    [query, within, manager.defaultLemmy],
  );
  const jumpTarget =
    address ??
    (within || effectiveScope === "posts" || onComments || feedScope === "lemmy"
      ? null
      : redditJump(query, effectiveScope === "users" ? "user" : "community"));
  const placeholder = within
    ? `Search ${withinName}`
    : scope === "communities"
      ? mixed
        ? "Search communities"
        : feedScope === "reddit"
          ? "Search subreddits"
          : "Search Lemmy communities"
      : scope === "users"
        ? "Search people"
        : scope === "comments"
          ? "Search comments"
          : mixed
            ? `Search ${everywhereLabel(hn)}`
            : feedScope === "reddit"
              ? "Search Reddit"
              : "Search Lemmy";

  const list = usePostListMenu(navigation);
  const thread = useOpenComment(navigation);
  // Another search or tab: the thread that was opening isn't wanted now.
  useEffect(thread.cancel, [q, scope, thread.cancel]);

  // Opening something means the search was meant: keep it. The keyboard goes
  // away first, or it's back up over the results on return.
  const opening = (go: () => void) => () => {
    Keyboard.dismiss();
    if (typed) setRecents(rememberSearch(q));
    go();
  };

  const renderItem = ({ item }: { item: Hit }) => {
    if (effectiveScope === "communities") {
      const c = item as Community;
      return (
        <CommunityHit
          community={c}
          showSource={showSource}
          onPress={opening(() =>
            navigation.push("Community", { community: c }),
          )}
        />
      );
    }
    if (effectiveScope === "users") {
      const u = item as User;
      return (
        <PersonHit
          user={u}
          showSource={showSource}
          onPress={opening(() =>
            navigation.navigate("Profile", {
              userId: u.id,
              source: u.source,
              handle: u.handle,
            }),
          )}
        />
      );
    }
    if (onComments) {
      const c = item as Comment;
      return (
        <CommentHit
          comment={c}
          showSource={showSource}
          opening={thread.openingId === c.id}
          onPress={opening(() => void thread.open(c))}
        />
      );
    }
    const card = list.cardProps(item as Post);
    return (
      <PostCard
        post={item as Post}
        {...card}
        onPress={opening(card.onPress)}
        compact
        showSource={showSource}
      />
    );
  };

  // ── What the list shows ──────────────────────────────────────────────────
  const onCommunities = effectiveScope === "communities";
  const answered = onCommunities
    ? communities.resultsQuery === q
    : !found.loading;
  const rows: Hit[] = showTrending
    ? trending.communities
    : !typed
      ? []
      : onCommunities
        ? communities.results
        : effectiveScope === "users"
          ? found.items
          : onComments
            ? comments.comments
            : posts.posts;
  // Results for the last search stay up (dimmed) until this one's arrive.
  const stale = typed && !answered && rows.length > 0;
  const busy =
    typed &&
    (!answered ||
      (onCommunities ? communities.loading : found.waiting.length > 0));
  const error = showTrending
    ? trending.error
    : !typed || !answered
      ? undefined
      : onCommunities
        ? communities.allFailed
          ? new AggregateFeedError(communities.failures)
          : undefined
        : found.error;
  const failures = showTrending
    ? trending.failures
    : typed && answered
      ? onCommunities
        ? communities.failures
        : found.failures
      : [];
  const retry = showTrending
    ? trending.retry
    : onCommunities
      ? communities.retry
      : found.retry;
  const missing = new Set(failures.map((f) => f.key));
  const answering = (onCommunities && typed ? communitySources : sources)
    .filter(
      (s) =>
        !missing.has(`${s.source}:${s.instance}`) &&
        // "Showing Hacker News only" needs one of its lists to be showing.
        (!onCommunities ||
          s.source !== "hn" ||
          rows.some((r) => r.source === "hn")),
    )
    .map((s) => s.source);

  const header = (
    <>
      {failures.length > 0 ? (
        <Banner
          compact
          tone="warning"
          icon="cloud-offline-outline"
          message={describePartialFailures(failures, answering)}
          secondaryAction={{ label: "Retry", onPress: retry }}
          testID="search-partial-failure"
        />
      ) : null}
      {typed && answered && !onCommunities && found.waiting.length > 0 ? (
        <JText
          variant="small"
          tone="tertiary"
          style={{
            paddingHorizontal: t.spacing.lg,
            paddingBottom: t.spacing.sm,
          }}
        >
          Still searching {found.waiting.map(failureName).join(" and ")}…
        </JText>
      ) : null}
      {typed && answered ? (
        <HiddenPostsRow
          hits={hits}
          noun={onComments ? "comment" : "post"}
          onEdit={(page) => navigation.navigate("SettingsPage", { page })}
        />
      ) : null}
      {showTrending && rows.length > 0 ? (
        <SectionHeader title="Trending communities" first />
      ) : null}
    </>
  );
  // "Keep looking" is at work, or came to nothing: the footer says which.
  const lookingOn = found.loadingMore || !!found.loadMoreError;
  const empty = showTrending ? (
    <EmptyView
      title="Nothing trending right now"
      detail="Type a name to search for a community."
      icon="people-outline"
    />
  ) : !typed ? (
    <RecentSearches
      queries={recents}
      hint={
        scope === "users"
          ? "Find people across your sources."
          : onComments
            ? "Find something somebody said, and the thread it's in."
            : within
              ? `Search for posts in ${withinName}.`
              : "Search for posts across your selected sources."
      }
      onSearch={searchFor}
      onForget={(text) => setRecents(forgetSearch(text))}
      onClear={() => setRecents(clearRecentSearches())}
    />
  ) : hits.hidden > 0 ? (
    <EmptyView
      title="Everything found is hidden"
      detail="Your settings left out all of it."
      icon="eye-off-outline"
      action={
        found.atEnd || found.waiting.length > 0 || lookingOn
          ? undefined
          : { label: "Keep looking", onPress: found.loadMoreNow }
      }
    />
  ) : (
    <EmptyView
      title="No results"
      detail="Try different keywords."
      icon="search-outline"
    />
  );
  const footed = rows.length > 0 || (hits.hidden > 0 && lookingOn);
  const footer =
    !typed || onCommunities || !footed ? null : found.atEnd ? (
      <JText
        variant="meta"
        tone="tertiary"
        style={{ textAlign: "center", paddingVertical: t.spacing.xl }}
      >
        No more results
      </JText>
    ) : (
      <FeedFooter
        loadingMore={found.loadingMore}
        loadMoreError={found.loadMoreError}
        atEnd={false}
        hasItems
        onRetry={found.loadMoreNow}
      />
    );

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {/* A21: the rotor's screen heading (the bar holds a field, not a title). */}
      <Text accessibilityRole="header" style={visuallyHidden}>
        {within ? `Search ${withinName}` : "Search"}
      </Text>
      {/* Same chrome as ScreenHeader (bgElevated, hairline, 26pt "Back"
          chevron, minHeight 44) — the title slot holds the search field. */}
      <View
        style={{
          paddingTop: insets.top,
          backgroundColor: t.colors.bgElevated,
          borderBottomColor: t.colors.border,
          borderBottomWidth: StyleSheet.hairlineWidth,
        }}
      >
        <View
          style={[
            styles.searchWrap,
            {
              minHeight: t.headerHeight,
              paddingLeft: t.spacing.xs,
              paddingRight: t.spacing.xs,
              paddingVertical: t.spacing.xs,
            },
          ]}
        >
          <IconButton
            icon="chevron-back"
            label="Back"
            glyphSize={BACK_GLYPH}
            onPress={() => navigation.goBack()}
          />
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: t.colors.bg,
                borderColor: t.colors.border,
                borderRadius: t.radius.md,
                paddingLeft: t.spacing.md,
              },
            ]}
          >
            {/* In the glyph's place, so nothing moves while it works. */}
            <View style={{ width: t.iconSize.md, alignItems: "center" }}>
              {busy ? (
                <ActivityIndicator
                  size="small"
                  color={t.colors.accentText}
                  accessibilityLabel="Searching"
                />
              ) : (
                <Ionicons
                  name="search"
                  size={t.iconSize.sm}
                  color={t.colors.textTertiary}
                  accessible={false}
                />
              )}
            </View>
            <TextInput
              key={field.key}
              ref={inputRef}
              // Uncontrolled (defaultValue, no `value`): see `draft` above.
              defaultValue={field.text}
              onChangeText={onChangeText}
              onSubmitEditing={() => {
                // Return searches now instead of waiting out the debounce.
                if (settleTimer.current) clearTimeout(settleTimer.current);
                settleTimer.current = null;
                setQuery(draft.current);
                // An address leads somewhere; any other link is as likely
                // meant as "who has posted this?".
                const to = within
                  ? null
                  : parseJump(draft.current, manager.defaultLemmy);
                if (to && (to.kind !== "link" || to.post)) jump.go(to);
                else setRecents(rememberSearch(draft.current));
              }}
              testID="search-input"
              // Opened with a query ("Search posts for …"): the results are
              // the point, so don't cover them with the keyboard.
              autoFocus={!field.text}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              placeholder={placeholder}
              placeholderTextColor={t.colors.textTertiary}
              style={[
                singleLineInputType(t.type.body),
                styles.searchInput,
                { color: t.colors.text, marginLeft: t.spacing.sm },
              ]}
              accessibilityLabel="Search"
            />
            {hasText ? (
              <IconButton
                icon="close-circle"
                label="Clear search"
                size="sm"
                tone="tertiary"
                onPress={clearQuery}
                testID="search-clear"
              />
            ) : null}
          </View>
          {canWatch ? (
            <IconButton
              icon="notifications-outline"
              selectedIcon="notifications"
              selected={watched}
              label={
                watched ? "Stop watching this search" : "Watch this search"
              }
              tone="secondary"
              haptic="light"
              onPress={onToggleWatch}
            />
          ) : (
            <IconButton
              icon="bookmarks-outline"
              label="Saved searches"
              tone="secondary"
              onPress={() => navigation.navigate("Watches")}
            />
          )}
        </View>
      </View>

      {within ? (
        <View style={[styles.inComm, { borderBottomColor: t.colors.border }]}>
          <Ionicons
            name={sourceIcon(within.source)}
            size={t.iconSize.xs}
            color={sourceInk(t.colors, within.source)}
            accessible={false}
          />
          <Text
            style={[
              t.type.small,
              { color: t.colors.textSecondary, marginLeft: 6 },
            ]}
            numberOfLines={1}
          >
            Searching in {withinName}
          </Text>
        </View>
      ) : (
        <View
          accessibilityRole="tablist"
          style={[styles.scopes, { borderBottomColor: t.colors.border }]}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            // They're used with the keyboard up: a tap is for the tab.
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scopesScroll}
          >
            {SCOPES.map((s) => {
              const active = s.id === scope;
              return (
                <Pressable
                  key={s.id}
                  onPress={() => setScope(s.id)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={s.label}
                  style={[
                    styles.scopeTab,
                    {
                      borderBottomColor: active
                        ? t.colors.accent
                        : "transparent",
                    },
                  ]}
                >
                  <Text
                    style={[
                      t.type.meta,
                      {
                        color: active ? t.colors.text : t.colors.textTertiary,
                        fontWeight: active ? "700" : "500",
                      },
                    ]}
                  >
                    {s.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* Post-search sort + time window */}
      {showSorts ? (
        <View style={styles.sortBar}>
          {sorts.map((s) => {
            const active = s.id === sort;
            return (
              <Pressable
                key={s.id}
                onPress={() => setSort(s.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`Sort by ${s.label}`}
                style={[
                  styles.sortPill,
                  {
                    borderRadius: t.radius.pill,
                    backgroundColor: active
                      ? t.colors.accentActive
                      : t.colors.bgElevated,
                    borderColor: active
                      ? t.colors.accentActive
                      : t.colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    t.type.label,
                    {
                      color: active
                        ? t.colors.onAccent
                        : t.colors.textSecondary,
                    },
                  ]}
                >
                  {s.label}
                </Text>
              </Pressable>
            );
          })}
          {sortMeta?.needsTimeWindow ? (
            <Pressable
              onPress={() => setWindowPickerOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`Time window: ${TIME_WINDOW_LABELS[timeWindow]}`}
              accessibilityHint="Double-tap to change"
              style={[
                styles.sortPill,
                {
                  borderRadius: t.radius.pill,
                  backgroundColor: t.colors.bgElevated,
                  borderColor: t.colors.accentText,
                },
              ]}
            >
              <Ionicons
                name="time-outline"
                size={12}
                color={t.colors.accentText}
              />
              <Text
                style={[
                  t.type.label,
                  {
                    color: t.colors.accentText,
                    marginLeft: t.spacing.xs,
                  },
                ]}
              >
                {TIME_WINDOW_LABELS[timeWindow]}
              </Text>
              <Ionicons
                name="chevron-down"
                size={11}
                color={t.colors.accentText}
                style={{ marginLeft: spacing.xxs }}
              />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {jumpTarget ? (
        <View style={readable}>
          <JumpRow
            target={jumpTarget}
            busy={jump.busy}
            onPress={opening(() => jump.go(jumpTarget))}
          />
        </View>
      ) : null}
      {showTrending && trending.loading ? (
        <ListSkeleton variant="row" />
      ) : error ? (
        <ErrorView
          error={error}
          title={
            error instanceof AggregateFeedError
              ? showTrending
                ? "Couldn't load communities"
                : "Couldn't search"
              : undefined
          }
          onRetry={retry}
        />
      ) : busy && rows.length === 0 && (!answered || hits.hidden === 0) ? (
        // Asking again (Retry) too: "No results" isn't known yet.
        <LoadingView label="Searching…" />
      ) : (
        <View style={[styles.fill, stale && styles.stale]}>
          <FlashList<Hit>
            // A new search starts at the top of a new list.
            key={
              onCommunities
                ? `communities:${communities.resultsQuery}`
                : `${effectiveScope}:${found.listKey}`
            }
            data={rows}
            // The row being opened shows it.
            extraData={thread.openingId}
            keyExtractor={(item) => item.id}
            onScroll={odometer.onScroll}
            scrollEventThrottle={odometer.scrollEventThrottle}
            onScrollBeginDrag={onCommunities ? communities.hold : found.hold}
            // By default FlashList keeps the first row where it is when
            // others land above it, so a late network's best hit went in off
            // the top of the screen. Once you scroll, `hold` adds below.
            maintainVisibleContentPosition={{ disabled: true }}
            onEndReached={typed && !onCommunities ? found.loadMore : undefined}
            onEndReachedThreshold={0.6}
            keyboardDismissMode="on-drag"
            // Results land while the keyboard is up; by default the first tap
            // on one only puts the keyboard away.
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            renderItem={renderItem}
            ListHeaderComponent={header}
            ListEmptyComponent={empty}
            ListFooterComponent={footer}
            contentContainerStyle={{
              ...readable,
              paddingTop: t.spacing.sm,
              paddingBottom: insets.bottom + 24,
            }}
          />
        </View>
      )}
      {list.sheets}
      <ActionSheet
        visible={windowPickerOpen}
        title={`${sortMeta?.label ?? "Top"} of…`}
        items={TIME_WINDOWS.map(
          (w): ActionItem => ({
            label: TIME_WINDOW_LABELS[w],
            icon: w === timeWindow ? "checkmark-circle" : "time-outline",
            onPress: () => setTimeWindow(w),
          }),
        )}
        onClose={() => setWindowPickerOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  searchWrap: { flexDirection: "row", alignItems: "center" },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: { flex: 1, paddingVertical: 0, minHeight: 40 },
  scopes: {
    flexDirection: "row",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  scopesScroll: { flexGrow: 1 },
  // As wide as its label, sharing what's left over: with large text four
  // equal ones broke "Communities" in two, so past the edge they scroll.
  scopeTab: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: "auto",
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: 10,
    borderBottomWidth: 2,
  },
  inComm: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sortBar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  sortPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stale: { opacity: 0.5 },
});

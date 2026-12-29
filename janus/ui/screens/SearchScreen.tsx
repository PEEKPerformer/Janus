import React, {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { usePushCommunity } from "../communityNav";
import { radius, singleLineInputType, spacing, useTheme } from "../theme";
import { PostCard } from "../components/PostCard";
import { SourcePill } from "../components/SourcePill";
import { EmptyView, ErrorView, LoadingView } from "../components/StateViews";
import { IconButton } from "../components/IconButton";
import { JumpRow } from "../components/JumpRow";
import { BACK_GLYPH } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import { useJump } from "../jumpTo";
import { interleave } from "../unifiedFeed";
import { track } from "../../app/analytics";
import { parseJump, redditJump } from "../../app/jumpTarget";
import { Banner } from "../components/Banner";
import {
  describePartialFailures,
  failureCode,
  type SourceFailure,
} from "../feedFailures";
import { compactNumber, spokenCount } from "../format";
import { announce, visuallyHidden } from "../a11y";
import { isHttpUrl } from "../links";
import type { Post, Community, User } from "../../core/model";
import type { SourceKind } from "../../core/ids";
import type { SearchKind } from "../../core/adapter";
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

type Props = NativeStackScreenProps<RootStackParamList, "Search">;

type Scope = "posts" | "communities" | "users";
const SCOPES: { id: Scope; kind: SearchKind; label: string }[] = [
  { id: "posts", kind: "posts", label: "Posts" },
  { id: "communities", kind: "communities", label: "Communities" },
  { id: "users", kind: "users", label: "People" },
];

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
 * What a user row's count is. Lemmy's is posts. Reddit's is post karma
 * when comment karma comes alongside (the JSON route), and the account's
 * whole karma when it doesn't (the app API's search gives one total).
 */
export function scoreNoun(u: Pick<User, "source" | "commentScore">): string {
  if (u.source !== "reddit") return "posts";
  return u.commentScore === undefined ? "karma" : "post karma";
}

/**
 * Cross-source search. The scope selector switches between posts, communities
 * (subreddits + Lemmy communities) and people. In "All" feed scope it queries
 * both sources and interleaves the source-tagged results; otherwise it queries
 * just the active source. Debounced, with a request-id race guard.
 */
export function SearchScreen({ navigation, route }: Props) {
  // "Your Janus" distance scrolled.
  const odometer = useScrollOdometer("search");
  const readable = useReadableInsets();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { adapters, feedScope, manager } = useAdapters();
  const pushCommunity = usePushCommunity(navigation);

  // When opened with a community, the search is scoped to it (posts only).
  const inCommunity = route.params?.community ?? null;

  const [scope, setScope] = useState<Scope>("posts");
  // `query` is the SETTLED query (updated SEARCH_DEBOUNCE_MS after typing
  // pauses), not the live field text. The TextInput is uncontrolled: its live
  // text lives in `draft` (a ref), so a keystroke never re-renders this screen
  // or pushes a `value` back to the native field. A controlled field that
  // re-renders per keystroke loses keys in a fast burst whenever JS is busy
  // (the debounced search kicking off, results mounting): the stale `value`
  // echoed back from JS overwrites characters UIKit already accepted.
  const initialQuery = route.params?.query ?? "";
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
  const onChangeText = useCallback((text: string) => {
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
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    draft.current = "";
    inputRef.current?.clear();
    setHasText(false);
    setQuery("");
  }, []);
  const [sort, setSort] = useState("relevance");
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("all");
  const [windowPickerOpen, setWindowPickerOpen] = useState(false);
  // Tagged with the scope they answer: a tab switch changes the scope in one
  // render, before the effect below starts the new search, and a community
  // drawn as a post card throws.
  const [results, setResults] = useState<{
    scope: Scope;
    items: (Post | Community | User)[];
  }>({ scope: "posts", items: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error>();
  // Bumped by ErrorView's "Try again" to re-run the current search.
  const [retryNonce, setRetryNonce] = useState(0);
  // Sources that failed while another answered: a mixed search used to drop
  // them silently, so a Reddit failure read as "Reddit has no results".
  const [failures, setFailures] = useState<SourceFailure[]>([]);
  const [trending, setTrending] = useState<Community[]>([]);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const reqId = useRef(0);

  // Saved-search ("watch") toggle for the current post query + scope.
  const [watchVersion, setWatchVersion] = useState(0);
  useEffect(() => {
    void initSavedSearches().then(() => setWatchVersion((v) => v + 1));
  }, []);

  // In-community search hits only that community's source.
  const sources: SourceKind[] = inCommunity
    ? [inCommunity.source]
    : feedScope === "all"
      ? ["reddit", "lemmy"]
      : [feedScope];
  const unified = !inCommunity && feedScope === "all";
  const effectiveScope: Scope = inCommunity ? "posts" : scope;
  const kind = SCOPES.find((s) => s.id === effectiveScope)!.kind;
  const sortMeta = SEARCH_SORTS.find((s) => s.id === sort);
  const showSorts = effectiveScope === "posts";

  // A post query (2+ chars) can be saved as a cross-network watch.
  const watchSource: WatchSource = inCommunity
    ? (inCommunity.source as WatchSource)
    : feedScope === "all"
      ? "all"
      : feedScope;
  const canWatch = effectiveScope === "posts" && query.trim().length >= 2;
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

  // Trending/popular communities power the Communities tab before you type —
  // an Explore surface. Loaded from each source and interleaved.
  useEffect(() => {
    if (scope !== "communities") return;
    let alive = true;
    setTrendingLoading(true);
    Promise.allSettled(
      sources.map(
        (s) => adapters[s].getTrendingCommunities?.() ?? Promise.resolve([]),
      ),
    )
      .then((settled) => {
        if (!alive) return;
        const lists = settled.map((r) =>
          r.status === "fulfilled" ? r.value : [],
        );
        setTrending(
          (lists.length === 2 ? interleave(lists[0], lists[1]) : lists[0]) ??
            [],
        );
      })
      .finally(() => {
        if (alive) setTrendingLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [scope, feedScope]);

  const showTrending = scope === "communities" && query.trim().length < 2;

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      // Invalidate any search still in flight: its answer must not land
      // (and be announced) over a cleared or shortened field.
      reqId.current++;
      setResults({ scope: effectiveScope, items: [] });
      setLoading(false);
      setError(undefined);
      return;
    }
    const id = ++reqId.current;
    setLoading(true);
    setError(undefined);
    setFailures([]);
    // The typing debounce already happened (onChangeText); this just keeps
    // the network kick-off out of the render/commit that set `query`.
    const timer = setTimeout(async () => {
      try {
        const settled = await Promise.allSettled(
          sources.map((s) =>
            adapters[s].search(q, kind, {
              limit: 25,
              sort: showSorts ? sort : undefined,
              timeWindow:
                showSorts && sortMeta?.needsTimeWindow ? timeWindow : undefined,
              communityId:
                inCommunity && inCommunity.source === s
                  ? inCommunity.id
                  : undefined,
            }),
          ),
        );
        if (id !== reqId.current) return;
        const lists = settled.map((r) =>
          r.status === "fulfilled" ? r.value.items : [],
        );
        const failed: SourceFailure[] = settled.flatMap((r, i) =>
          r.status === "rejected"
            ? [
                {
                  key: sources[i],
                  source: sources[i],
                  instance: adapters[sources[i]].instance,
                  guest: adapters[sources[i]].account.isGuest,
                  error:
                    r.reason instanceof Error
                      ? r.reason
                      : new Error(String(r.reason)),
                },
              ]
            : [],
        );
        if (failed.length < sources.length) setFailures(failed);
        const merged =
          lists.length === 2 ? interleave(lists[0], lists[1]) : lists[0];
        // Not a transition: `loading` drops in this same batch, and a frame
        // between the two would paint the previous rows (or "No results").
        setResults({
          scope: effectiveScope,
          items: merged as (Post | Community | User)[],
        });
        // A21: VoiceOver hears the outcome once the search settles.
        announce(
          merged.length === 0
            ? settled.every((r) => r.status === "rejected")
              ? null
              : "No results"
            : `${merged.length} result${merged.length === 1 ? "" : "s"}`,
          { delayMs: 300 },
        );
        track("search_performed", {
          scope: effectiveScope,
          unified, // searched Reddit + Lemmy together
          sources: sources.length,
          result_count: merged.length,
          zero_results: merged.length === 0,
          failed_sources: failed.length,
          failed_codes: failed
            .map((f) => `${f.source}:${failureCode(f.error)}`)
            .join(","),
        });
        if (
          merged.length === 0 &&
          settled.every((r) => r.status === "rejected")
        ) {
          const first = settled[0];
          setError(
            first?.status === "rejected" && first.reason instanceof Error
              ? first.reason
              : new Error("Couldn't search. Check your connection."),
          );
        }
      } catch (e) {
        if (id === reqId.current)
          setError(e instanceof Error ? e : new Error("Couldn't search."));
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [query, feedScope, effectiveScope, sort, timeWindow, retryNonce]);

  // Text that already names a place ("u/spez", a pasted link) can go straight
  // there; so can a plain word read as what the tab is looking for, which
  // still works while Reddit is refusing to search.
  const address = useMemo(
    () => (inCommunity ? null : parseJump(query, manager.defaultLemmy)),
    [query, inCommunity, manager.defaultLemmy],
  );
  const jumpTarget =
    address ??
    (inCommunity || effectiveScope === "posts" || feedScope === "lemmy"
      ? null
      : redditJump(query, effectiveScope === "users" ? "user" : "community"));
  const jump = useJump((place) => {
    if (place.kind === "community") pushCommunity(place.ref);
    else if (place.kind === "user")
      navigation.navigate("Profile", {
        userId: place.userId,
        source: place.source,
        handle: place.handle,
      });
  });

  // The rows on hand answer another tab: load, don't draw them.
  const stale = results.scope !== effectiveScope;

  const placeholder = inCommunity
    ? `Search ${inCommunity.handle}`
    : scope === "communities"
      ? unified
        ? "Search communities"
        : feedScope === "reddit"
          ? "Search subreddits"
          : "Search Lemmy communities"
      : scope === "users"
        ? "Search people"
        : unified
          ? "Search Reddit + Lemmy"
          : feedScope === "reddit"
            ? "Search Reddit"
            : "Search Lemmy";

  // Put the keyboard away first, or it's back up over the results on return.
  const opening = (go: () => void) => () => {
    Keyboard.dismiss();
    go();
  };

  const renderCommunity = (c: Community) => (
    <Pressable
      onPress={opening(() => navigation.push("Community", { community: c }))}
      accessibilityRole="button"
      accessibilityLabel={`${c.handle}, ${spokenCount(c.subscriberCount)} members${
        unified ? `, ${c.source === "reddit" ? "Reddit" : "Lemmy"}` : ""
      }`}
      accessibilityHint="Opens the community"
      style={({ pressed }) => [
        styles.entityRow,
        { backgroundColor: pressed ? t.colors.cardPressed : "transparent" },
      ]}
    >
      {isHttpUrl(c.icon) ? (
        <Image source={{ uri: c.icon }} style={styles.entityIcon} />
      ) : (
        <View
          style={[
            styles.entityIcon,
            styles.entityIconFallback,
            { backgroundColor: t.colors.cardPressed },
          ]}
        >
          <Ionicons
            name="people"
            size={18}
            color={t.colors.textTertiary}
            accessible={false}
          />
        </View>
      )}
      <View style={{ flex: 1, marginLeft: spacing.md }}>
        <View style={styles.entityNameRow}>
          <Text
            style={[t.type.label, { color: t.colors.text }]}
            numberOfLines={1}
          >
            {c.handle}
          </Text>
          {unified ? (
            <SourcePill source={c.source} instance={c.instance} size="xs" />
          ) : null}
        </View>
        <Text
          style={[t.type.small, { color: t.colors.textTertiary, marginTop: 1 }]}
          numberOfLines={1}
        >
          {compactNumber(c.subscriberCount)} members
          {c.description?.text ? ` · ${c.description.text}` : ""}
        </Text>
      </View>
      <Ionicons
        name="chevron-forward"
        size={t.iconSize.sm}
        color={t.colors.textTertiary}
      />
    </Pressable>
  );

  const renderUser = (u: User) => (
    <Pressable
      onPress={opening(() =>
        navigation.navigate("Profile", {
          userId: u.id,
          source: u.source,
          handle: u.handle,
        }),
      )}
      accessibilityRole="button"
      accessibilityLabel={`${u.handle}${
        u.postScore !== undefined
          ? `, ${spokenCount(u.postScore)} ${scoreNoun(u)}`
          : ""
      }${unified ? `, ${u.source === "reddit" ? "Reddit" : "Lemmy"}` : ""}`}
      accessibilityHint="Opens the profile"
      style={({ pressed }) => [
        styles.entityRow,
        { backgroundColor: pressed ? t.colors.cardPressed : "transparent" },
      ]}
    >
      {isHttpUrl(u.avatar) ? (
        <Image source={{ uri: u.avatar }} style={styles.entityIcon} />
      ) : (
        <View
          style={[
            styles.entityIcon,
            styles.entityIconFallback,
            { backgroundColor: t.colors.cardPressed },
          ]}
        >
          <Ionicons
            name="person"
            size={18}
            color={t.colors.textTertiary}
            accessible={false}
          />
        </View>
      )}
      <View style={{ flex: 1, marginLeft: spacing.md }}>
        <View style={styles.entityNameRow}>
          <Text
            style={[t.type.label, { color: t.colors.text }]}
            numberOfLines={1}
          >
            {u.handle}
          </Text>
          {unified ? (
            <SourcePill source={u.source} instance={u.instance} size="xs" />
          ) : null}
        </View>
        {u.postScore !== undefined ? (
          <Text
            style={[
              t.type.small,
              { color: t.colors.textTertiary, marginTop: 1 },
            ]}
            numberOfLines={1}
          >
            {compactNumber(u.postScore)} {scoreNoun(u)}
          </Text>
        ) : null}
      </View>
      <Ionicons
        name="chevron-forward"
        size={t.iconSize.sm}
        color={t.colors.textTertiary}
      />
    </Pressable>
  );

  const renderItem = ({ item }: { item: Post | Community | User }) => {
    if (effectiveScope === "communities")
      return renderCommunity(item as Community);
    if (effectiveScope === "users") return renderUser(item as User);
    return (
      <PostCard
        post={item as Post}
        onPress={opening(() =>
          navigation.navigate("Post", { post: item as Post }),
        )}
        onOpenCommunity={pushCommunity}
        compact
        showSource={unified}
      />
    );
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {/* A21: the rotor's screen heading (the bar holds a field, not a title). */}
      <Text accessibilityRole="header" style={visuallyHidden}>
        {inCommunity ? `Search ${inCommunity.handle}` : "Search"}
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
            <Ionicons
              name="search"
              size={t.iconSize.sm}
              color={t.colors.textTertiary}
              accessible={false}
            />
            <TextInput
              ref={inputRef}
              // Uncontrolled (defaultValue, no `value`): see `draft` above.
              defaultValue={initialQuery}
              onChangeText={onChangeText}
              onSubmitEditing={() => {
                // Return searches now instead of waiting out the debounce.
                if (settleTimer.current) clearTimeout(settleTimer.current);
                settleTimer.current = null;
                setQuery(draft.current);
                // An address leads somewhere; any other link is as likely
                // meant as "who has posted this?".
                const to = inCommunity
                  ? null
                  : parseJump(draft.current, manager.defaultLemmy);
                if (to && (to.kind !== "link" || to.post)) jump.go(to);
              }}
              testID="search-input"
              // Opened with a query ("Search posts for …"): the results are
              // the point, so don't cover them with the keyboard.
              autoFocus={!initialQuery}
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

      {inCommunity ? (
        <View style={[styles.inComm, { borderBottomColor: t.colors.border }]}>
          <Ionicons
            name={inCommunity.source === "reddit" ? "logo-reddit" : "planet"}
            size={t.iconSize.xs}
            color={
              inCommunity.source === "reddit"
                ? t.colors.redditText
                : t.colors.lemmyText
            }
            accessible={false}
          />
          <Text
            style={[
              t.type.small,
              { color: t.colors.textSecondary, marginLeft: 6 },
            ]}
            numberOfLines={1}
          >
            Searching in {inCommunity.handle}
          </Text>
        </View>
      ) : (
        <View
          accessibilityRole="tablist"
          style={[styles.scopes, { borderBottomColor: t.colors.border }]}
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
                    borderBottomColor: active ? t.colors.accent : "transparent",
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
        </View>
      )}

      {/* Post-search sort + time window */}
      {showSorts ? (
        <View style={styles.sortBar}>
          {SEARCH_SORTS.map((s) => {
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
      {(
        showTrending
          ? trendingLoading
          : loading || (stale && !error && query.trim().length >= 2)
      ) ? (
        <LoadingView label="Searching…" />
      ) : error && !showTrending ? (
        <ErrorView error={error} onRetry={() => setRetryNonce((n) => n + 1)} />
      ) : (
        <FlashList
          data={showTrending ? trending : stale ? [] : results.items}
          keyExtractor={(item) => item.id}
          onScroll={odometer.onScroll}
          scrollEventThrottle={odometer.scrollEventThrottle}
          keyboardDismissMode="on-drag"
          // Results land while the keyboard is up; by default the first tap
          // on one only puts the keyboard away.
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          renderItem={renderItem}
          ListHeaderComponent={
            showTrending && trending.length > 0 ? (
              <SectionHeader title="Trending communities" first />
            ) : !showTrending && failures.length > 0 ? (
              <Banner
                compact
                tone="warning"
                icon="cloud-offline-outline"
                message={describePartialFailures(
                  failures,
                  sources.filter((s) => !failures.some((f) => f.source === s)),
                )}
                secondaryAction={{
                  label: "Retry",
                  onPress: () => setRetryNonce((n) => n + 1),
                }}
                testID="search-partial-failure"
              />
            ) : null
          }
          ListEmptyComponent={
            showTrending ? null : query.trim().length >= 2 ? (
              <EmptyView
                title="No results"
                detail="Try different keywords."
                icon="search-outline"
              />
            ) : (
              <Text
                style={[
                  t.type.meta,
                  {
                    color: t.colors.textTertiary,
                    textAlign: "center",
                    marginTop: spacing.xxl,
                    paddingHorizontal: spacing.xl,
                  },
                ]}
              >
                {scope === "users"
                  ? "Find people across your sources."
                  : "Search for posts across your selected sources."}
              </Text>
            )
          }
          contentContainerStyle={{
            ...readable,
            paddingTop: t.spacing.sm,
            paddingBottom: insets.bottom + 24,
          }}
        />
      )}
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
  scopeTab: {
    flex: 1,
    alignItems: "center",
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
  entityRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
  },
  entityIcon: { width: 38, height: 38, borderRadius: radius.pill },
  entityIconFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  entityNameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
});

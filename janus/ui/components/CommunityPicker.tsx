import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
// I11: keyboard-controller's KAV tracks the real keyboard frame (floating
// iPad keyboard, Stage Manager windows); RN's adds bogus padding there.
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import {
  useAdapters,
  type AdapterMap,
  type FeedScope,
} from "../AdapterContext";
import type { Community } from "../../core/model";
import type { FeedGroup } from "../../app/feedGroups";
import { emitSubscriptionChanged } from "../../app/subscriptionEvents";
import { singleLineInputType, useTheme } from "../theme";
import { sourceInk } from "../sourceLook";
import { sortCommunities } from "../drawerData";
import { localMatches } from "../drawerSearch";
import { useSearchField } from "../useSearchField";
import { useHackerNews } from "../useHackerNews";
import { HN_COMMUNITIES, HN_NAME } from "../../sources/hn";
import { useSubscriptions } from "../useSubscriptions";
import { MIN_SEARCH_CHARS, useCommunitySearch } from "../useCommunitySearch";
import { describeUnsearched } from "../feedFailures";
import { focusOn } from "../a11y";
import { Button } from "./Button";
import { CommunityRow, DrawerRow } from "./CommunityRow";
import { Icon } from "./Icon";
import { SectionHeader } from "./SectionHeader";
import { SegmentedControl } from "./SegmentedControl";
import { IconButton } from "./IconButton";
import { JText } from "./JText";
import { showToast } from "./Toast";
import { hasHome } from "../../core/adapter";

/** The user's selection: a community, the default feed (null), or the subscribed home. */
export type CommunitySelection = Community | null | "subscribed";

/** Typing must pause this long before the list follows it. */
const PICKER_SETTLE_MS = 150;

const TABS: { id: FeedScope; label: string }[] = [
  { id: "all", label: "All" },
  { id: "reddit", label: "Reddit" },
  { id: "lemmy", label: "Lemmy" },
];

type Row =
  | { type: "header"; key: string; title: string; first?: boolean }
  | { type: "community"; key: string; c: Community }
  | { type: "note"; key: string; text: string; danger?: boolean };

/**
 * "Choose a community" modal — Compose (where to post) and Plane Mode (what to
 * pack). The drawer is the feed's community jumper; this is a plain picker.
 *
 *  - Searches Reddit AND every Lemmy instance (not just the focused one), via
 *    the shared {@link useCommunitySearch}; lists your subscriptions across
 *    every signed-in account from the shared subscriptions cache.
 *  - The All/Reddit/Lemmy tabs are LOCAL to the picker (initialised from
 *    `scope`); they never change the global feed scope. `onChangeScope` is
 *    accepted for back-compat and ignored.
 *  - Feed-only rows (Default feed / Subscribed / Groups) render only in
 *    `mode="feed"` (defaults to "feed" when `onSelectGroup` is passed, so the
 *    feed's legacy usage keeps working until it moves to the drawer).
 *  - Your matching communities stay listed above remote results while you
 *    type; the search spinner is inline, never a full-list swap.
 *  - Each row has a follow toggle; follows broadcast `subscriptionChanged` so
 *    the drawer updates immediately.
 */
export function CommunityPicker({
  scope,
  current,
  subscribedActive,
  groups = [],
  currentGroupId,
  onSelectGroup,
  onSelect,
  onClose,
  mode,
  initialQuery,
  title,
  isPicked,
  toRead = false,
}: {
  /** Kept for API compatibility; adapters come from AdapterContext. */
  adapters?: AdapterMap;
  /** Initial source tab (local to the picker). */
  scope: FeedScope;
  current?: Community | null;
  subscribedActive?: boolean;
  /** Cross-source feed groups (feed mode only). */
  groups?: FeedGroup[];
  currentGroupId?: string;
  /** @deprecated Ignored — the picker's tabs never change the global feed scope. */
  onChangeScope?: (scope: FeedScope) => void;
  onSelectGroup?: (group: FeedGroup) => void;
  onSelect: (sel: CommunitySelection) => void;
  onClose: () => void;
  /** "pick" = plain chooser (default); "feed" adds Default feed / Subscribed / Groups. */
  mode?: "pick" | "feed";
  /** Pre-fill the search (e.g. a query carried over from the drawer). */
  initialQuery?: string;
  title?: string;
  /**
   * Picking several (a custom feed's communities): rows show whether they're
   * in, a tap goes to `onSelect` either way, and the caller keeps this open
   * until Done.
   */
  isPicked?: (community: Community) => boolean;
  /**
   * Picking what to read (a pack, a custom feed) rather than where to post or
   * what to mute: Hacker News' lists are offered too, while it's on.
   */
  toRead?: boolean;
}) {
  const t = useTheme();
  const c = t.colors;
  const { adapterForEntity } = useAdapters();
  const feedMode = (mode ?? (onSelectGroup ? "feed" : "pick")) === "feed";
  const [tab, setTab] = useState<FeedScope>(scope);
  // Uncontrolled (useSearchField): a `value` echoed back during the first
  // key's heavy render overwrote the keys typed after it.
  const field = useSearchField({
    initial: initialQuery ?? "",
    debounceMs: PICKER_SETTLE_MS,
  });
  const query = field.query;
  // Follow-state overrides on top of the subscription list (optimistic toggles).
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );

  const titleRef = useRef<Text>(null);
  // VoiceOver: land on the title when the picker opens (A3).
  useEffect(() => focusOn(titleRef), []);

  const subs = useSubscriptions();
  const hackerNews = useHackerNews();
  const hn = toRead && tab === "all" ? hackerNews : null;
  const remote = useCommunitySearch(query, {
    scope: tab,
    limit: 25,
    debounceMs: 200, // the field has already waited a little
    hn,
  });
  const q = query.trim();
  const searching = q.length >= MIN_SEARCH_CHARS;

  const inTab = (x: Community) => tab === "all" || x.source === tab;
  const subIds = useMemo(
    () => new Set<string>(subs.subscriptions.map((s) => s.id)),
    [subs.subscriptions],
  );
  const isFollowing = (id: string) => overrides.get(id) ?? subIds.has(id);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    // Best name first while you type, like the drawer; A–Z before.
    const mine = q
      ? localMatches(subs.subscriptions.filter(inTab), [], q).flatMap(
          (m) => m.full ?? [],
        )
      : sortCommunities(subs.subscriptions.filter(inTab));
    if (mine.length) {
      out.push({
        type: "header",
        key: "h-mine",
        title: "Your communities",
        first: true,
      });
      for (const s of mine)
        out.push({ type: "community", key: `m-${s.id}`, c: s });
    }
    if (searching) {
      const seen = new Set(mine.map((s) => s.dedupKey));
      const others = remote.results.filter((r) => !seen.has(r.dedupKey));
      out.push({
        type: "header",
        key: "h-results",
        title: hn
          ? "Everywhere"
          : tab === "all"
            ? "Reddit and Lemmy"
            : "Results",
        first: mine.length === 0,
      });
      if (others.length)
        for (const r of others)
          out.push({ type: "community", key: `r-${r.id}`, c: r });
      else if (remote.error)
        out.push({
          type: "note",
          key: "err",
          text: remote.error,
          danger: true,
        });
      else if (!remote.loading)
        out.push({
          type: "note",
          key: "none",
          text: describeUnsearched(remote.failures) ?? "No communities found.",
        });
    } else if (!mine.length && !subs.loading) {
      out.push({
        type: "note",
        key: "empty",
        text:
          subs.signedInCount > 0
            ? "You haven't joined any communities yet. Search to find some."
            : "Search for a community, or sign in to see your subscriptions.",
      });
    }
    if (hn && !q) {
      out.push({ type: "header", key: "h-hn", title: HN_NAME });
      for (const s of HN_COMMUNITIES)
        out.push({ type: "community", key: s.id, c: s });
    }
    return out;
  }, [
    subs.subscriptions,
    subs.loading,
    subs.signedInCount,
    remote.results,
    remote.loading,
    remote.error,
    remote.failures,
    q,
    searching,
    tab,
    !!hn,
  ]);

  const toggleFollow = async (community: Community) => {
    const adapter = adapterForEntity(community);
    if (!hasHome(adapter)) return;
    const next = !isFollowing(community.id);
    const set = (v: boolean) =>
      setOverrides((prev) => new Map(prev).set(community.id, v));
    set(next);
    try {
      await adapter.setSubscription(community.id, next);
      emitSubscriptionChanged({
        communityId: community.id,
        subscribed: next,
        community,
      });
    } catch {
      set(!next);
      showToast({
        message: `Couldn't ${next ? "follow" : "unfollow"} ${community.handle}`,
        tone: "danger",
      });
    }
  };

  const renderRow = ({ item }: { item: Row }) => {
    if (item.type === "header")
      return (
        <SectionHeader
          title={item.title}
          first={item.first}
          style={item.first ? undefined : { marginTop: t.spacing.lg }}
        />
      );
    if (item.type === "note")
      return (
        <JText
          variant="meta"
          tone={item.danger ? "danger" : "tertiary"}
          style={[styles.note, { padding: t.spacing.xl }]}
        >
          {item.text}
        </JText>
      );
    const com = item.c;
    if (isPicked) {
      const picked = isPicked(com);
      return (
        <CommunityRow
          community={com}
          primary="handle"
          showMembers
          avatarSize={36}
          hint={picked ? "Removes it" : "Adds it"}
          accessibilityLabel={`${com.handle}, ${picked ? "added" : "not added"}`}
          onPress={() => onSelect(com)}
          trailing={
            <Icon
              name={picked ? "checkmark-circle" : "add-circle-outline"}
              size={t.iconSize.md}
              color={picked ? c.accentText : c.textTertiary}
            />
          }
        />
      );
    }
    const following = isFollowing(com.id);
    const canFollow = hasHome(adapterForEntity(com));
    // A glyph on bg: the contrast-safe text tokens (A13).
    const sourceTint = sourceInk(c, com.source);
    return (
      <CommunityRow
        community={com}
        primary="handle"
        showMembers
        avatarSize={36}
        selected={current?.id === com.id}
        onPress={() => onSelect(com)}
        trailing={
          canFollow ? (
            <Pressable
              onPress={() => void toggleFollow(com)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={
                following ? `Unfollow ${com.handle}` : `Follow ${com.handle}`
              }
              style={[
                styles.followBtn,
                {
                  borderColor: following ? c.border : sourceTint,
                  borderRadius: t.radius.pill,
                },
              ]}
            >
              <Ionicons
                name={following ? "checkmark" : "add"}
                size={t.iconSize.sm}
                color={following ? c.textSecondary : sourceTint}
              />
            </Pressable>
          ) : undefined
        }
      />
    );
  };

  const feedRows =
    feedMode && !searching ? (
      <View style={{ paddingBottom: t.spacing.xs }}>
        <DrawerRow
          title="Default feed"
          icon="home-outline"
          selected={!current && !subscribedActive}
          accessibilityLabel="Clear community filter, show the default feed"
          onPress={() => onSelect(null)}
        />
        {subs.signedInCount > 0 ? (
          <DrawerRow
            title="Subscribed"
            icon="checkmark-done"
            selected={!!subscribedActive}
            accessibilityLabel="Show your subscribed feed"
            onPress={() => onSelect("subscribed")}
          />
        ) : null}
        {onSelectGroup && groups.length > 0 ? (
          <>
            <SectionHeader title="Groups" style={{ marginTop: t.spacing.md }} />
            {groups.map((g) => (
              <DrawerRow
                key={g.id}
                title={g.name}
                subtitle={`${g.members.length} communities`}
                icon="albums-outline"
                iconTint={c.accentText}
                selected={g.id === currentGroupId}
                accessibilityLabel={`Show the ${g.name} group feed`}
                onPress={() => onSelectGroup(g)}
              />
            ))}
          </>
        ) : null}
      </View>
    ) : null;

  return (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, zIndex: 100 }]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
    >
      <SafeAreaView style={styles.fill}>
        <View
          style={[
            styles.bar,
            {
              borderBottomColor: c.border,
              paddingLeft: t.spacing.lg,
              paddingRight: t.spacing.xs,
              minHeight: t.headerHeight,
            },
          ]}
        >
          <JText ref={titleRef} variant="title" accessibilityRole="header">
            {title ?? (feedMode ? "Communities" : "Choose a community")}
          </JText>
          {isPicked ? (
            <Button title="Done" size="sm" variant="ghost" onPress={onClose} />
          ) : (
            <IconButton
              icon="close"
              label="Close community picker"
              onPress={onClose}
            />
          )}
        </View>

        <KeyboardAvoidingView
          // I10: a readable column on iPad, full width on a phone.
          style={[styles.fill, styles.column]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View
            style={{
              paddingHorizontal: t.spacing.lg,
              paddingTop: t.spacing.md,
              gap: t.spacing.sm,
              paddingBottom: t.spacing.sm,
            }}
          >
            <SegmentedControl
              label="Search in"
              value={tab}
              onChange={setTab}
              options={TABS}
              testID="picker-tabs"
            />
            <View
              style={[
                styles.searchBox,
                {
                  backgroundColor: c.bgElevated,
                  borderColor: c.border,
                  borderRadius: t.radius.md,
                  paddingHorizontal: t.spacing.md,
                  minHeight: t.hit,
                },
              ]}
            >
              <Icon name="search" size={t.iconSize.sm} color={c.textTertiary} />
              <TextInput
                {...field.inputProps}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                placeholder={
                  tab === "all"
                    ? "Search Reddit + Lemmy communities"
                    : tab === "reddit"
                      ? "Search subreddits"
                      : "Search Lemmy communities"
                }
                placeholderTextColor={c.textTertiary}
                style={[
                  singleLineInputType(t.type.body),
                  { minHeight: 21 },
                  styles.searchInput,
                  { color: c.text, marginLeft: t.spacing.sm },
                ]}
                accessibilityLabel="Search communities"
              />
              {remote.loading ? (
                <ActivityIndicator
                  color={c.accentText}
                  accessibilityLabel="Searching"
                  style={{ marginHorizontal: t.spacing.xs }}
                />
              ) : null}
              {field.hasText ? (
                <IconButton
                  icon="close-circle"
                  label="Clear search"
                  size="sm"
                  tone="tertiary"
                  onPress={field.clear}
                  style={styles.clear}
                />
              ) : null}
            </View>
          </View>

          <FlatList
            data={rows}
            keyExtractor={(r) => r.key}
            renderItem={renderRow}
            extraData={isPicked ?? overrides}
            ListHeaderComponent={feedRows}
            ListFooterComponent={
              subs.loading && !searching ? (
                <ActivityIndicator
                  color={c.accentText}
                  style={{ marginTop: t.spacing.xl }}
                />
              ) : null
            }
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 560, alignSelf: "center" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: { flex: 1, paddingVertical: 0 },
  clear: { marginRight: -8 },
  note: { textAlign: "center" },
  followBtn: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
});

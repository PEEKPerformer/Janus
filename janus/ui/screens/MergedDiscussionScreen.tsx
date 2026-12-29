import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Pressable,
  RefreshControl,
  Share,
  StyleSheet,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import type { Comment, Post } from "../../core/model";
import { sourceName, type JanusId, type SourceKind } from "../../core/ids";
import type { Page } from "../../core/pagination";
import {
  COMMENTS_CACHE,
  COMMENTS_TTL_MS,
  commentsCacheKey,
} from "../../app/contentCaches";
import { defaultCommentSortFor } from "../../app/commentSortResolve";
import { isOffline } from "../../app/offline";
import { blursNsfw } from "../../app/settingsStore";
import { radius, spacing, useTheme } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useSettings } from "../SettingsContext";
import { compactNumber, spokenQuantity } from "../format";
import { SourcePill } from "../components/SourcePill";
import { CommentItem } from "../components/CommentItem";
import { ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import { Chip } from "../components/Chip";
import { Button } from "../components/Button";
import { JText } from "../components/JText";
import {
  buildCommentTree,
  flattenVisible,
  type VisibleComment,
} from "../../core/comment-tree";
import { useReadableInsets } from "../layout";
import { playHaptic } from "../haptics";
import { commentShareUrl } from "../links";
import { ActionSheet } from "../components/ActionSheet";
import { toastRefreshFailed } from "./post/feedback";
import { FoldRow, useFoldMotion } from "./post/foldMotion";

type Props = NativeStackScreenProps<RootStackParamList, "MergedDiscussion">;

// Cap how many comments each side renders inline — this is a "read the room"
// overview, not a full thread. The section header links to the real post.
const PER_SECTION = 50;

type Filter = "all" | SourceKind;

type SectionState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ok"; comments: Comment[] };

/** One row of the virtualized list (T21). */
type Row =
  | { type: "title"; key: string }
  | { type: "section"; key: string; post: Post }
  | { type: "loading"; key: string }
  | { type: "error"; key: string; post: Post }
  | { type: "empty"; key: string }
  | { type: "comment"; key: string; post: Post; vc: VisibleComment }
  | { type: "more"; key: string; post: Post; remaining: number };

/** "3 communities across Reddit and Lemmy" / "2 communities on Lemmy". */
export function discussionsSubtitle(posts: Post[]): string {
  const n = posts.length;
  const noun = `${n} ${n === 1 ? "community" : "communities"}`;
  const sources = new Set(posts.map((p) => p.source));
  const names = (["reddit", "lemmy", "hn"] as const)
    .filter((s) => sources.has(s))
    .map(sourceName);
  if (names.length === 1) return `${noun} on ${names[0]}`;
  const last = names.pop();
  return `${noun} across ${names.join(", ")} and ${last}`;
}

/**
 * Rows for one section's comments: the first PER_SECTION visible rows, then a
 * "N more" row counting the COMMENTS not shown (hidden replies of collapsed
 * rows count as shown — they're one tap away here).
 */
export function sectionRows(
  post: Post,
  comments: Comment[],
  collapsed: Set<JanusId>,
): Row[] {
  const all = flattenVisible(buildCommentTree(comments), collapsed, new Set());
  const shown = all.filter((v) => !v.loadMore).slice(0, PER_SECTION);
  const covered = shown.reduce(
    (n, v) => n + 1 + (v.collapsed ? v.descendantCount : 0),
    0,
  );
  const rows: Row[] = shown.map((vc) => ({
    type: "comment",
    key: `c:${vc.comment.id}`,
    post,
    vc,
  }));
  const remaining = Math.max(0, comments.length - covered);
  if (remaining > 0)
    rows.push({ type: "more", key: `more:${post.id}`, post, remaining });
  return rows;
}

const rowKeyOf = (r: Row) => r.key;

/**
 * The whole web's take on one thing. When the same link/image is posted across
 * Reddit and Lemmy, this shows every community's discussion in one scroll, each
 * comment tagged by where it lives — without faking a single merged tree (those
 * are genuinely separate conversations with separate id-spaces). Read + collapse
 * here; tap a section header to jump into that post to vote or reply on its home
 * network, or hold a comment to open its thread right there. Virtualized (one
 * FlashList over sections + comments), and each section loads — and fails, with
 * its own Retry — independently. Sections share the thread screen's cached
 * pages, so a discussion you just read costs no request here, nor one you open
 * from here.
 */
export function MergedDiscussionScreen({ route, navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { settings } = useSettings();
  const { adapterForEntity } = useAdapters();
  const posts = route.params.posts;
  const lead = posts[0];
  const [filter, setFilter] = useState<Filter>("all");
  const [collapsed, setCollapsed] = useState<Set<JanusId>>(new Set());

  /** A discussion's page as its thread would ask for it, and the cached copy. */
  const pageOf = useCallback(
    (p: Post) => {
      const adapter = adapterForEntity(p);
      const sort = defaultCommentSortFor(
        adapter.capabilities.sorts.comment,
        settings.defaultCommentSort,
      );
      const key = commentsCacheKey(p.source, p.id, sort);
      const hit = COMMENTS_CACHE.read<Page<Comment>>(
        key,
        Date.now(),
        COMMENTS_TTL_MS,
      );
      return { adapter, sort, key, hit };
    },
    [adapterForEntity, settings.defaultCommentSort],
  );
  const [sections, setSections] = useState<Record<string, SectionState>>(() =>
    Object.fromEntries(
      posts.map((p): [string, SectionState] => {
        const { hit } = pageOf(p);
        return [
          p.id,
          hit
            ? { status: "ok", comments: hit.value.items }
            : { status: "loading" },
        ];
      }),
    ),
  );
  /** Resolves with what went wrong, if comments are up but couldn't be
   * refreshed. `again` asks the network whatever the cache holds. */
  const load = useCallback(
    async (p: Post, again = false): Promise<unknown> => {
      const show = (state: SectionState) =>
        setSections((s) => ({ ...s, [p.id]: state }));
      const { adapter, sort, key, hit } = pageOf(p);
      if (hit && !again && (hit.fresh || isOffline())) return;
      if (!hit) show({ status: "loading" });
      try {
        const page = await adapter.getComments(p.id, {
          sort: sort || undefined,
        });
        COMMENTS_CACHE.write(key, page, Date.now());
        show({ status: "ok", comments: page.items });
      } catch (e) {
        if (hit) return e;
        show({ status: "error" });
      }
    },
    [pageOf],
  );
  const postKey = posts.map((p) => p.id).join(",");
  useEffect(() => {
    for (const p of posts) void load(p);
    // One load per post set; retries go through `load` directly.
  }, [postKey]);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    setRefreshing(true);
    const failed = await Promise.all(posts.map((p) => load(p, true)));
    setRefreshing(false);
    const error = failed.find(Boolean);
    if (error) toastRefreshFailed(error, () => void refresh());
  }, [postKey, load]);

  const sourcesPresent = useMemo(
    () => Array.from(new Set(posts.map((p) => p.source))),
    [postKey],
  );
  const showFilter = sourcesPresent.length > 1;
  const SEGMENTS: { id: Filter; label: string }[] = [
    { id: "all", label: sourcesPresent.length > 2 ? "All" : "Both" },
    ...sourcesPresent.map((s) => ({
      id: s,
      label: s === "hn" ? "HN" : sourceName(s),
    })),
  ];

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [{ type: "title", key: "title" }];
    for (const p of posts) {
      if (filter !== "all" && p.source !== filter) continue;
      out.push({ type: "section", key: `s:${p.id}`, post: p });
      const st = sections[p.id];
      if (!st || st.status === "loading")
        out.push({ type: "loading", key: `l:${p.id}` });
      else if (st.status === "error")
        out.push({ type: "error", key: `e:${p.id}`, post: p });
      else if (st.comments.length === 0)
        out.push({ type: "empty", key: `n:${p.id}` });
      else out.push(...sectionRows(p, st.comments, collapsed));
    }
    return out;
  }, [posts, filter, sections, collapsed]);

  const listRef = useRef<FlashListRef<Row>>(null);
  const fold = useFoldMotion(listRef, rows, rowKeyOf);
  const { prepare: prepareFold } = fold;
  const toggle = useCallback(
    (id: JanusId) => {
      prepareFold();
      playHaptic("light");
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [prepareFold],
  );

  const openPost = useCallback(
    (p: Post) => navigation.navigate("Post", { post: p }),
    [navigation],
  );
  const openAuthor = useCallback(
    (c: Comment) =>
      navigation.navigate("Profile", {
        userId: c.author.id,
        source: c.source,
        handle: c.author.handle,
      }),
    [navigation],
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuComment, setMenuComment] = useState<Comment | null>(null);
  const openMenu = useCallback((c: Comment) => {
    playHaptic("medium");
    setMenuComment(c);
    setMenuOpen(true);
  }, []);
  const menuPost = menuComment
    ? posts.find((p) => p.id === menuComment.postId)
    : undefined;

  const renderRow = ({ item }: { item: Row }) => {
    switch (item.type) {
      case "title":
        return (
          <JText
            variant="headline"
            numberOfLines={3}
            accessibilityRole="header"
            style={styles.title}
          >
            {lead.title}
          </JText>
        );
      case "section":
        return (
          <Pressable
            onPress={() => openPost(item.post)}
            // Each community's section is a heading for the rotor (A22) that
            // still opens the full thread on double-tap.
            accessibilityRole="header"
            accessibilityHint="Double-tap to open this discussion"
            accessibilityLabel={`${item.post.community.handle} discussion, ${spokenQuantity(item.post.commentCount, "comment")}`}
            style={({ pressed }) => [
              styles.sectionHead,
              {
                backgroundColor: pressed
                  ? t.colors.cardPressed
                  : t.colors.bgElevated,
                borderColor: t.colors.border,
              },
            ]}
          >
            <SourcePill
              source={item.post.source}
              instance={item.post.instance}
              size="xs"
            />
            <JText
              variant="label"
              numberOfLines={1}
              style={{ flex: 1, marginLeft: spacing.sm }}
            >
              {item.post.community.handle}
            </JText>
            <JText variant="small" tone="tertiary">
              {compactNumber(item.post.commentCount)}{" "}
              {item.post.commentCount === 1 ? "comment" : "comments"}
            </JText>
            <Ionicons
              name="open-outline"
              size={t.iconSize.sm}
              color={t.colors.accentText}
              style={{ marginLeft: spacing.sm }}
            />
          </Pressable>
        );
      case "loading":
        return <ListSkeleton variant="row" count={2} />;
      case "error":
        return (
          <View style={styles.inline}>
            <JText variant="small" tone="danger" style={{ flex: 1 }}>
              Couldn't load this discussion.
            </JText>
            <Button
              title="Retry"
              variant="ghost"
              size="sm"
              accessibilityLabel={`Retry ${item.post.community.handle}`}
              onPress={() => load(item.post)}
            />
          </View>
        );
      case "empty":
        return (
          <JText variant="small" tone="tertiary" style={styles.inlineText}>
            No comments here yet.
          </JText>
        );
      case "comment":
        return (
          <CommentItem
            item={item.vc}
            onToggle={toggle}
            onAuthorPress={openAuthor}
            onOpenMenu={openMenu}
            colorizeAuthor={settings.colorizeUsernames}
            colorfulRails={settings.colorfulThreadLines}
            obscurePictures={
              item.post.isNSFW && blursNsfw(settings) ? "NSFW" : undefined
            }
          />
        );
      case "more":
        return (
          <Pressable
            onPress={() => openPost(item.post)}
            accessibilityRole="button"
            accessibilityLabel={`Open full discussion, ${spokenQuantity(item.remaining, "more comment", "more comments")}`}
            style={styles.more}
          >
            <JText variant="label" tone="accent">
              Open full discussion ({compactNumber(item.remaining)} more) →
            </JText>
          </Pressable>
        );
    }
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="Discussions"
        subtitle={discussionsSubtitle(posts)}
        back={() => navigation.goBack()}
      />

      {showFilter ? (
        <View
          accessibilityRole="radiogroup"
          style={[styles.segments, { borderBottomColor: t.colors.border }]}
        >
          {SEGMENTS.map((s) => (
            <Chip
              key={s.id}
              label={s.label}
              role="radio"
              selected={filter === s.id}
              onPress={() => setFilter(s.id)}
            />
          ))}
        </View>
      ) : null}

      <FlashList
        ref={listRef}
        data={rows}
        keyExtractor={rowKeyOf}
        onCommitLayoutEffect={fold.onCommit}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={t.colors.accentText}
          />
        }
        getItemType={(r) => r.type}
        extraData={`${settings.colorizeUsernames}-${settings.colorfulThreadLines}`}
        renderItem={(row) => (
          <FoldRow rowKey={rowKeyOf(row.item)} motion={fold.motion}>
            {renderRow(row)}
          </FoldRow>
        )}
        contentContainerStyle={{ ...readable, paddingBottom: 40 }}
      />
      <ActionSheet
        visible={menuOpen}
        title={menuComment ? `Comment by ${menuComment.author.handle}` : ""}
        items={
          menuComment && menuPost
            ? [
                {
                  label: "Open in the full discussion",
                  subtitle: `${menuPost.community.handle}.${
                    menuPost.source === "hn" ? "" : " Vote and reply there."
                  }`,
                  icon: "open-outline",
                  onPress: () =>
                    navigation.navigate("Post", {
                      post: menuPost,
                      focusCommentId: menuComment.id,
                    }),
                },
                {
                  label: `View ${menuComment.author.handle}`,
                  icon: "person-outline",
                  onPress: () => openAuthor(menuComment),
                },
                {
                  label: "Share comment",
                  icon: "share-outline",
                  onPress: () => {
                    const url = commentShareUrl(menuComment);
                    void Share.share({ url, message: url }).catch(() => {});
                  },
                },
              ]
            : []
        }
        onClose={() => setMenuOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  title: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  segments: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: spacing.md,
    marginTop: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
  },
  inline: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  inlineText: { padding: spacing.lg },
  more: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    minHeight: 44,
    justifyContent: "center",
  },
});

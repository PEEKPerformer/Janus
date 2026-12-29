import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useHackerNews } from "../useHackerNews";
import { usePostHits, watchPlace } from "../usePostHits";
import { usePostListMenu } from "../usePostListMenu";
import { radius, spacing, useTheme } from "../theme";
import { PostCard } from "../components/PostCard";
import { Markdown } from "../components/Markdown";
import {
  relativeTime,
  compactNumber,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import { spokenExcerpt } from "../spokenExcerpt";
import { LoadingView, ErrorView, EmptyView } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import {
  adaptersForWatch,
  everywhereLabel,
  runWatch,
  runCommentWatch,
  unseenIds,
  type WatchAdapters,
  type WatchBaseline,
} from "../runWatch";
import {
  AggregateFeedError,
  describePartialFailures,
  type SourceFailure,
} from "../feedFailures";
import { Banner } from "../components/Banner";
import { HiddenPostsRow } from "../components/HiddenPostsRow";
import { showToast } from "../components/Toast";
import {
  getSearch,
  markChecked,
  type SavedSearch,
} from "../../app/savedSearches";
import type { Post, Comment } from "../../core/model";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "WatchResults">;
const NO_POSTS: Post[] = [];

/**
 * One watch's current hits with NEW badges on what you haven't seen. Posts
 * watches list matching posts; comment watches list matching comments from the
 * newest edition of the followed thread series (the r/churning datapoint
 * feed). Viewing marks the watch checked so the count resets next time.
 */
export function WatchResultsScreen({ route, navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapters, adapterForEntity } = useAdapters();
  const hn = useHackerNews();
  const list = usePostListMenu(navigation);
  const ctx: WatchAdapters = {
    reddit: adapters.reddit,
    lemmy: adapters.lemmy,
    hn,
    adapterForEntity,
  };

  const watch = getSearch(route.params.id);
  const isComments = watch?.kind === "comments";
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [editionPost, setEditionPost] = useState<Post | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [failures, setFailures] = useState<SourceFailure[]>([]);
  // Freeze what counted as seen before this view marked anything.
  const arrival = useMemo<WatchBaseline>(
    () => ({
      seenIds: watch?.seenIds ?? [],
      createdAt: watch?.createdAt ?? 0,
      lastCheckedAt: watch?.lastCheckedAt ?? 0,
    }),
    [watch?.id],
  );

  const load = (w: SavedSearch) => {
    setError(null);
    setPosts(null);
    setComments(null);
    setFailures([]);
    const fail = (e: unknown) =>
      setError(e instanceof Error ? e : new Error("Couldn't load results"));
    if (w.kind === "comments") {
      runCommentWatch(w, ctx)
        .then(({ post, matches }) => {
          setEditionPost(post);
          setComments(matches);
          markChecked(
            w.id,
            matches.map((c) => c.id),
          );
        })
        .catch(fail);
    } else {
      runWatch(w, ctx)
        .then(({ posts: results, failures: missing }) => {
          setPosts(results);
          setFailures(missing);
          markChecked(
            w.id,
            results.map((p) => p.id),
          );
        })
        .catch(fail);
    }
  };

  useEffect(() => {
    if (watch) load(watch);
  }, [route.params.id]);

  const hits = usePostHits(posts ?? NO_POSTS, watchPlace(watch));
  const rows = isComments ? comments : posts && hits.posts;
  const fresh = useMemo(
    () => new Set(unseenIds(arrival, rows ?? [])),
    [arrival, rows],
  );
  const newCount = fresh.size;

  const openThread = (focusCommentId?: string) => {
    if (editionPost)
      navigation.navigate("Post", { post: editionPost, focusCommentId });
    else showToast({ message: "Couldn't open that thread", tone: "danger" });
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title={watch?.query ?? "Watch"}
        subtitle={
          newCount > 0
            ? `${newCount} new since last check`
            : isComments
              ? (watch?.seriesLabel ?? "comments")
              : // Nothing to say until the check has answered.
                rows && failures.length === 0
                ? "no new results"
                : undefined
        }
        back={() => navigation.goBack()}
        actions={
          isComments && editionPost
            ? [
                {
                  icon: "open-outline",
                  label: "Open the thread",
                  onPress: () => openThread(),
                  tone: "accent",
                },
              ]
            : undefined
        }
      />

      {!watch ? (
        <EmptyView title="Watch not found" detail="It may have been removed." />
      ) : error ? (
        <ErrorView
          error={error}
          title={
            error instanceof AggregateFeedError
              ? "Couldn't run this search"
              : undefined
          }
          onRetry={() => load(watch)}
          sourceLabel={watch.communityHandle ?? everywhereLabel(hn)}
        />
      ) : rows === null ? (
        <LoadingView
          label={
            isComments ? "Scanning the thread…" : "Checking for new posts…"
          }
        />
      ) : isComments ? (
        <FlashList
          data={comments ?? []}
          keyExtractor={(c) => c.id}
          renderItem={({ item }) => {
            const isNew = fresh.has(item.id);
            return (
              <Pressable
                onPress={() => openThread(item.id)}
                accessibilityRole="button"
                // A36: the comment itself, not "Tap to…".
                accessibilityLabel={[
                  isNew ? "New" : undefined,
                  `Comment by ${item.author.handle}`,
                  item.scoreHidden
                    ? undefined
                    : spokenQuantity(item.score, "point"),
                  spokenRelativeTime(item.createdAt),
                ]
                  .filter(Boolean)
                  .join(", ")
                  .concat(
                    item.body.text
                      ? `. ${spokenExcerpt(item.body.text, 280)}`
                      : "",
                  )}
                accessibilityHint="Opens the thread at this comment"
                style={({ pressed }) => [
                  styles.commentRow,
                  {
                    backgroundColor: pressed
                      ? t.colors.cardPressed
                      : t.colors.bg,
                    borderBottomColor: t.colors.border,
                    borderLeftColor: isNew ? t.colors.accent : "transparent",
                    paddingHorizontal: t.spacing.lg,
                  },
                ]}
              >
                <View style={styles.commentMeta}>
                  {isNew ? (
                    <View
                      style={[
                        styles.newDot,
                        { backgroundColor: t.colors.accent },
                      ]}
                    />
                  ) : null}
                  <Text
                    style={[t.type.label, { color: t.colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {item.author.handle}
                  </Text>
                  <Text
                    style={[
                      t.type.small,
                      { color: t.colors.textTertiary, marginLeft: 6 },
                    ]}
                  >
                    {/* Hacker News shows nobody else a comment's points. */}
                    {item.source === "hn"
                      ? null
                      : item.scoreHidden
                        ? "• "
                        : `${compactNumber(item.score)} `}
                    · {relativeTime(item.createdAt)}
                  </Text>
                </View>
                <View style={{ marginTop: 3 }} pointerEvents="none">
                  <Markdown
                    source={item.body.text ?? ""}
                    numberOfLines={6}
                    color={t.colors.text}
                  />
                </View>
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <EmptyView
              title="No matches yet"
              detail={`Nothing in the latest thread mentions "${watch.query}". Check back later.`}
              icon="chatbubbles-outline"
            />
          }
          contentContainerStyle={{ ...readable, paddingBottom: t.spacing.xxl }}
        />
      ) : (
        <FlashList
          data={hits.posts}
          keyExtractor={(p) => p.id}
          ListHeaderComponent={
            <>
              {failures.length > 0 ? (
                <Banner
                  compact
                  tone="warning"
                  icon="cloud-offline-outline"
                  message={describePartialFailures(
                    failures,
                    adaptersForWatch(watch, ctx)
                      .map((a) => a.source)
                      .filter((k) => !failures.some((f) => f.source === k)),
                  )}
                  secondaryAction={{
                    label: "Retry",
                    onPress: () => load(watch),
                  }}
                  testID="watch-partial-failure"
                />
              ) : null}
              <HiddenPostsRow
                hits={hits}
                onEdit={(page) => navigation.navigate("SettingsPage", { page })}
              />
            </>
          }
          renderItem={({ item }) => (
            <View>
              {fresh.has(item.id) ? (
                <View
                  style={[
                    styles.newTag,
                    { backgroundColor: t.colors.accentActive },
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={t.maxFontScale.micro}
                    style={[t.type.micro, { color: t.colors.onAccent }]}
                  >
                    NEW
                  </Text>
                </View>
              ) : null}
              <PostCard
                post={item}
                {...list.cardProps(item)}
                compact
                showSource={!watch.communityId && watch.source === "all"}
              />
            </View>
          )}
          ListEmptyComponent={
            <EmptyView
              title="No matches right now"
              detail="Nothing matches this search yet. Check back later."
              icon="search-outline"
            />
          }
          contentContainerStyle={{ ...readable, paddingBottom: t.spacing.xxl }}
        />
      )}
      {list.sheets}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  newTag: {
    position: "absolute",
    top: 8,
    right: 16,
    zIndex: 2,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
    borderRadius: radius.sm,
  },
  commentRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
  },
  commentMeta: { flexDirection: "row", alignItems: "center" },
  newDot: { width: 7, height: 7, borderRadius: radius.pill, marginRight: 6 },
});

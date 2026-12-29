import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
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
import { useAsync, useCachedAsync, useFeed, useOffline } from "../hooks";
import {
  PROFILE_CACHE,
  PROFILE_FRESH_MS,
  profileTabKey,
  profileUserKey,
} from "../../app/userCaches";
import { hasPackedSaved, packedSavedPage } from "../../app/offlinePack";
import { useSettings } from "../SettingsContext";
import { ensureArchiveConsent } from "../archiveConsent";
import { radius, spacing, useTheme } from "../theme";
import { sourceInk as inkOf, sourceTint } from "../sourceLook";
import { PostCard } from "../components/PostCard";
import { CommunityHeaderIcon } from "../components/CommunityHeaderIcon";
import { Markdown } from "../components/Markdown";
import { CommentComposer } from "../components/CommentComposer";
import { popularEmojiFor } from "../emojiPopular";
import { ErrorView, EmptyView, SkeletonFeed } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import {
  compactNumber,
  relativeTime,
  spokenCount,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import { a11yActionProps, useAnnounce } from "../a11y";
import { spokenExcerpt } from "../spokenExcerpt";
import { isHttpUrl } from "../links";
import type { Post, Comment, User } from "../../core/model";
import { JanusError } from "../../core/errors";
import { parseId } from "../../core/ids";
import { draftKeys } from "../../app/drafts";
import { SWR_REVALIDATE_FLOOR_MS } from "../../app/swrCache";
import { writeErrorInfo } from "../writeErrors";
import type { UserContentKind } from "../../core/adapter";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import {
  initSavedCategories,
  getCategory,
  setCategory,
  listCategories,
} from "../../app/savedCategories";
import { useReadableInsets } from "../layout";
import { useAiLensVerdicts } from "../useAiLensVerdicts";
import { AiLensChip } from "../components/AiLensChip";
import { chipLabelFor } from "../../app/aiLensPolicy";
import { subjectFromComment, subjectFromPost } from "../../app/aiLensAutoMute";
import { useScrollOdometer } from "../useScrollOdometer";

type Props = NativeStackScreenProps<RootStackParamList, "Profile">;

const BASE_TABS: { id: UserContentKind; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "posts", label: "Posts" },
  { id: "comments", label: "Comments" },
];
const SAVED_TAB = { id: "saved" as UserContentKind, label: "Saved" };

function isPost(item: Post | Comment): item is Post {
  return "title" in item;
}

/** Header on a reconstructed-history list: this is the public archive, not live. */
function ArchiveBanner({
  handle,
  whatTab,
}: {
  handle: string;
  whatTab: string;
}) {
  const t = useTheme();
  return (
    <View
      accessibilityRole="summary"
      style={{
        flexDirection: "row",
        gap: 8,
        marginHorizontal: spacing.md,
        marginBottom: spacing.sm,
        padding: 10,
        borderRadius: t.radius.md,
        backgroundColor: t.colors.bgElevated,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: t.colors.border,
      }}
    >
      <Ionicons
        name="archive-outline"
        size={t.iconSize.sm}
        color={t.colors.textSecondary}
        style={{ marginTop: 1 }}
      />
      <Text style={[t.type.small, { color: t.colors.textSecondary, flex: 1 }]}>
        {handle} hid their {whatTab}. Showing the public archive (Arctic Shift,
        PullPush). It may be incomplete or out of date, and reflects what was
        public when archived.
      </Text>
    </View>
  );
}

export function ProfileScreen({ route, navigation }: Props) {
  // "Your Janus" distance scrolled.
  const odometer = useScrollOdometer("profile");
  const readable = useReadableInsets();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { userId, source, handle } = route.params;
  const { adapterForEntity, requestLogin } = useAdapters();
  const pushCommunity = usePushCommunity(navigation, adapterForEntity);
  // W2: the account that owns this user id (its instance), not whichever
  // Lemmy account happens to be focused — Lemmy user ids are per-instance.
  const instance = parseId(userId).instance;
  const adapter = adapterForEntity({ source, instance });

  const [tab, setTab] = useState<UserContentKind>("overview");

  // Saved categories — a local, cross-network overlay on the saved tab
  // (RES-style folders over Reddit's and Lemmy's flat saved lists).
  const [catVersion, setCatVersion] = useState(0);
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [catTarget, setCatTarget] = useState<string | null>(null);
  useEffect(() => {
    void initSavedCategories().then(() => setCatVersion((v) => v + 1));
  }, []);
  useEffect(() => setActiveCat(null), [tab]);
  const categories = useMemo(() => {
    void catVersion;
    return listCategories();
  }, [catVersion]);
  const assignCategory = (id: string, category: string | null) => {
    setCategory(id, category);
    setCatVersion((v) => v + 1);
    setCatTarget(null);
  };
  const categorySheetItems = (id: string): ActionItem[] => {
    const current = getCategory(id);
    const items: ActionItem[] = categories.map((c) => ({
      label: c === current ? `${c} ✓` : c,
      icon: "folder-outline" as const,
      onPress: () => assignCategory(id, c),
    }));
    items.push({
      label: "New category…",
      icon: "add-circle-outline",
      onPress: () => {
        setCatTarget(null);
        Alert.prompt?.("New category", "e.g. Churning datapoints", (name) => {
          const trimmed = (name ?? "").trim();
          if (trimmed) assignCategory(id, trimmed);
        });
      },
    });
    if (current) {
      items.push({
        label: "Remove from category",
        icon: "close-circle-outline",
        destructive: true,
        onPress: () => assignCategory(id, null),
      });
    }
    return items;
  };

  // Header + page 1 of each tab paint from disk (per viewing account: vote
  // state, and Saved is only ever your own), then revalidate.
  const viewerIds = adapter.account.isGuest ? [] : [adapter.account.id];
  const ownProfile = !adapter.account.isGuest && adapter.account.id === userId;
  const user = useCachedAsync<User>(
    PROFILE_CACHE,
    profileUserKey(viewerIds, userId),
    PROFILE_FRESH_MS,
    () => adapter.getUser(userId),
    [userId],
    { revalidateAfterMs: SWR_REVALIDATE_FLOOR_MS },
  );
  const customEmojis = useAsync(
    () =>
      adapter.getCustomEmojis ? adapter.getCustomEmojis() : Promise.resolve([]),
    [source],
  );
  // Offline, your Saved tab reads the Plane-mode pack when it packed your
  // Saved list (fuller than a cached page 1, and every thread opens). No
  // cache key: the pack's subset never overwrites the online page.
  const offline = useOffline();
  const savedFromPack =
    offline &&
    ownProfile &&
    tab === "saved" &&
    hasPackedSaved(adapter.account.id);
  const content = useFeed<Post | Comment>(
    (page) =>
      savedFromPack
        ? Promise.resolve(packedSavedPage(adapter.account.id, page))
        : adapter.getUserContent(userId, tab, page),
    [userId, tab, savedFromPack],
    undefined,
    {
      cache: PROFILE_CACHE,
      key:
        savedFromPack || (tab === "saved" && !ownProfile)
          ? null
          : profileTabKey(viewerIds, userId, tab),
      freshMs: PROFILE_FRESH_MS,
      paintStale: true,
      keyOf: (item) => item.id,
    },
  );

  // When a profile hides its history the listing 403s. Recovery from a public
  // archive is on-tap (Reddit-only): we never reach the archive until the user
  // taps "Show archived history", which discloses the third-party lookup once.
  const { settings, set } = useSettings();
  const forbidden =
    content.error instanceof JanusError && content.error.code === "FORBIDDEN";
  const canArchive = typeof adapter.recoverUserContent === "function";
  const [archiveRequested, setArchiveRequested] = useState(false);
  useEffect(() => setArchiveRequested(false), [tab, userId]);
  const archiveActive = forbidden && canArchive && archiveRequested;
  const archive = useFeed<Post | Comment>(
    (page) =>
      archiveActive && adapter.recoverUserContent
        ? adapter.recoverUserContent(userId, tab, page)
        : Promise.resolve({ items: [] }),
    [userId, tab, archiveActive],
  );
  // AI Lens on every tab (posts + comments), live and archived alike: chips
  // from the verdict cache; "Everywhere" also judges what's unjudged.
  const ai = useAiLensVerdicts(
    [...content.items, ...archive.items].map((i) => ({
      id: i.id,
      text: i.body?.text,
      strike: isPost(i) ? subjectFromPost(i) : subjectFromComment(i),
    })),
  );
  const aiChipOf = (id: string): { index: number; label: string } | null => {
    const v = ai.verdicts.get(id);
    const label = v ? chipLabelFor(v.index, ai.showHuman) : null;
    return v && label ? { index: v.index, label } : null;
  };
  // FlashList re-renders rows only when extraData changes.
  const aiKey = [...ai.verdicts]
    .map(([id, v]) => `${id}:${v.index}`)
    .join(",")
    .concat(ai.showHuman ? "+h" : "");

  const requestArchive = () =>
    ensureArchiveConsent(
      settings.archiveRecovery,
      () => set({ archiveRecovery: true }),
      () => setArchiveRequested(true),
    );

  const sourceColor = sourceTint(t.colors, source);
  // Glyphs/text in the source colour use the contrast-safe token (A13).
  const sourceInk = inkOf(t.colors, source);
  // Lemmy counts posts; Hacker News has the one karma for everything.
  const postNoun =
    source === "reddit" ? "post karma" : source === "hn" ? "karma" : "posts";

  // Can message/block only when signed in and not viewing your own profile.
  const canInteract = !adapter.account.isGuest && adapter.account.id !== userId;
  // Your own saved items are private — only show the Saved tab on your profile.
  const isOwnProfile =
    !adapter.account.isGuest && adapter.account.id === userId;
  const TABS = isOwnProfile ? [...BASE_TABS, SAVED_TAB] : BASE_TABS;
  const [dmOpen, setDmOpen] = useState(false);
  const [sendingDm, setSendingDm] = useState(false);
  const [dmError, setDmError] = useState<{
    message: string;
    signIn: boolean;
  }>();
  const [notice, setNotice] = useState<string>();

  // W37: Reddit's subject lives inside the composer (no Alert.prompt step).
  const openDm = () => {
    setDmError(undefined);
    setDmOpen(true);
  };

  const sendDm = async (markdown: string, extra?: { subject?: string }) => {
    if (sendingDm) return;
    setSendingDm(true);
    setDmError(undefined);
    try {
      await adapter.sendMessage({
        to: userId,
        markdown,
        subject: extra?.subject || undefined,
      });
      setDmOpen(false);
      // W37: continue the conversation where it lives.
      navigation.navigate("MessageThread", {
        correspondentId: userId,
        source,
        instance: adapter.instance,
        handle,
      });
    } catch (e) {
      const info = writeErrorInfo(e, {
        source,
        instance: adapter.instance,
        action: "message",
      });
      setDmError({ message: info.message, signIn: info.signIn });
      // Reject so the composer keeps the draft (see CommentComposer onSubmit).
      throw e;
    } finally {
      setSendingDm(false);
    }
  };

  const blockUser = () => {
    Alert.alert("Block user", `Block ${handle}? You won't see their content.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Block",
        style: "destructive",
        onPress: async () => {
          try {
            await adapter.blockUser(userId, true);
            setNotice(`Blocked ${handle}`);
          } catch {
            setNotice("Couldn't block — try again");
          }
        },
      },
    ]);
  };

  // A2: the bottom notice is an alert visually; speak it for VoiceOver.
  useAnnounce(notice);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(undefined), 2400);
    return () => clearTimeout(id);
  }, [notice]);

  const openPost = (post: Post) => navigation.navigate("Post", { post });

  // Open the thread a profile comment belongs to, focused on that comment.
  // The comment carries its postId; fetch the post to seed the thread screen.
  const [openingThread, setOpeningThread] = useState(false);
  const openCommentThread = async (comment: Comment) => {
    if (openingThread) return;
    setOpeningThread(true);
    try {
      const post = await adapter.getPost(comment.postId);
      navigation.navigate("Post", { post, focusCommentId: comment.id });
    } catch {
      setNotice("Couldn't open that thread");
    } finally {
      setOpeningThread(false);
    }
  };

  const header = (
    <View>
      <View style={{ padding: t.spacing.lg, alignItems: "center" }}>
        {user.data && isHttpUrl(user.data.avatar) ? (
          <Image
            source={{ uri: user.data.avatar }}
            style={[styles.avatar, { borderColor: sourceColor }]}
            contentFit="cover"
          />
        ) : (
          <View
            style={[
              styles.avatar,
              styles.avatarFallback,
              {
                backgroundColor: t.colors.bgElevated,
                borderColor: sourceColor,
              },
            ]}
          >
            <Ionicons name="person" size={28} color={sourceInk} />
          </View>
        )}
        <Text
          style={[t.type.title, { color: t.colors.text, marginTop: 10 }]}
          numberOfLines={1}
        >
          {handle}
        </Text>
        {user.data ? (
          <View style={styles.karmaRow}>
            {user.data.postScore !== undefined ? (
              <Text
                accessibilityLabel={`${spokenCount(user.data.postScore)} ${postNoun}`}
                style={[t.type.meta, { color: t.colors.textSecondary }]}
              >
                {compactNumber(user.data.postScore)} {postNoun}
              </Text>
            ) : null}
            {user.data.commentScore !== undefined ? (
              <Text
                accessibilityLabel={`${spokenCount(user.data.commentScore)} ${
                  source === "reddit" ? "comment karma" : "comments"
                }`}
                style={[
                  t.type.meta,
                  { color: t.colors.textSecondary, marginLeft: 14 },
                ]}
              >
                {compactNumber(user.data.commentScore)}{" "}
                {source === "reddit" ? "comment karma" : "comments"}
              </Text>
            ) : null}
          </View>
        ) : null}
        {user.data?.createdAt ? (
          <Text
            accessibilityLabel={`Joined ${spokenRelativeTime(user.data.createdAt)}`}
            style={[
              t.type.small,
              { color: t.colors.textTertiary, marginTop: spacing.xs },
            ]}
          >
            Joined {relativeTime(user.data.createdAt)}
          </Text>
        ) : null}
        {user.data?.bio?.text ? (
          <View
            style={{ marginTop: 10, alignSelf: "stretch" }}
            pointerEvents="none"
          >
            <Markdown
              source={user.data.bio.text}
              numberOfLines={3}
              color={t.colors.textSecondary}
            />
          </View>
        ) : null}

        {canInteract ? (
          <View style={styles.actions}>
            <Pressable
              onPress={openDm}
              accessibilityRole="button"
              accessibilityLabel={`Message ${handle}`}
              style={[
                styles.actionBtn,
                {
                  backgroundColor: t.colors.accentActive,
                  borderRadius: t.radius.pill,
                },
              ]}
            >
              <Ionicons
                name="mail-outline"
                size={t.iconSize.sm}
                color={t.colors.onAccent}
              />
              <Text
                style={[
                  t.type.label,
                  {
                    color: t.colors.onAccent,
                    marginLeft: 6,
                  },
                ]}
              >
                Message
              </Text>
            </Pressable>
            <Pressable
              onPress={blockUser}
              accessibilityRole="button"
              accessibilityLabel={`Block ${handle}`}
              style={[
                styles.actionBtn,
                {
                  borderColor: t.colors.border,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderRadius: t.radius.pill,
                  marginLeft: 10,
                },
              ]}
            >
              <Ionicons
                name="ban-outline"
                size={t.iconSize.sm}
                color={t.colors.danger}
              />
              <Text
                style={[
                  t.type.label,
                  { color: t.colors.danger, marginLeft: 6 },
                ]}
              >
                Block
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      <View
        accessibilityRole="tablist"
        style={[
          styles.tabs,
          {
            borderBottomColor: t.colors.border,
            borderTopColor: t.colors.border,
          },
        ]}
      >
        {TABS.map((tabDef) => {
          const active = tabDef.id === tab;
          return (
            <Pressable
              key={tabDef.id}
              onPress={() => setTab(tabDef.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={tabDef.label}
              style={[
                styles.tab,
                active && { borderBottomColor: t.colors.accent },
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
                {tabDef.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  const renderComment = (comment: Comment) => {
    const ctx = comment.context;
    const aiChip = aiChipOf(comment.id);
    return (
      <View
        style={[
          styles.commentCard,
          {
            backgroundColor: t.colors.card,
            borderColor: t.colors.border,
            borderRadius: t.radius.md,
          },
        ]}
      >
        {ctx ? (
          <>
            {/* Community header, matching the post card's avatar + handle. */}
            <View style={styles.commentContext}>
              {/* Reddit's /user comment rows carry no subreddit icon (no
                  sr_detail on comments): resolve it through the shared,
                  batched community-icon cache. */}
              <CommunityHeaderIcon
                community={ctx.community}
                source={source}
                resolve
              />
              <Text
                style={[
                  t.type.label,
                  {
                    color: t.colors.text,
                    flexShrink: 1,
                  },
                ]}
                numberOfLines={1}
              >
                {ctx.community.handle}
              </Text>
              <View style={styles.headerTrail}>
                <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
                  · {relativeTime(comment.createdAt)}
                </Text>
                <Ionicons
                  name="chevron-forward"
                  size={t.iconSize.xs}
                  color={t.colors.textTertiary}
                  style={{ marginLeft: spacing.xxs }}
                />
              </View>
            </View>
            {ctx.postTitle ? (
              <View style={styles.replyingRow}>
                <Ionicons
                  name="arrow-undo-outline"
                  size={12}
                  color={t.colors.textTertiary}
                />
                <Text
                  style={[
                    t.type.small,
                    { color: t.colors.textSecondary, marginLeft: 5, flex: 1 },
                  ]}
                  numberOfLines={1}
                >
                  {ctx.postTitle}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}
        {comment.body.text ? (
          <View style={{ marginTop: ctx ? 6 : 0 }} pointerEvents="none">
            <Markdown
              source={comment.body.text}
              numberOfLines={4}
              color={t.colors.text}
            />
          </View>
        ) : null}
        {/* Footer: badges + score, matching the post card's stat row. */}
        <View style={styles.commentFooter}>
          {comment.isOP ? (
            <View
              style={[styles.opBadge, { backgroundColor: t.colors.bgElevated }]}
            >
              <Text style={[t.type.micro, { color: t.colors.accentText }]}>
                OP
              </Text>
            </View>
          ) : null}
          {comment.distinguished === "moderator" ? (
            <Ionicons
              name="shield-checkmark"
              size={12}
              color={t.colors.lemmyText}
              style={{ marginRight: spacing.xs }}
            />
          ) : null}
          {/* Hacker News shows a comment's points to its author alone. */}
          {comment.source === "hn" ? null : (
            <>
              <Ionicons
                name="arrow-up"
                size={t.iconSize.xs}
                color={t.colors.textTertiary}
              />
              <Text
                style={[
                  t.type.label,
                  {
                    color: t.colors.textSecondary,
                    marginLeft: 3,
                  },
                ]}
              >
                {compactNumber(comment.score)}
              </Text>
            </>
          )}
          {!ctx ? (
            <Text
              style={[
                t.type.small,
                { color: t.colors.textTertiary, marginLeft: spacing.sm },
              ]}
            >
              {relativeTime(comment.createdAt)}
            </Text>
          ) : null}
          {aiChip ? (
            <>
              {/* After a spacer: an arriving verdict takes free space. The
                  row's label already says "AI Lens: …". */}
              <View style={styles.fill} />
              <AiLensChip
                kind="verdict"
                index={aiChip.index}
                label={aiChip.label}
                itemKey={comment.id}
                testID={`profile-ai-chip-${comment.id}`}
              />
            </>
          ) : null}
        </View>
      </View>
    );
  };

  // A profile/saved comment row: tapping opens its thread at that comment;
  // the saved tab adds long-press to file it under a category.
  // A19: the label carries the comment itself (excerpt, when, points), not
  // just where it was posted; filing under a category is a custom action too.
  const commentRow = (comment: Comment, onLongPress?: () => void) => {
    const ctx = comment.context;
    const aiChip = aiChipOf(comment.id);
    const label = [
      `Comment in ${ctx?.community.handle ?? "a thread"}`,
      spokenRelativeTime(comment.createdAt),
      comment.source === "hn"
        ? undefined
        : spokenQuantity(comment.score, "point"),
      ctx?.postTitle ? `on ${ctx.postTitle}` : undefined,
      aiChip ? `AI Lens: likely ${aiChip.label}` : undefined,
    ]
      .filter(Boolean)
      .join(", ")
      .concat(
        comment.body.text ? `. ${spokenExcerpt(comment.body.text, 280)}` : "",
      );
    return (
      <Pressable
        onPress={() => openCommentThread(comment)}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Opens the thread"
        {...(onLongPress
          ? a11yActionProps(
              [{ name: "category", label: "File under category" }],
              () => onLongPress(),
            )
          : {})}
      >
        {renderComment(comment)}
      </Pressable>
    );
  };

  const whatTab = tab === "posts" || tab === "comments" ? tab : "post history";

  let body: React.ReactNode;
  if (content.loading) {
    body = <SkeletonFeed />;
  } else if (forbidden && content.items.length === 0) {
    // A 403 on a user listing means the user hides their history (Reddit's
    // profile-curation setting; Lemmy instance policy), a fact, not a fault.
    // Retrying live can never help; offer to recover it from a public archive
    // on tap (the tap is the consent; nothing is fetched before it).
    if (!canArchive) {
      body = (
        <EmptyView
          title="History is private"
          detail={`${handle} has chosen not to show their ${whatTab}.`}
        />
      );
    } else if (!archiveRequested) {
      body = (
        <View style={styles.privateState}>
          <EmptyView
            title="History is private"
            detail={`${handle} has chosen not to show their ${whatTab}. You can try to reconstruct it from public archives.`}
          />
          <Pressable
            onPress={requestArchive}
            accessibilityRole="button"
            accessibilityLabel="Show archived history"
            style={[
              styles.archiveCta,
              {
                borderRadius: t.radius.pill,
                backgroundColor: t.colors.accentActive,
              },
            ]}
          >
            <Ionicons
              name="archive-outline"
              size={t.iconSize.sm}
              color={t.colors.onAccent}
            />
            <Text
              style={[
                t.type.body,
                { color: t.colors.onAccent, marginLeft: spacing.sm },
              ]}
            >
              Show archived history
            </Text>
          </Pressable>
        </View>
      );
    } else if (archive.loading) {
      body = <SkeletonFeed />;
    } else if (archive.items.length > 0) {
      body = (
        <FlashList
          data={archive.items}
          keyExtractor={(item) => item.id}
          onScroll={odometer.onScroll}
          scrollEventThrottle={odometer.scrollEventThrottle}
          extraData={aiKey}
          ListHeaderComponent={
            <ArchiveBanner handle={handle} whatTab={whatTab} />
          }
          renderItem={({ item }) =>
            isPost(item) ? (
              <PostCard
                post={item}
                onPress={() => openPost(item)}
                compact
                showSource={false}
                aiVerdict={ai.verdicts.get(item.id)}
                showHumanChip={ai.showHuman}
                // Archived posts arrive without subreddit icons.
                resolveCommunityIcon
              />
            ) : (
              commentRow(item)
            )
          }
          onEndReached={archive.loadMore}
          onEndReachedThreshold={0.6}
          refreshing={archive.refreshing}
          onRefresh={archive.refresh}
          ListFooterComponent={
            archive.loadingMore ? (
              <ActivityIndicator
                color={t.colors.accentText}
                style={{ marginVertical: 20 }}
              />
            ) : (
              <View style={{ height: 20 }} />
            )
          }
          contentContainerStyle={{
            ...readable,
            paddingBottom: insets.bottom + 24,
          }}
        />
      );
    } else {
      body = (
        <EmptyView
          title="History is private"
          detail={`${handle} hid their ${whatTab}, and the public archives have nothing for it either.`}
        />
      );
    }
  } else if (content.error && content.items.length === 0) {
    body = (
      <ErrorView
        error={content.error}
        onRetry={content.refresh}
        sourceLabel={adapter.instance}
      />
    );
  } else {
    const savedTab = tab === "saved";
    const items =
      savedTab && activeCat
        ? content.items.filter((i) => getCategory(i.id) === activeCat)
        : content.items;
    const savedChips =
      savedTab && categories.length > 0 ? (
        <View style={styles.catChips}>
          {[null, ...categories].map((c) => {
            const active = activeCat === c;
            return (
              <Pressable
                key={c ?? "__all"}
                onPress={() => setActiveCat(c)}
                accessibilityRole="button"
                accessibilityLabel={c ? `Category ${c}` : "All saved"}
                accessibilityState={{ selected: active }}
                style={[
                  styles.catChip,
                  {
                    borderRadius: t.radius.pill,
                    borderColor: active
                      ? t.colors.accentActive
                      : t.colors.border,
                    backgroundColor: active
                      ? t.colors.accentActive
                      : t.colors.bgElevated,
                  },
                ]}
              >
                <Text
                  style={[
                    t.type.small,
                    {
                      color: active
                        ? t.colors.onAccent
                        : t.colors.textSecondary,
                    },
                  ]}
                >
                  {c ?? "All"}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null;
    body = (
      <FlashList
        data={items}
        keyExtractor={(item) => item.id}
        onScroll={odometer.onScroll}
        scrollEventThrottle={odometer.scrollEventThrottle}
        extraData={`${catVersion}-${activeCat}-${aiKey}`}
        ListHeaderComponent={savedChips}
        renderItem={({ item }) =>
          isPost(item) ? (
            <PostCard
              post={item}
              onPress={() => openPost(item)}
              onLongPress={savedTab ? () => setCatTarget(item.id) : undefined}
              moreLabel={savedTab ? "File under category" : undefined}
              onOpenCommunity={pushCommunity}
              compact
              showSource={false}
              aiVerdict={ai.verdicts.get(item.id)}
              showHumanChip={ai.showHuman}
            />
          ) : savedTab ? (
            commentRow(item, () => setCatTarget(item.id))
          ) : (
            commentRow(item)
          )
        }
        ListEmptyComponent={
          <EmptyView
            title="Nothing here yet"
            detail={
              savedTab && activeCat
                ? `Nothing filed under "${activeCat}" on this page.`
                : `No ${tab} to show.`
            }
          />
        }
        onEndReached={content.loadMore}
        onEndReachedThreshold={0.6}
        refreshing={content.refreshing}
        onRefresh={content.refresh}
        ListFooterComponent={
          content.loadingMore ? (
            <ActivityIndicator
              color={t.colors.accentText}
              style={{ marginVertical: 20 }}
            />
          ) : (
            <View style={{ height: 20 }} />
          )
        }
        contentContainerStyle={{
          ...readable,
          paddingBottom: insets.bottom + 24,
        }}
      />
    );
  }

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title={handle}
        back={() => navigation.goBack()}
        testID="profile-header"
      />
      {header}
      <View style={styles.fill}>{body}</View>
      {notice ? (
        <View
          style={[
            styles.toast,
            {
              bottom: insets.bottom + 24,
              backgroundColor: t.colors.bgElevated,
              borderColor: t.colors.border,
              borderRadius: t.radius.pill,
            },
          ]}
          accessibilityRole="alert"
        >
          <Text style={[t.type.meta, { color: t.colors.text }]}>{notice}</Text>
        </View>
      ) : null}
      {dmOpen ? (
        <CommentComposer
          contextLabel={`Message ${handle}`}
          submitting={sendingDm}
          submitLabel="Send"
          mode="message"
          placeholder={`Message ${handle}`}
          identity={adapter.account}
          draftKey={draftKeys.dm(source, adapter.instance, userId)}
          subject={source === "reddit" ? {} : undefined}
          error={dmError?.message}
          errorAction={
            dmError?.signIn
              ? { label: "Sign in", onPress: () => requestLogin(source) }
              : undefined
          }
          source={source}
          customEmojis={customEmojis.data ?? undefined}
          popularEmoji={popularEmojiFor(adapter.instance)}
          emojiInstance={adapter.instance}
          onSubmit={sendDm}
          onCancel={() => setDmOpen(false)}
        />
      ) : null}
      <ActionSheet
        visible={catTarget !== null}
        title="File under category"
        items={catTarget ? categorySheetItems(catTarget) : []}
        onClose={() => setCatTarget(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  privateState: { flex: 1, alignItems: "center", justifyContent: "center" },
  archiveCta: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 18,
    marginTop: spacing.xs,
  },
  catChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  catChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  avatar: { width: 72, height: 72, borderRadius: radius.pill, borderWidth: 2 },
  avatarFallback: { alignItems: "center", justifyContent: "center" },
  karmaRow: { flexDirection: "row", marginTop: spacing.sm },
  actions: { flexDirection: "row", marginTop: 14 },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  toast: {
    position: "absolute",
    alignSelf: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tabs: {
    flexDirection: "row",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tab: {
    flex: 1,
    alignItems: "center",
    paddingVertical: spacing.md,
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  commentCard: {
    marginHorizontal: spacing.md,
    marginVertical: spacing.xs,
    padding: spacing.md,
    borderWidth: 1,
  },
  commentContext: { flexDirection: "row", alignItems: "center" },
  headerTrail: {
    flexDirection: "row",
    alignItems: "center",
    marginLeft: "auto",
    paddingLeft: 6,
  },
  replyingRow: { flexDirection: "row", alignItems: "center", marginTop: 6 },
  commentFooter: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: spacing.sm,
  },
  opBadge: {
    borderRadius: radius.sm,
    paddingHorizontal: 5,
    paddingVertical: 1,
    marginRight: 6,
  },
});

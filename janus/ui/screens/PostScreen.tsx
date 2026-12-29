/**
 * The post + comment thread. This file is the orchestrator: it routes every
 * read/write through the adapter that OWNS the post (W2), wires the hooks in
 * ./post (data, navigation, search, AI Lens, actions, composer) together, and
 * lays out the screen. The pieces:
 *
 *  - useThreadComments   sort, cache-first fetch, live mode, tree, collapse, load-more
 *  - useThreadNavigation viewport position, jump FAB, NEW jumps, collapse correction
 *  - useThreadVisit      new-since-last-visit, scroll persistence/restore
 *  - useThreadSearch     full-tree find-in-thread + the watch bell
 *  - useThreadAiLens     on-device AI-writing verdicts
 *  - usePostActions      post vote/save/read-later/share/report/delete
 *  - useCommentActions   comment vote/save/edit/delete/recover/share/copy/report
 *  - useModeration       mod sheet + locked/pinned/removed state
 *  - useComposer         reply/edit composer wiring
 *  - commentMenu/postMenu pure menu builders
 */
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  RefreshControl,
  StyleSheet,
  View,
  useWindowDimensions,
  type Text,
} from "react-native";
import { FlashList, type ViewToken } from "@shopify/flash-list";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { usePushCommunity } from "../communityNav";
import { useAsync, useOffline } from "../hooks";
import { getPackManifest, getPackedItem } from "../../app/offlinePack";
import {
  drainOutbox,
  onOutboxCommentSent,
  queuedVoteFor,
} from "../../app/outbox";
import { askMaybePosted } from "../askMaybePosted";
import {
  useOutboxVersion,
  usePendingReplies,
  withPendingReplies,
  withQueuedVote,
  type ThreadRow,
} from "../outboxPending";
import { treatmentFor } from "../../app/aiLensPolicy";
import { useSettings } from "../SettingsContext";
import { blursNsfw } from "../../app/settingsStore";
import {
  initUserTags,
  getUserTag,
  setUserTag,
  removeUserTag,
} from "../../app/userTags";
import { ancestorIds } from "../threadSearch";
import { useTheme } from "../theme";
import { announce, focusOn } from "../a11y";
import { spokenQuantity } from "../format";
import { playHaptic } from "../haptics";
import { sortIcon } from "../sortIcons";
import { swipeSides } from "../swipeVote";
import { UserTagEditor } from "../components/UserTagEditor";
import { ModActionSheet } from "../components/ModActionSheet";
import { SelectTextModal } from "../components/SelectTextModal";
import { CommentComposer } from "../components/CommentComposer";
import { ActionSheet } from "../components/ActionSheet";
import { LinkMenuHost, markdownToCopyText } from "../components/Markdown";
import { obscuredUnder } from "../components/MarkdownImage";
import { Chip } from "../components/Chip";
import { ListSkeleton, ErrorView, EmptyView } from "../components/StateViews";
import { ScreenHeader, type HeaderAction } from "../components/ScreenHeader";
import { RenderGuard } from "../components/RenderGuard";
import { Reveal } from "../components/Reveal";
import { longEnoughToJudge } from "../aiPrefetch";
import { originName, sourceName, type JanusId } from "../../core/ids";
import { sourceCan } from "../../core/capabilities";
import { loadMoreKey } from "../../core/comment-tree";
import type { Comment, Post } from "../../core/model";
import { Vote } from "../../core/vote";
import { popularEmojiFor } from "../emojiPopular";
import { quoteBlock } from "../markdownEditor";

import { useThreadComments } from "./post/useThreadComments";
import { useFocusedComment } from "./post/useFocusedComment";
import { useThreadNavigation } from "./post/useThreadNavigation";
import { isOwnAuthor } from "./post/ownership";
import { useThreadVisit } from "./post/useThreadVisit";
import { useThreadSearch } from "./post/useThreadSearch";
import { useThreadAiLens } from "./post/useThreadAiLens";
import { usePostActions } from "./post/usePostActions";
import { effectiveVote, useCommentActions } from "./post/useCommentActions";
import { PendingCommentRow } from "./post/PendingCommentRow";
import { useModeration } from "./post/useModeration";
import { useComposer } from "./post/useComposer";
import { useSeriesPrompt } from "./post/useSeriesPrompt";
import { useScreenFocused } from "./post/useLiveThread";
import { commentMenuItems } from "./post/commentMenu";
import { postMenuItems } from "./post/postMenu";
import { PostHeader, type PostHeaderActions } from "./post/PostHeader";
import { CommentsToolbar } from "./post/CommentsToolbar";
import { ThreadSearchBar } from "./post/ThreadSearchBar";
import { ThreadBanners } from "./post/ThreadBanners";
import { ConversationBar } from "./post/ConversationBar";
import { JumpFab } from "./post/JumpFab";
import { FoldRow, useFoldMotion } from "./post/foldMotion";
import {
  CommentRow,
  LoadMoreCell,
  type CommentRowActions,
  type CommentRowConfig,
} from "./post/CommentRow";
import { toastInfo } from "./post/feedback";
import { allowedSwipe } from "./post/allowedSwipe";
import { commentShareUrl, hostname, openExternal } from "../links";
import { onPostEdited } from "../postEdits";
import { useReadableInsets } from "../layout";
import { isUserMuted } from "../postFilters";
import { useAutoMuteSnapshot } from "../aiAutoMute";
import { autoMuteRecordFor } from "../../app/aiLensAutoMute";
import { notePostOpened, noteUsage } from "../../app/usageStats";
import { markSeen } from "../../app/seenPosts";
import { useScrollOdometer, useViewableCounter } from "../useScrollOdometer";
import { useUserMute } from "../useUserMute";
import { useHnDiscussion } from "../useHnDiscussion";
import { isJobAd } from "../../sources/hn/ids";
import { toHnText } from "../../sources/hn/text";

type Props = NativeStackScreenProps<RootStackParamList, "Post">;

/** Stable default, so memoized header callbacks don't churn. */
const NO_COMPANIONS: Post[] = [];

const rowKeyOf = (v: ThreadRow): string =>
  v.loadMore ? `more:${loadMoreKey(v)}` : v.comment.id;

/** How long a focused / freshly-posted comment keeps its tint. */
const FLASH_MS = 2000;

/**
 * `latest`, with your vote and save from `post` when it came off a web page
 * that can't show them: its blanks would switch both off.
 */
function withViewer(post: Post, latest: Post): Post {
  if (latest.ext.source !== "reddit" || !latest.ext.viewerUnknown)
    return latest;
  return { ...latest, userVote: post.userVote, saved: post.saved };
}

/**
 * `post` as it is now, from a refresh. The community and pictures stay the
 * copy's on screen: they don't change, and the listing it was opened from
 * can know more of them (icons, sizes) than the thread's answer does.
 */
function withNews(post: Post, latest: Post): Post {
  return {
    ...withViewer(post, latest),
    community: post.community,
    ...(post.media.length > 0 &&
      latest.editedAt === post.editedAt && {
        media: post.media,
        thumbnail: post.thumbnail,
        openGraph: post.openGraph,
      }),
  };
}

export function PostScreen({ route, navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const {
    post: routePost,
    focusCommentId,
    embedded = false,
    companions = NO_COMPANIONS,
  } = route.params;
  const { adapters, adapterForEntity, requestLogin: openLogin } = useAdapters();
  // A post from Reddit's search page is only a title, counts and a thumbnail
  // (ext.partial, sources/reddit/searchPage.ts): fetch the whole post and
  // show it in place. Offline or on failure the partial stays. A
  // pull-to-refresh replaces it too (onRefreshed).
  const [completed, setCompleted] = useState<Post | null>(null);
  useEffect(() => {
    if (routePost.ext?.source !== "reddit" || !routePost.ext.partial) return;
    let alive = true;
    adapterForEntity(routePost)
      .getPost(routePost.id)
      .then((full) => {
        if (alive) setCompleted(withViewer(routePost, full));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [routePost.id]);
  const post = completed?.id === routePost.id ? completed : routePost;
  const pushCommunity = usePushCommunity(navigation);
  const { settings, set } = useSettings();
  const focused = useScreenFocused(navigation);

  // A30: in the iPad detail pane nothing moves VoiceOver when a post opens
  // (focus stays on the tapped feed row) — move it onto this post's title.
  const postTitleRef = useRef<Text>(null);
  useEffect(() => {
    if (!embedded) return;
    return focusOn(postTitleRef, 400);
  }, [embedded, post.id]);

  // W2: every read and write on this screen goes through the adapter that
  // OWNS the post (its source + instance) — never the focused account. A
  // lemmy.ml post opened while lemmy.world is focused must hit lemmy.ml: Lemmy
  // ids only mean something on their own instance.
  const adapter = useMemo(() => {
    try {
      return adapterForEntity(post);
    } catch {
      return adapters[post.source] ?? adapters.reddit;
    }
  }, [adapterForEntity, adapters, post.source, post.instance]);
  // A Hacker News job ad takes neither votes nor replies.
  const jobAd = isJobAd(post);
  const votable = !jobAd && sourceCan(adapter.capabilities, "vote");
  const readOnly = jobAd || !sourceCan(adapter.capabilities, "comment");
  // Hacker News has votes and replies, and nothing to save to. A guest is
  // shown the button, which offers to sign in.
  const savable = sourceCan(adapter.capabilities, "account");
  const editable = sourceCan(adapter.capabilities, "edit");
  const guest = adapter.account.isGuest;
  const me = guest ? null : adapter.account.username;
  // Every "Sign in" here is for this post, so it opens on this post's server:
  // an account on another one can't vote or comment through this adapter.
  const requestLogin = useCallback(
    (source: Post["source"]) => openLogin(source, adapter.instance),
    [openLogin, adapter.instance],
  );

  // Some instances (Hexbear) disable downvotes — hide the down arrow there.
  const downvotes = useAsync(
    () =>
      adapter.getDownvotesEnabled
        ? adapter.getDownvotesEnabled()
        : Promise.resolve(true),
    [adapter],
  );
  const allowDownvote =
    sourceCan(adapter.capabilities, "downvote") && (downvotes.data ?? true);
  // Instance custom emoji for the composer picker (Lemmy/Hexbear).
  const customEmojis = useAsync(
    () =>
      adapter.getCustomEmojis ? adapter.getCustomEmojis() : Promise.resolve([]),
    [adapter],
  );

  // --- Data -------------------------------------------------------------------
  const onRefreshed = useRef<() => void>(() => {});
  const beforeInsert = useRef<() => void>(() => {});
  const thread = useThreadComments({
    post,
    adapter,
    beforeInsert: () => beforeInsert.current(),
    onRefreshed: () => onRefreshed.current(),
    defaultSortSetting: settings.defaultCommentSort,
    rememberCommunitySort: settings.rememberCommunitySort,
    collapseAutoModerator: settings.collapseAutoModerator,
    startRepliesFolded: settings.startRepliesFolded,
    focused,
  });
  // O4: replies queued offline show in place, greyed, until the outbox sends
  // them — then the server's comment replaces the pending row (below).
  const pendingReplies = usePendingReplies(
    post,
    guest ? null : adapter.account,
  );
  const rows = useMemo<ThreadRow[]>(
    () => withPendingReplies(thread.visible, pendingReplies, thread.byId),
    [thread.visible, pendingReplies, thread.byId],
  );
  // One you queued is shown even when threads start with replies folded, as a
  // posted one is: under "12 replies" it would look lost, and it may need a
  // tap. The branch stays open for the server's copy of it.
  const { byId, showUnder } = thread;
  useEffect(() => {
    showUnder(
      pendingReplies.flatMap(({ comment: { parentId } }) =>
        parentId && byId.has(parentId)
          ? [parentId, ...ancestorIds(parentId, byId)]
          : [],
      ),
    );
  }, [pendingReplies, byId, showUnder]);
  const askPending = useCallback(
    (entryId: string) => {
      const entry = pendingReplies.find((p) => p.entry.id === entryId)?.entry;
      if (entry)
        askMaybePosted(
          entry,
          () => void drainOutbox(adapterForEntity, "manual"),
        );
    },
    [pendingReplies, adapterForEntity],
  );
  const { addPosted } = thread;
  useEffect(
    () =>
      onOutboxCommentSent(({ entry, created }) => {
        if (entry.action.kind === "comment" && entry.action.postId === post.id)
          addPosted(created);
      }),
    [post.id, addPosted],
  );
  // Queued votes show as pending on their controls; re-render rows on change.
  const outboxV = useOutboxVersion();
  // A5: where VoiceOver focus should land next — a nonce so the same comment
  // can be re-targeted. Cleared shortly after, so a row scrolled away and
  // back doesn't grab focus again.
  const [a11yFocus, setA11yFocus] = useState<{ id: string; n: number } | null>(
    null,
  );
  const focusComment = useCallback((id: string) => {
    setA11yFocus((prev) => ({ id, n: (prev?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!a11yFocus) return;
    const id = setTimeout(() => setA11yFocus(null), 1500);
    return () => clearTimeout(id);
  }, [a11yFocus]);
  const latestVisible = useRef(thread.visible);
  latestVisible.current = thread.visible;
  const nav = useThreadNavigation(rows, {
    onJump: (index) => {
      const row = rows[index];
      if (row && !row.loadMore && !row.pending) focusComment(row.comment.id);
    },
  });
  const {
    motion: fold,
    prepare: prepareFold,
    onCommit: onListCommit,
  } = useFoldMotion(nav.listRef, rows, rowKeyOf);
  beforeInsert.current = prepareFold;
  // "Your Janus": every thread opened (feed, deep link, profile, search…),
  // the distance scrolled through it and the comments that came into view.
  useEffect(() => notePostOpened(post.source), [post.id]);
  // However you got here (search, a profile, a link), it's read now.
  useEffect(() => markSeen(post.id), [post.id]);
  const { onScrollY, onViewableItemsChanged: onNavViewable } = nav;
  const odometer = useScrollOdometer("thread", (e) =>
    onScrollY(e.nativeEvent.contentOffset.y),
  );
  const countRead = useViewableCounter<ThreadRow>(
    (r) => (r.loadMore || r.pending ? null : r.comment.id),
    () => noteUsage("commentsRead"),
  );
  const onViewableRows = useCallback(
    (info: { viewableItems: ViewToken<ThreadRow>[] }) => {
      onNavViewable(info);
      countRead(info.viewableItems);
    },
    [onNavViewable, countRead],
  );
  const mod = useModeration({ post, adapter });
  const archived = post.interactionStatus === "archived";
  const locked = mod.postLocked || archived;
  // Mods can still reply in a locked thread; nobody can in an archived one.
  const replyBlockedReason = archived
    ? "Archived — replies are closed"
    : mod.postLocked && !mod.canModerate
      ? "This thread is locked"
      : null;
  // Hacker News closes each item to replies as it ages: an old post takes no
  // new comments, but the ones it got last week still take answers.
  const closesAfter = adapter.capabilities.repliesCloseAfterMs;
  const closedByAge = useCallback(
    (item: Pick<Post | Comment, "createdAt">) =>
      closesAfter !== undefined && Date.now() - item.createdAt > closesAfter,
    [closesAfter],
  );

  const visit = useThreadVisit({
    post,
    excludeNsfw: settings.excludeNsfwFromHistory,
    me,
    liveNewIds: thread.liveNewIds,
    visible: rows,
    roots: thread.roots,
    repliesHidden: thread.repliesHidden,
    resume: thread.sameRows,
    scrollToOffset: (offset) =>
      nav.listRef.current?.scrollToOffset({ offset, animated: false }),
    scrollYRef: nav.scrollYRef,
  });
  const series = useSeriesPrompt(post);
  const ai = useThreadAiLens({
    post,
    allComments: thread.allComments,
    loaded: !!thread.comments.data,
    // Reader-first AI Lens passes: what's on screen, then below, then above.
    displayed: () => latestVisible.current,
    anchorIndex: nav.currentIndex,
  });
  const search = useThreadSearch({
    post,
    roots: thread.roots,
    loadedMore: thread.loadedMore,
    byId: thread.byId,
    indexById: nav.indexById,
    collapsed: thread.collapsed,
    repliesHidden: thread.repliesHidden,
    expand: thread.expand,
    scrollTo: nav.scrollTo,
    currentIndex: nav.currentIndex,
  });
  const postActions = usePostActions({
    post,
    adapter,
    archived,
    embedded,
    requestLogin,
    onDeleted: () => navigation.goBack(),
  });
  // W33: a post edited in Compose patches this screen's copy (no refetch).
  const [editedPost, setEditedPost] = useState<Post | null>(null);
  const { setPostBody } = postActions;
  useEffect(
    () =>
      onPostEdited((p) => {
        if (p.id !== post.id) return;
        setEditedPost((prev) => ({
          ...(prev ?? post),
          title: p.title,
          body: p.body,
          media: p.media,
          externalLink: p.externalLink,
          thumbnail: p.thumbnail,
          isNSFW: p.isNSFW,
          isSpoiler: p.isSpoiler,
          editedAt: p.editedAt ?? Date.now(),
        }));
        setPostBody(p.body.text ?? p.body.markdown);
      }),
    [post, setPostBody],
  );
  const shownPost = editedPost ?? post;
  // Where else its link is talked about. One of the other discussions already
  // (it was in the merged feed too) doesn't need a line of its own.
  const hnFound = useHnDiscussion(post, nav.whenAtTop);
  const hnPost =
    hnFound && !companions.some((c) => c.id === hnFound.id) ? hnFound : null;
  // The score, the count, a lock or the author's edit: pulling down brings
  // the post's own news too, once the comments' has landed. If it doesn't
  // load, the comments still did.
  onRefreshed.current = () => {
    adapter
      .getPost(post.id)
      .then((latest) => {
        // A search result again (its page was all that answered) knows less.
        if (latest.ext.source === "reddit" && latest.ext.partial) return;
        setCompleted(withNews(post, latest));
        setEditedPost(null);
      })
      .catch(() => {});
  };
  // The body has its own state (an edit replaces it), so hand it a whole
  // post's, or a refreshed one's.
  const { body } = post;
  useEffect(() => {
    if (body !== routePost.body) setPostBody(body.text);
  }, [body]);
  const enableArchiveRecovery = useCallback(
    () => set({ archiveRecovery: true }),
    [set],
  );
  const commentActions = useCommentActions({
    post,
    adapter,
    archived,
    archiveRecovery: settings.archiveRecovery,
    enableArchiveRecovery,
    requestLogin,
  });

  // Fresh comments carry your settled votes; leaving puts the others, your
  // replies and your edits into the copy the thread reopens from.
  const { forgetOld, changes: commentChanges } = commentActions;
  const { networkLoads, error: loadError, data: page } = thread.comments;
  const { updateCopies } = thread;
  useEffect(() => {
    // One that failed left the earlier comments up, from before your votes.
    if (networkLoads > 0 && !loadError && page)
      updateCopies(forgetOld(page.items));
  }, [networkLoads]);
  const onLeave = useRef<() => void>(() => {});
  onLeave.current = () => thread.keepChanges(commentChanges());
  useEffect(() => () => onLeave.current(), []);
  // Being covered counts too: this thread can be opened again from up there
  // (a profile, Discussions), and it starts from that copy.
  useEffect(() => {
    if (!focused) onLeave.current();
  }, [focused]);

  // Offline cue: say what this thread IS (a plane-mode pack / cached copy)
  // instead of looking mysteriously frozen.
  const offline = useOffline();
  const packed = useMemo(() => {
    if (!offline) return null;
    const row = getPackedItem(post.id);
    if (!row || row.status === "failed") return null;
    return {
      at: row.packedAt ?? getPackManifest()?.packedAt ?? 0,
      comments: row.commentsPacked,
    };
  }, [offline, post.id]);

  // RES-style user tags (handle-keyed, so they follow users on both networks).
  const [tagsVersion, setTagsVersion] = useState(0);
  useEffect(() => {
    void initUserTags().then(() => setTagsVersion((v) => v + 1));
  }, []);
  const [tagTarget, setTagTarget] = useState<string | null>(null);
  // The last handle tagged: keeps the editor's content during its slide-out.
  const [tagHandle, setTagHandle] = useState<string | null>(null);
  if (tagTarget !== null && tagTarget !== tagHandle) setTagHandle(tagTarget);
  const saveTag = (
    handle: string,
    tag: { label: string; color: string } | null,
  ) => {
    if (tag) setUserTag(handle, tag);
    else removeUserTag(handle);
    setTagsVersion((v) => v + 1);
  };

  // --- Focus / flash ------------------------------------------------------------
  // A comment to scroll to + tint once its row exists (inbox deep link, a
  // fresh reply, "go to parent"). Collapsed ancestors are expanded first.
  const [flashId, setFlashId] = useState<string | null>(null);
  useEffect(() => {
    if (!flashId) return;
    // Every reveal (deep link, "go to parent", a posted reply) also lands
    // VoiceOver on the comment (A5).
    focusComment(flashId);
    const id = setTimeout(() => setFlashId(null), FLASH_MS);
    return () => clearTimeout(id);
  }, [flashId, focusComment]);
  const pendingFocus = useRef<{ id: string; viewPosition: number } | null>(
    null,
  );
  const revealComment = useCallback(
    (id: string, viewPosition = 0.2) => {
      const hidden = ancestorIds(id, thread.byId).filter(
        (a) =>
          thread.collapsed.has(a as JanusId) ||
          thread.repliesHidden.has(a as JanusId),
      );
      if (hidden.length) thread.expand(hidden);
      const idx = hidden.length ? undefined : nav.indexById.get(id);
      if (idx != null) {
        nav.scrollTo(idx, viewPosition);
        setFlashId(id);
      } else pendingFocus.current = { id, viewPosition };
    },
    [
      thread.byId,
      thread.collapsed,
      thread.repliesHidden,
      thread.expand,
      nav.indexById,
      nav.scrollTo,
    ],
  );
  useEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    const idx = nav.indexById.get(p.id);
    if (idx == null) {
      // It arrived under a comment that's folded.
      if (thread.byId.has(p.id)) thread.expand(ancestorIds(p.id, thread.byId));
      return;
    }
    pendingFocus.current = null;
    nav.scrollTo(idx, p.viewPosition);
    setFlashId(p.id);
  }, [nav.indexById, nav.scrollTo, thread.byId, thread.expand]);

  // Opened at one comment (an inbox reply, a profile's comment, a watch hit).
  // Keyed on the params themselves, so asking for the same one again works.
  const focusRequest = useMemo(
    () => (focusCommentId ? { id: focusCommentId } : null),
    [route.params],
  );
  const { finding } = useFocusedComment({
    request: focusRequest,
    thread,
    reveal: revealComment,
  });
  const { closeConversation } = thread;
  const showFullThread = useCallback(() => {
    playHaptic("selection");
    closeConversation();
    announce("Showing the full thread");
  }, [closeConversation]);
  // One conversation and the thread are two lists (see the FlashList's key),
  // each starting at its top.
  const alone = thread.conversation !== null;
  useEffect(() => onScrollY(0), [alone, onScrollY]);

  const justPosted = useRef(false);
  const composer = useComposer({
    post,
    adapter,
    replyBlockedReason,
    closedByAge,
    requestLogin,
    onPosted: (created: Comment) => {
      thread.addPosted(created);
      // W32: land on the new comment and flash it.
      pendingFocus.current = { id: created.id, viewPosition: 0.3 };
      justPosted.current = true;
    },
    onEditedComment: commentActions.setEditedBody,
    onEditedPost: postActions.setPostBody,
  });

  // A3: when the composer closes (cancel or a saved edit), VoiceOver returns
  // to the comment it was about. A posted reply instead lands on the new
  // comment (pendingFocus → flash → focus).
  const composerTarget = composer.composer?.targetId ?? null;
  const lastComposerTarget = useRef<string | null>(null);
  useEffect(() => {
    const was = lastComposerTarget.current;
    lastComposerTarget.current = composerTarget;
    if (composerTarget !== null || was === null) return;
    const posted = justPosted.current;
    justPosted.current = false;
    if (was === post.id || posted) return;
    focusComment(was);
  }, [composerTarget, post.id, focusComment]);

  // --- Comment-level navigation ---------------------------------------------------
  const toggleCollapse = useCallback(
    (id: JanusId) => {
      // T9: collapsing a comment you've scrolled into brings its header back.
      // That scroll is the motion then; otherwise the rows below slide.
      const idx = nav.indexById.get(id);
      // Replies that start folded are opened by the same tap: you've read down
      // to them, and they come in right below.
      const opening = thread.collapsed.has(id) || thread.repliesHidden.has(id);
      const scrolled = !opening && idx != null && nav.correctAfterCollapse(idx);
      if (!scrolled) prepareFold();
      playHaptic("light");
      thread.toggleCollapsed(id);
    },
    [thread, nav, prepareFold],
  );
  const collapseThread = useCallback(
    (c: Comment) => {
      const up = ancestorIds(c.id, thread.byId);
      const rootId = (up.length ? up[up.length - 1] : c.id) as JanusId;
      if (thread.collapsed.has(rootId)) return;
      const root = nav.indexById.get(rootId) ?? -1;
      const at = nav.indexById.get(c.id) ?? root;
      const nextIndex = nav.rootIndices.find((i) => i > root);
      const next = nextIndex == null ? null : rows[nextIndex].comment;
      if (next && root <= nav.currentIndex()) {
        // It starts above the screen, so folding it would leave you in some
        // later thread. The next one comes to where this comment is, with the
        // folded one's line in view above it: that's the way back.
        const y = Math.max(t.hit, Math.min(nav.placeOf(at), windowHeight / 3));
        prepareFold({
          key: next.id,
          y,
          from: nav.scrollYRef.current,
          header: nav.listRef.current?.getFirstItemOffset?.() ?? 0,
        });
        nav.landOn(next.id, y);
      }
      // In view, the ones below move up to it by themselves.
      else if (!nav.correctAfterCollapse(root)) prepareFold();
      thread.setCollapsedFor(rootId, true);
      playHaptic("light");
      // VoiceOver was on a comment that's gone now.
      announce("Thread folded");
      focusComment(next?.id ?? rootId);
    },
    [thread, nav, rows, prepareFold, focusComment, t.hit, windowHeight],
  );
  const moveJumpButton = useCallback(
    (side: "left" | "right") => set({ jumpButton: side }),
    [set],
  );
  const openProfile = useCallback(
    (c: Comment) =>
      navigation.navigate("Profile", {
        userId: c.author.id,
        source: post.source,
        handle: c.author.handle,
      }),
    [navigation, post.source],
  );

  // --- Menus ---------------------------------------------------------------------
  const [menuComment, setMenuComment] = useState<Comment | null>(null);
  const [postMenuOpen, setPostMenuOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  // "Select text" sheet: the text, and what a "Quote in reply" answers (W7).
  const [selectText, setSelectText] = useState<{
    text: string;
    replyTo?: Comment;
  } | null>(null);
  // A quote needs the markdown, spoiler marks and all. Hacker News' has marks
  // of its own that are drawn escaped: there, the words as they were typed.
  const isHn = post.source === "hn";
  const selectable = (text: string) => (isHn ? markdownToCopyText(text) : text);
  const quotable = (text: string) => (isHn ? toHnText(text) : text);
  const openCommentMenu = useCallback((c: Comment) => {
    playHaptic("medium");
    setMenuComment(c);
  }, []);
  const startEditComment = useCallback(
    (c: Comment) =>
      composer.startEditComment(
        c,
        commentActions.editedBodies.get(c.id) ?? c.body,
      ),
    [composer, commentActions.editedBodies],
  );

  // Stable row + header callbacks (T10): one object for the screen's life,
  // reading the latest handlers through a ref.
  const latest = useRef({
    toggleCollapse,
    collapseThread,
    openCommentMenu,
    openProfile,
    startEditComment,
    composer,
    commentActions,
    ai,
    mod,
    thread,
    postActions,
    revealComment,
    focusComment,
  });
  latest.current = {
    toggleCollapse,
    collapseThread,
    openCommentMenu,
    openProfile,
    startEditComment,
    composer,
    commentActions,
    ai,
    mod,
    thread,
    postActions,
    revealComment,
    focusComment,
  };
  const rowActions = useMemo<CommentRowActions>(
    () => ({
      toggle: (id) => latest.current.toggleCollapse(id),
      reply: (c) => latest.current.composer.startReply(c),
      vote: (c, next) => latest.current.commentActions.vote(c, next),
      swipe: (c, action) => {
        const l = latest.current;
        if (action === "upvote") l.commentActions.toggleVote(c, Vote.Up);
        else if (action === "downvote")
          l.commentActions.toggleVote(c, Vote.Down);
        else if (action === "save") l.commentActions.toggleSave(c);
        else if (action === "reply") l.composer.startReply(c);
        else if (action === "collapse") l.toggleCollapse(c.id);
        else if (action === "collapseThread") l.collapseThread(c);
      },
      openMenu: (c) => latest.current.openCommentMenu(c),
      collapseThread: (c) => latest.current.collapseThread(c),
      authorPress: (c) => latest.current.openProfile(c),
      authorLongPress: (c) => setTagTarget(c.author.handle),
      recover: (c) => latest.current.commentActions.recover(c),
      save: (c) => latest.current.commentActions.toggleSave(c),
      checkWriting: (c) => latest.current.ai.checkComment(c),
      revealAi: (c) => latest.current.ai.reveal(c),
      aiDetail: (c) => latest.current.ai.showDetail(c),
      edit: (c) => latest.current.startEditComment(c),
      remove: (c) => latest.current.commentActions.deleteComment(c),
      moderate: (c) => latest.current.mod.openCommentMod(c),
      report: (c) => latest.current.commentActions.report(c),
      loadMore: (c, ref, continuation = false) =>
        void latest.current.thread
          .loadMore(c, ref, continuation)
          .then((more) => {
            // A29: say what arrived and land on the first new reply (or, for
            // more of a level, the first new comment).
            const [one, many] = continuation
              ? ["comment", "comments"]
              : ["reply", "replies"];
            if (!more) {
              announce(`Couldn't load ${many}`);
              return;
            }
            // Deleted since, or from someone you blocked: the row goes, so
            // say why (the toast speaks too).
            if (!more.length) {
              toastInfo(`No more ${many}`);
              return;
            }
            announce(`Loaded ${spokenQuantity(more.length, one, many)}`);
            const first =
              (!continuation && more.find((m) => m.parentId === c.id)) ||
              more[0];
            if (first) latest.current.focusComment(first.id);
          }),
    }),
    [],
  );
  const headerActions = useMemo<PostHeaderActions>(
    () => ({
      openCommunity: () => pushCommunity(post.community),
      openAuthor: () =>
        navigation.navigate("Profile", {
          userId: post.author.id,
          source: post.source,
          handle: post.author.handle,
        }),
      tagAuthor: () => setTagTarget(post.author.handle),
      openImage: (images, index, placeholders, details) =>
        navigation.navigate("ImageViewer", {
          images,
          index,
          placeholders,
          ...details,
        }),
      checkPost: () => latest.current.ai.checkPost(),
      openCrosspost: (p) => navigation.push("Post", { post: p }),
      openDiscussions: () => {
        // It draws from the kept copy before this screen hears it's covered.
        onLeave.current();
        navigation.navigate("MergedDiscussion", {
          posts: [post, ...companions],
        });
      },
      vote: (next) => void latest.current.postActions.onVote(next),
      reply: () => latest.current.composer.startReply(),
      toggleSave: () => void latest.current.postActions.onToggleSave(),
      share: () => void latest.current.postActions.share(),
      openSite: () => latest.current.postActions.openInBrowser(),
      openHackerNews: () => {
        if (hnPost) navigation.push("Post", { post: hnPost });
      },
    }),
    [navigation, post, companions, pushCommunity, hnPost],
  );

  const showActionBar = settings.showCommentActionBar;
  const obscurePictures = obscuredUnder(shownPost, settings);
  const rowConfig = useMemo<CommentRowConfig>(
    () => ({
      allowDownvote,
      colorizeAuthor: settings.colorizeUsernames,
      colorfulRails: settings.colorfulThreadLines,
      showActionBar,
      showHumanChip: ai.aiPolicy.showHuman,
      swipeEnabled: true,
      swipeConfig: allowedSwipe(settings.commentSwipe, {
        vote: votable,
        save: savable,
        reply: !readOnly,
      }),
      edgeBackInset: embedded ? 0 : 32,
      canReply: !replyBlockedReason && !guest,
      canVote: votable && !archived,
      canModerate: mod.canModerate,
      canReport: commentActions.canReport,
      canRecover: commentActions.canRecover,
      canSave: !guest && savable,
      canEdit: editable,
      aiLensOn: ai.aiLensOn,
      me,
      account: guest ? null : adapter.account,
      obscurePictures,
    }),
    [
      allowDownvote,
      settings.colorizeUsernames,
      settings.colorfulThreadLines,
      showActionBar,
      ai.aiPolicy.showHuman,
      settings.commentSwipe,
      votable,
      savable,
      editable,
      readOnly,
      embedded,
      replyBlockedReason,
      guest,
      archived,
      mod.canModerate,
      commentActions.canReport,
      commentActions.canRecover,
      ai.aiLensOn,
      me,
      adapter.account,
      obscurePictures,
    ],
  );

  // Where a swipe back may start. JanusApp keeps it at the edge whenever the
  // comment swipes have a throw to the right; on Hacker News that throw may
  // do nothing, and then the drag is iOS's from anywhere (as useSwipeBack
  // does for a community whose rows don't swipe).
  const swipesRight = swipeSides(rowConfig.swipeConfig).right;
  useLayoutEffect(() => {
    if (!embedded)
      navigation.setOptions({ fullScreenGestureEnabled: !swipesRight });
  }, [navigation, embedded, swipesRight]);

  // --- Rows -------------------------------------------------------------------------
  const {
    votes,
    saved: savedMap,
    deletedIds,
    editedBodies,
    recovered,
  } = commentActions;
  const { verdicts, notes, revealed, aiPolicy } = ai;
  const { matchSet, currentMatchId } = search;
  const { commentIsNew, newUnder } = visit;
  const { loadingMore, failedMore } = thread;
  const removedComments = mod.removedComments;
  // Muted authors' comments fold into a tappable stub ("Muted by AI Lens —
  // show" for auto-mutes): muted, never silently removed. Re-derived when
  // the mute list or the auto-mute ledger changes.
  const autoMuteLedger = useAutoMuteSnapshot();
  const userMute = useUserMute();
  const filters = settings.filters;
  const account = rowConfig.account;
  const mutedOf = useCallback(
    (c: Comment): "user" | "ai-lens" | null => {
      void autoMuteLedger;
      if (!filters.mutedUsers.length) return null;
      if (isOwnAuthor(c.author, account)) return null;
      if (!isUserMuted(filters, c.author.id, c.author.handle)) return null;
      return autoMuteRecordFor(c.author.id, c.author.handle)
        ? "ai-lens"
        : "user";
    },
    [filters, account, autoMuteLedger],
  );
  const renderItem = useCallback(
    ({ item }: { item: ThreadRow }) => {
      const id = item.comment.id;
      if (item.pending)
        return (
          <PendingCommentRow
            row={item}
            colorfulRails={rowConfig.colorfulRails}
            onAsk={askPending}
          />
        );
      if (item.loadMore)
        return (
          <LoadMoreCell
            item={item}
            busy={loadingMore.has(loadMoreKey(item))}
            failed={failedMore.has(loadMoreKey(item))}
            colorfulRails={rowConfig.colorfulRails}
            actions={rowActions}
          />
        );
      const rec = recovered.get(id);
      const verdict = verdicts.get(id);
      const queuedVote = outboxV >= 0 ? queuedVoteFor(id) : null;
      const note = notes.get(id);
      return (
        <RenderGuard
          surface="thread"
          what="this comment"
          resetKey={item.comment}
        >
          <CommentRow
            item={item}
            actions={rowActions}
            config={rowConfig}
            voteState={withQueuedVote(
              { vote: item.comment.userVote, score: item.comment.score },
              votes.get(id),
              queuedVote,
            )}
            votePending={queuedVote !== null}
            saved={savedMap.get(id) ?? item.comment.saved}
            deleted={deletedIds.has(id)}
            bodyOverride={
              removedComments.has(id)
                ? "*[removed by a moderator]*"
                : editedBodies.get(id)?.text
            }
            recoveredText={rec?.text}
            recoveredReason={rec?.provenance.reason}
            isNew={commentIsNew(item.comment)}
            newReplies={item.repliesHidden ? newUnder.get(id) : undefined}
            searchHit={matchSet.has(id) || id === flashId}
            currentMatch={id === currentMatchId}
            tag={
              tagsVersion >= 0
                ? getUserTag(item.comment.author.handle)
                : undefined
            }
            muted={mutedOf(item.comment)}
            aiVerdict={verdict}
            aiTreatment={verdict ? treatmentFor(verdict, aiPolicy) : "label"}
            aiRevealed={revealed.has(id)}
            aiStatus={note && !note.chip ? note.text : undefined}
            aiChipNote={note?.chip ? note.text : undefined}
            a11yFocus={a11yFocus?.id === id ? a11yFocus.n : 0}
          />
        </RenderGuard>
      );
    },
    [
      loadingMore,
      failedMore,
      rowConfig,
      rowActions,
      recovered,
      verdicts,
      notes,
      votes,
      savedMap,
      deletedIds,
      removedComments,
      editedBodies,
      commentIsNew,
      newUnder,
      matchSet,
      flashId,
      currentMatchId,
      tagsVersion,
      aiPolicy,
      revealed,
      a11yFocus,
      outboxV,
      askPending,
      mutedOf,
    ],
  );

  const renderRow = useCallback(
    (row: { item: ThreadRow }) => (
      <FoldRow rowKey={rowKeyOf(row.item)} motion={fold}>
        {renderItem(row)}
      </FoldRow>
    ),
    [renderItem, fold],
  );

  // A5: find next/previous moves VoiceOver to the match (not while typing).
  const focusNextMatch = useRef(false);
  const { currentMatchId: matchId, gotoMatch } = search;
  useEffect(() => {
    if (!focusNextMatch.current || !matchId) return;
    focusNextMatch.current = false;
    focusComment(matchId);
  }, [matchId, focusComment]);
  const stepMatch = useCallback(
    (dir: 1 | -1) => {
      focusNextMatch.current = true;
      gotoMatch(dir);
    },
    [gotoMatch],
  );

  // --- Header / toolbar -----------------------------------------------------------
  const sortLabel =
    thread.commentSorts.find((s) => s.id === thread.commentSort)?.label ??
    thread.commentSort;
  const openSort = useCallback(() => {
    playHaptic("selection");
    setSortOpen(true);
  }, []);
  const { setLive } = thread;
  const toggleLive = useCallback(() => setLive((v) => !v), [setLive]);
  const { jumpToNextOf } = nav;
  const { newIndices } = visit;
  const jumpNew = useCallback(
    () => jumpToNextOf(newIndices),
    [jumpToNextOf, newIndices],
  );
  const bodyClampHeight = Math.round(windowHeight * 2.5);
  const authorTag =
    tagsVersion >= 0 ? getUserTag(post.author.handle) : undefined;

  const listHeader = (
    <View onLayout={(e) => nav.onHeaderLayout(e.nativeEvent.layout.height)}>
      <PostHeader
        post={shownPost}
        postBody={postActions.postBody}
        authorTag={authorTag}
        blurNsfw={blursNsfw(settings)}
        blurSpoilers={settings.blurSpoilers}
        locked={locked}
        pinned={mod.postPinned}
        vote={postActions.vote}
        votePending={postActions.votePending}
        score={postActions.score}
        saved={postActions.saved}
        allowDownvote={allowDownvote}
        canVote={votable && !archived}
        replyLocked={!!replyBlockedReason || closedByAge(post)}
        canSave={savable}
        aiLensOn={ai.aiLensOn}
        postAiVerdict={ai.postVerdict}
        companions={companions.length}
        hackerNewsComments={hnPost?.commentCount}
        readOnly={readOnly}
        bodyClampHeight={bodyClampHeight}
        actions={headerActions}
        titleRef={postTitleRef}
      />
      <CommentsToolbar
        commentCount={post.commentCount}
        newCount={visit.newCount}
        sortLabel={sortLabel}
        sortId={thread.commentSort}
        canSort={thread.commentSorts.length > 1}
        sortLoading={thread.sortLoading}
        live={thread.live}
        aiLens={ai.aiSummary}
        onJumpNew={jumpNew}
        onOpenSort={openSort}
        onToggleLive={toggleLive}
        onStopScan={ai.stopScan}
      />
    </View>
  );

  const headerButtons: HeaderAction[] = [
    {
      icon: "search",
      label: "Search comments",
      selected: search.open,
      onPress: search.toggleOpen,
    },
  ];
  if (thread.commentSorts.length > 1)
    headerButtons.push({
      icon: "swap-vertical",
      label: `Sort comments: ${sortLabel}`,
      onPress: openSort,
    });
  headerButtons.push({
    icon: "ellipsis-horizontal",
    label: "More",
    onPress: () => {
      playHaptic("selection");
      setPostMenuOpen(true);
    },
  });

  // --- Menus' items ----------------------------------------------------------------
  const menuItems = menuComment
    ? commentMenuItems(
        menuComment,
        {
          depth: menuComment.parentId ? 1 : 0,
          folded: thread.collapsed.has(menuComment.id),
          vote: effectiveVote(menuComment, votes).vote,
          saved: savedMap.get(menuComment.id) ?? menuComment.saved,
          allowDownvote,
          canVote:
            votable &&
            !archived &&
            !deletedIds.has(menuComment.id) &&
            !["[removed]", "[deleted]"].includes(
              menuComment.body.text?.trim() ?? "",
            ),
          canReply:
            rowConfig.canReply &&
            !readOnly &&
            !closedByAge(menuComment) &&
            !deletedIds.has(menuComment.id),
          canSave: !guest && savable,
          isOwn: isOwnAuthor(menuComment.author, adapter.account),
          authorMuted: userMute.isMuted(menuComment.author),
          canModerate: mod.canModerate,
          canReport: commentActions.canReport,
          site: readOnly ? sourceName(post.source) : undefined,
          editSite: editable ? undefined : sourceName(post.source),
          canCheckWriting:
            ai.aiLensOn &&
            !verdicts.has(menuComment.id) &&
            longEnoughToJudge(menuComment.body.text),
          hasText: !!commentActions.bodyOf(menuComment).trim(),
        },
        {
          vote: commentActions.vote,
          reply: composer.startReply,
          quote: (c) =>
            composer.startReply(
              c,
              `${quoteBlock(quotable(commentActions.bodyOf(c)))}\n\n`,
            ),
          save: commentActions.toggleSave,
          collapseThread,
          gotoParent: (c) => {
            if (c.parentId) revealComment(c.parentId, 0.1);
          },
          share: commentActions.share,
          openSite: (c) =>
            void openExternal(commentShareUrl(c), { linkHandling: "browser" }),
          copy: commentActions.copy,
          selectText: (c) =>
            setSelectText({
              text: selectable(commentActions.bodyOf(c)),
              replyTo: c,
            }),
          checkWriting: ai.checkComment,
          viewAuthor: openProfile,
          tagAuthor: (c) => setTagTarget(c.author.handle),
          muteAuthor: (c) => userMute.toggleMute(c.author),
          edit: startEditComment,
          remove: commentActions.deleteComment,
          moderate: mod.openCommentMod,
          report: commentActions.report,
        },
      )
    : [];

  const isOwnPost = isOwnAuthor(post.author, adapter.account);
  const clip = post.media.find((m) => m.kind === "video");
  const original = clip?.linkUrl;
  const postItems = postMenuItems(
    {
      queued: postActions.queued,
      live: thread.live,
      hasBody: !!postActions.postBody?.trim(),
      aiLensOn: ai.aiLensOn,
      aiScanning: !!ai.scanning,
      companions: companions.length,
      canReport: postActions.canReport,
      canModerate: mod.canModerate,
      isOwn: isOwnPost,
      original: original && hostname(original),
      silentCopy: clip?.isGif,
      author:
        post.author.username === "[deleted]" ? undefined : post.author.handle,
      authorMuted: userMute.isMuted(post.author),
    },
    {
      toggleReadLater: postActions.onToggleReadLater,
      share: () => void postActions.share(),
      copyLink: postActions.copyLink,
      openInBrowser: postActions.openInBrowser,
      selectText: () =>
        setSelectText({ text: selectable(postActions.postBody ?? "") }),
      toggleLive,
      scanThread: () => void ai.startThreadScan(),
      otherDiscussions: headerActions.openDiscussions,
      report: postActions.report,
      muteAuthor: () => userMute.toggleMute(post.author),
      moderate: mod.openPostMod,
      // W33: edit in the full compose screen (title/URL/NSFW/spoiler too).
      edit: () => navigation.navigate("Compose", { editPost: shownPost }),
      remove: postActions.deletePost,
      openOriginal: () => void openExternal(original!),
    },
  );

  const sortItems = thread.commentSorts.map((s) => ({
    label: s.label,
    icon: sortIcon(s.id),
    selected: s.id === thread.commentSort,
    onPress: () => thread.setCommentSort(s.id),
  }));

  // --- Empty / loading -------------------------------------------------------------
  const emptyView = thread.comments.loading ? (
    <ListSkeleton variant="row" count={6} />
  ) : thread.comments.error ? (
    <ErrorView
      error={thread.comments.error}
      onRetry={thread.comments.reload}
      sourceLabel={originName(post)}
    />
  ) : readOnly ? (
    <EmptyView
      {...(jobAd
        ? { title: "No comments", detail: "Job ads don't take comments." }
        : { title: "No comments yet", detail: "Pull down to check again." })}
      icon="chatbubbles-outline"
    />
  ) : locked ? (
    <EmptyView
      title="Comments are locked"
      detail={
        archived
          ? "This thread is archived."
          : "Moderators turned off new comments."
      }
      icon="lock-closed-outline"
    />
  ) : guest ? (
    <EmptyView
      title="No comments yet"
      detail="Sign in to start the conversation."
      icon="chatbubbles-outline"
      action={{
        label: "Sign in",
        onPress: () => requestLogin(post.source),
      }}
    />
  ) : (
    <EmptyView
      title="No comments yet"
      detail="Be the first to comment."
      icon="chatbubbles-outline"
      action={{
        label: "Write a comment",
        onPress: () => composer.startReply(),
      }}
    />
  );

  const getItemType = useCallback(
    (v: ThreadRow) => (v.pending ? "pending" : v.loadMore ? "more" : "comment"),
    [],
  );

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title={post.community.handle || "Post"}
        back={embedded ? false : () => navigation.goBack()}
        actions={headerButtons}
        testID="post-header"
      />
      {search.open ? (
        <ThreadSearchBar
          query={search.query}
          status={search.status}
          matchCount={search.matches.length}
          watched={search.watched}
          showBellHint={search.showBellHint}
          onChangeQuery={search.setQuery}
          onPrev={() => stepMatch(-1)}
          onNext={() => stepMatch(1)}
          onToggleWatch={search.toggleWatch}
          onClose={search.close}
        />
      ) : null}
      <ThreadBanners
        locked={locked}
        archived={archived}
        removedForMod={mod.canModerate && mod.postRemoved}
        offline={offline}
        packedAt={packed?.at || null}
        packedComments={packed?.comments}
        commentCount={post.commentCount}
        hasCachedComments={!!thread.comments.data}
        seriesPrompt={series.show}
        onFollowSeries={series.follow}
        onDismissSeries={series.dismiss}
      />
      <ConversationBar
        state={finding ? "finding" : alone ? "shown" : null}
        onShowThread={showFullThread}
      />
      <View style={styles.fill}>
        <FlashList
          // Swapping one for the other in place would have the list hunt for
          // the comment you were on and scroll to wherever it went.
          key={alone ? "conversation" : "thread"}
          ref={nav.listRef}
          data={rows}
          keyExtractor={rowKeyOf}
          getItemType={getItemType}
          extraData={renderRow}
          renderItem={renderRow}
          onCommitLayoutEffect={onListCommit}
          onViewableItemsChanged={onViewableRows}
          viewabilityConfig={nav.viewabilityConfig}
          onScroll={odometer.onScroll}
          scrollEventThrottle={odometer.scrollEventThrottle}
          onScrollBeginDrag={nav.onScrollBeginDrag}
          // Where you are in one conversation isn't your place in the thread.
          onScrollEndDrag={alone ? undefined : visit.persistScroll}
          onMomentumScrollEnd={alone ? undefined : visit.persistScroll}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={emptyView}
          refreshControl={
            <RefreshControl
              refreshing={thread.refreshing}
              onRefresh={thread.refresh}
              tintColor={t.colors.accentText}
            />
          }
          contentContainerStyle={{
            ...readable,
            paddingBottom: insets.bottom + 88,
          }}
        />
        <Reveal
          shown={nav.headerOffscreen && visit.newIndices.length > 0}
          slide={-12}
          style={styles.floatingNew}
        >
          <Chip
            label={`${visit.newCount} new`}
            trailingIcon="arrow-down"
            selected
            onPress={jumpNew}
            accessibilityLabel={`${visit.newCount} new comments. Jump to the next one`}
            testID="floating-new"
          />
        </Reveal>
      </View>
      {nav.rootIndices.length > 1 &&
      !composer.composer &&
      settings.jumpButton !== "hidden" ? (
        <JumpFab
          bottom={insets.bottom + 24}
          side={settings.jumpButton}
          onMove={moveJumpButton}
          onNext={() => nav.jumpRoot(1)}
          onPrev={() => nav.jumpRoot(-1)}
        />
      ) : null}
      <SelectTextModal
        visible={selectText !== null}
        text={selectText?.text ?? ""}
        onClose={() => setSelectText(null)}
        onQuote={
          replyBlockedReason ||
          readOnly ||
          closedByAge(selectText?.replyTo ?? post)
            ? undefined
            : (q) =>
                composer.startReply(selectText?.replyTo, `${quoteBlock(q)}\n\n`)
        }
      />
      {/* Stays mounted after closing (with the last handle) so the Sheet can
          play its slide-out; it renders nothing until first opened. */}
      {tagHandle ? (
        <UserTagEditor
          visible={tagTarget !== null}
          handle={tagHandle}
          current={getUserTag(tagHandle)}
          onSave={(tag) => saveTag(tagHandle, tag)}
          onClose={() => setTagTarget(null)}
        />
      ) : null}
      <ModActionSheet
        visible={mod.sheet !== null}
        title={mod.sheetTitle}
        items={mod.sheet ?? []}
        onSelect={mod.onSelect}
        onClose={mod.closeSheet}
      />
      <ActionSheet
        visible={menuComment !== null}
        title={menuComment ? `Comment by ${menuComment.author.handle}` : ""}
        items={menuItems}
        onClose={() => setMenuComment(null)}
      />
      <ActionSheet
        visible={postMenuOpen}
        items={postItems}
        onClose={() => setPostMenuOpen(false)}
      />
      <ActionSheet
        visible={sortOpen}
        title="Sort comments"
        items={sortItems}
        onClose={() => setSortOpen(false)}
      />
      <LinkMenuHost />
      {composer.composer ? (
        <CommentComposer
          contextLabel={composer.composer.label}
          submitting={composer.submitting}
          initialText={composer.composer.initial}
          submitLabel={composer.composer.mode === "edit" ? "Save" : "Post"}
          source={post.source}
          customEmojis={customEmojis.data ?? undefined}
          popularEmoji={popularEmojiFor(adapter.instance)}
          emojiInstance={adapter.instance}
          onSubmit={composer.submit}
          onCancel={composer.cancel}
          mode={composer.composer.mode}
          draftKey={composer.composer.draftKey}
          identity={adapter.account}
          limit={adapter.capabilities.limits?.comment}
          parent={
            composer.composer.parent
              ? {
                  author: composer.composer.parent.author.handle,
                  markdown: commentActions.bodyOf(composer.composer.parent),
                  obscurePictures,
                }
              : undefined
          }
          error={composer.error?.message}
          canRetry={composer.error?.retryable}
          errorAction={composer.errorAction}
          onUploadImage={
            post.source === "lemmy"
              ? (file) => adapter.uploadImage(file).then((r) => r.url)
              : undefined
          }
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  floatingNew: {
    position: "absolute",
    top: 8,
    left: 0,
    right: 0,
    alignItems: "center",
  },
});

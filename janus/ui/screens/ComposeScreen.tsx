import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Keyboard,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  KeyboardAwareScrollView,
  KeyboardStickyView,
} from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NavigationContext, usePreventRemove } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useRedditSwitch } from "../useRedditSwitch";
import { useTheme } from "../theme";
import { CommunityPicker } from "../components/CommunityPicker";
import {
  stripUploadPlaceholders,
  useMarkdownEditor,
} from "../components/MarkdownInput";
import { MARKDOWN_TOOLBAR_MIN_HEIGHT } from "../components/MarkdownToolbar";
import { IdentityPill, identityLabel } from "../components/IdentityPill";
import { CharCounter, overLimit } from "../components/CharCounter";
import { JText } from "../components/JText";
import { Button } from "../components/Button";
import { SegmentedControl } from "../components/SegmentedControl";
import { ListGroup } from "../components/ListGroup";
import { ListRow } from "../components/ListRow";
import { Banner } from "../components/Banner";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { Sheet } from "../components/Sheet";
import { showToast } from "../components/Toast";
import { popularEmojiFor } from "../emojiPopular";
import { writeErrorInfo, type WriteErrorInfo } from "../writeErrors";
import { isScreenReaderOn, useAnnounce } from "../a11y";
import {
  draftKeys,
  getPostDraft,
  isEmptyPost,
  listPostDrafts,
  peekCommentDraft,
  postDraftSlot,
  savePostDraft,
  clearPostDraft,
  writeCommentDraft,
  type PostDraft,
} from "../../app/drafts";
import { pickLibraryImages } from "../imagePicker";
import { ComposeImages } from "./compose/ComposeImages";
import { ComposeLink } from "./compose/ComposeLink";
import {
  bodyWithImages,
  draftImages,
  imagesFromDraft,
} from "./compose/imageList";
import { FlairSheet } from "./compose/FlairSheet";
import { BODY_BUSY, postProblem, webAddress } from "./compose/postCheck";
import { useComposeImages } from "./compose/useComposeImages";
import { useFlair, useRequirements } from "./compose/useFlair";
import { emitPostEdited } from "../postEdits";
import { bumpUsage } from "../../app/usageStats";
import { track, trackError } from "../../app/analytics";
import {
  loadCommunityRules,
  loadExtras,
  peekCommunityRules,
  peekExtras,
  resolvedCommunitySpec,
} from "../../app/communityExtras";
import type {
  Community,
  CommunityRule,
  CustomEmoji,
  Post,
} from "../../core/model";
import type { SourceKind } from "../../core/ids";
import {
  SubmissionPendingError,
  type EditPostInput,
  type PostOmission,
  type SourceAdapter,
  type SubmitKind,
} from "../../core/adapter";

type Props = NativeStackScreenProps<RootStackParamList, "Compose">;

/** The account a post goes out through, and the community as THAT account sees it. */
interface Writer {
  adapter: SourceAdapter;
  community: Community;
}

function draftCommunityId(d: PostDraft): string | undefined {
  return d.community?.id ?? d.communityId;
}

/** The URL a post links/points to (what a Lemmy edit would change). */
export function postLinkUrl(p: Post): string {
  if (p.externalLink) return p.externalLink;
  const m = p.media[0];
  return m?.hlsUrl ?? m?.url ?? "";
}

/** The markdown a post's body edit starts from. */
function postMarkdown(p: Post): string {
  return p.body.markdown ?? p.body.text ?? "";
}

/**
 * Whether a post has editable body text: Lemmy posts always do; on Reddit, a
 * text post, and any other that was posted with a body.
 */
export function postBodyEditable(p: Post): boolean {
  if (p.source !== "reddit") return true;
  return !!postMarkdown(p).trim() || (!p.externalLink && p.media.length === 0);
}

/**
 * The fields an edit actually changes (W33), or null when nothing did. Title
 * and URL only where the source allows editing them.
 */
export function postEditChanges(
  original: Post,
  next: {
    title: string;
    body: string;
    url: string;
    nsfw: boolean;
    spoiler: boolean;
  },
  caps: {
    title: boolean;
    url: boolean;
    body: boolean;
    spoiler: boolean;
  },
): EditPostInput | null {
  const input: EditPostInput = { id: original.id };
  let changed = false;
  if (caps.title && next.title.trim() !== original.title.trim()) {
    input.title = next.title.trim();
    changed = true;
  }
  if (caps.body && next.body !== postMarkdown(original)) {
    input.markdown = next.body;
    changed = true;
  }
  if (caps.url && next.url.trim() !== postLinkUrl(original)) {
    input.url = next.url.trim();
    changed = true;
  }
  if (next.nsfw !== original.isNSFW) {
    input.nsfw = next.nsfw;
    changed = true;
  }
  if (caps.spoiler && next.spoiler !== original.isSpoiler) {
    input.spoiler = next.spoiler;
    changed = true;
  }
  return changed ? input : null;
}

/**
 * Blocks leaving with unsent text (W11). Its own component so the screen still
 * renders outside a navigator (unit tests): `usePreventRemove` needs one, and
 * on native-stack it also blocks the iOS modal swipe-down.
 */
function PreventRemoveGuard({
  prevent,
  onAttempt,
}: {
  prevent: boolean;
  onAttempt: (action: unknown) => void;
}) {
  usePreventRemove(prevent, ({ data }) => onAttempt(data.action));
  return null;
}

export function ComposeScreen({ route, navigation }: Props) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const {
    adapters,
    adapterForEntity,
    manager,
    accountVersion,
    feedScope,
    requestLogin,
    redditAccounts,
  } = useAdapters();
  const { switchTo: switchRedditTo } = useRedditSwitch((message, expired) =>
    Alert.alert(
      "Couldn't switch account",
      message,
      expired
        ? [
            { text: "Cancel", style: "cancel" },
            { text: "Sign in", onPress: () => leaveToSignIn("reddit") },
          ]
        : undefined,
    ),
  );
  const inNavigator = useContext(NavigationContext) != null;
  /**
   * W33: edit mode — the post being edited (no drafts, no community switch).
   * Kept from the start: new params must never turn an open edit into a new
   * post holding the old one's text.
   */
  const [editPost] = useState(() => route.params?.editPost ?? null);
  const editing = editPost !== null;
  const preset = editing ? null : (route.params?.presetCommunity ?? null);
  // Shared into Janus: a link becomes a Link post, text the body.
  const shared = editing ? null : (route.params?.shared ?? null);

  const [community, setCommunity] = useState<Community | null>(preset);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [kind, setKind] = useState<SubmitKind>(shared?.url ? "link" : "self");
  const [title, setTitle] = useState(editPost?.title ?? shared?.title ?? "");
  /** An edit of this post's text that never got saved, from last time. */
  const editKey = editPost ? draftKeys.edit(editPost.id) : null;
  const [unsavedEdit] = useState(() => {
    const kept = editKey ? peekCommentDraft(editKey) : undefined;
    return kept !== undefined && kept !== postMarkdown(editPost!)
      ? kept
      : undefined;
  });
  const [bodyText, setBodyText] = useState(
    unsavedEdit ?? (editPost ? postMarkdown(editPost) : (shared?.text ?? "")),
  );
  const [url, setUrl] = useState(
    editPost ? postLinkUrl(editPost) : (shared?.url ?? ""),
  );
  const [nsfw, setNsfw] = useState(editPost?.isNSFW ?? false);
  const [spoiler, setSpoiler] = useState(editPost?.isSpoiler ?? false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<WriteErrorInfo & { retry?: () => void }>();
  /** Post was pressed on something the community doesn't take. */
  const [asked, setAsked] = useState(false);
  const [emojis, setEmojis] = useState<CustomEmoji[]>([]);
  const [flairOpen, setFlairOpen] = useState(false);
  const [draftRestored, setDraftRestored] = useState(unsavedEdit !== undefined);
  /** A saved draft for a DIFFERENT community than the preset (W10). */
  const [otherDraft, setOtherDraft] = useState<PostDraft | null>(null);
  const [bodyFocused, setBodyFocused] = useState(false);
  const [leaveAction, setLeaveAction] = useState<unknown>(null);
  /** Whose text the "Discard this draft?" sheet is about. */
  const [discarding, setDiscarding] = useState<"mine" | "other" | null>(null);
  const [accountSheet, setAccountSheet] = useState(false);
  const [rules, setRules] = useState<CommunityRule[] | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const postedRef = useRef(false);
  const titleRef = useRef<TextInput>(null);
  const linkRef = useRef<TextInput>(null);

  // --- Who posts (W2/W6) ------------------------------------------------------
  // Always the account that OWNS the community: Lemmy ids only mean something
  // on their own instance. If that owner is a guest, another signed-in Lemmy
  // account can post by resolving the community through its own instance.
  const owner = useMemo(
    () => (community ? adapterForEntity(community) : null),
    // accountVersion: re-derive after a login/logout.
    [community, adapterForEntity, accountVersion],
  );
  const eligible = useMemo<SourceAdapter[]>(() => {
    if (!community || !owner) return [];
    const signedIn = owner.account.isGuest ? [] : [owner];
    if (community.source === "lemmy")
      for (const a of manager.signedInAdapters())
        if (a.source === "lemmy" && a !== owner) signedIn.push(a);
    return signedIn;
  }, [community, owner, manager, accountVersion]);

  const [writer, setWriter] = useState<Writer | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string>();

  // Only the LATEST choice may land: a slow remote resolution for community A
  // (or account X) must not overwrite the writer for B (or Y) picked since —
  // or the post would go to A while the UI shows B.
  const writerRequest = useRef(0);
  /** The account last chosen (by default or by the user) for `writerFor`. */
  const chosenRef = useRef<SourceAdapter | null>(null);
  const chooseWriter = useCallback(
    async (adapter: SourceAdapter, c: Community) => {
      const req = ++writerRequest.current;
      chosenRef.current = adapter;
      setResolveError(undefined);
      if (adapter.instance.toLowerCase() === c.instance.toLowerCase()) {
        setResolving(false);
        setWriter({ adapter, community: c });
        return;
      }
      // Resolving a remote community is two round-trips; the result (the
      // community as this instance knows it) is cached per instance.
      const spec = resolvedCommunitySpec(adapter.instance, c.dedupKey);
      const resolveRemote = async () => {
        const r = await adapter.resolveRemoteUrl(c.dedupKey);
        if (r.kind !== "community") throw new Error("not a community");
        return adapter.getCommunity(r.id);
      };
      const known = peekExtras(spec);
      if (known) {
        setResolving(false);
        setWriter({ adapter, community: known.value });
        if (!known.fresh) void loadExtras(spec, resolveRemote).catch(() => {});
        return;
      }
      setWriter(null);
      setResolving(true);
      try {
        const resolved = await loadExtras(spec, resolveRemote);
        if (req !== writerRequest.current) return;
        setWriter({ adapter, community: resolved });
      } catch {
        if (req !== writerRequest.current) return;
        setResolveError(
          `Couldn't find ${c.handle} from ${adapter.instance} — try another account`,
        );
      } finally {
        if (req === writerRequest.current) setResolving(false);
      }
    },
    [],
  );

  const writerFor = useRef<string | null>(null);
  useEffect(() => {
    const chosen = chosenRef.current;
    // An account-list refresh (accountVersion) re-derives `eligible`; keep
    // the account the user chose if it can still post here.
    if (community && writerFor.current === community.id && chosen) {
      const same = eligible.find(
        (a) => a === chosen || a.account.id === chosen.account.id,
      );
      if (same === chosen) return;
      if (same) {
        void chooseWriter(same, community); // same account, new adapter
        return;
      }
    }
    writerFor.current = community?.id ?? null;
    chosenRef.current = null;
    writerRequest.current++; // drop any in-flight resolution
    setWriter(null);
    setResolving(false);
    setResolveError(undefined);
    if (!community || eligible.length === 0) return;
    void chooseWriter(eligible[0], community);
  }, [community, eligible, chooseWriter]);

  // The adapter every read/write goes through: the writer once chosen, else
  // the owner (reads like flairs work for guests too).
  // W33: an edit always goes through the account that OWNS the post.
  const editAdapter = useMemo(() => {
    if (!editPost) return null;
    try {
      return adapterForEntity(editPost);
    } catch {
      return adapters[editPost.source] ?? null;
    }
  }, [editPost, adapterForEntity, adapters, accountVersion]);
  const active: SourceAdapter | null = editing
    ? editAdapter
    : (writer?.adapter ?? owner);
  const target: Community | null = writer?.community ?? community;
  const limits = active?.capabilities.limits;
  const noAccount = !!community && eligible.length === 0;
  /**
   * Posting to Reddit as ANOTHER of your Reddit accounts. Only the active
   * one can post (one shared cookie jar), so these are offered as an explicit
   * "Switch to u/x" — a global switch, confirmed first — rather than a
   * per-post identity that would need a hidden session swap mid-submit.
   */
  const otherReddit =
    community?.source === "reddit" && !editing
      ? redditAccounts.filter((r) => !r.active && !r.needsSignIn)
      : [];
  const canChooseAccount = eligible.length > 1 || otherReddit.length > 0;
  const confirmRedditSwitch = (username: string) =>
    Alert.alert(
      `Post as u/${username}?`,
      `Janus will switch to u/${username} everywhere — feeds, inbox and votes — not just for this post. Your draft stays.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Switch", onPress: () => void switchRedditTo(username) },
      ],
    );
  // iOS ignores role="alert": speak each error / upload state as it appears (A2).
  useAnnounce(resolveError);
  const where = community
    ? community.source === "reddit"
      ? "Reddit"
      : community.instance
    : "";
  useAnnounce(noAccount ? `No signed-in account on ${where}` : null);
  // --- Pictures (W14) -----------------------------------------------------------
  const pics = useComposeImages({
    host: writer?.adapter ?? null,
    hostFor: (source, instance) => {
      try {
        return adapterForEntity({ source, instance });
      } catch {
        return null; // no adapter for that instance any more
      }
    },
  });
  const { images } = pics;

  // --- What the community asks (flair, body, pictures) --------------------------
  const flair = useFlair(editing ? null : active, target?.id);
  const asks = useRequirements(editing ? null : active, target?.id);

  // --- Drafts (W10) -----------------------------------------------------------
  // The draft slot this composer's content lives in (W10 / review #7: one
  // draft per community). Restoring/opening a draft adopts its slot; changing
  // community MOVES the content (the old slot is cleared on the next save).
  const slotRef = useRef<string | null>(null);
  // Typed before the async restore finished: never overwrite that text.
  // Shared content counts as typed (a saved draft is offered instead).
  const touchedRef = useRef(shared != null);
  const applyDraft = (d: PostDraft) => {
    slotRef.current = postDraftSlot(d.community?.id ?? d.communityId);
    if (d.community) setCommunity(d.community);
    setTitle(d.title ?? "");
    setBodyText(d.body ?? "");
    setKind(d.kind ?? "self");
    // An old image draft kept its picture's address where the link goes.
    setUrl(d.kind === "image" && !d.images ? "" : (d.url ?? ""));
    pics.restore(imagesFromDraft(d));
    setNsfw(!!d.nsfw);
    setSpoiler(!!d.spoiler);
    flair.choose(draftCommunityId(d), d.flairId);
    setDraftRestored(true);
  };
  const [restoreDone, setRestoreDone] = useState(false);
  const didRestore = useRef(false);
  useEffect(() => {
    if (didRestore.current) return;
    didRestore.current = true;
    // W33: an edit never reads or writes post drafts — it must not clobber
    // (or be clobbered by) the create-post draft. It has its own (editKey).
    if (editing) return;
    void (async () => {
      // Only restore into the community it was written for: a draft for r/A
      // must not appear in a composer opened from c/B — that one is offered.
      const own = preset ? await getPostDraft(preset.id) : await getPostDraft();
      if (own && !touchedRef.current) {
        applyDraft(own);
        return;
      }
      // Typed already (own draft parked), or the newest draft elsewhere.
      const other =
        own ??
        (preset
          ? (await listPostDrafts()).find(
              (d) => postDraftSlot(draftCommunityId(d)) !== preset.id,
            )
          : undefined);
      if (other) setOtherDraft(other);
    })().finally(() => setRestoreDone(true));
  }, []);
  // Straight to the title when there's nothing to choose or read first.
  // VoiceOver starts at the top instead, where it says where this goes.
  useEffect(() => {
    if (!restoreDone || editing || !preset || title || isScreenReaderOn())
      return;
    titleRef.current?.focus();
  }, [restoreDone]);

  const draftSnapshot = (): PostDraft => ({
    community: community ?? undefined,
    communityId: community?.id,
    title,
    body: stripUploadPlaceholders(bodyText),
    kind,
    url,
    // Even when there are none: a draft without the list is an old one, whose
    // `url` was its picture (imagesFromDraft).
    images: draftImages(images),
    nsfw,
    spoiler: spoiler || undefined,
    flairId: flair.id,
    ts: Date.now(),
  });
  /** This composer's slot now (its community's). */
  const currentSlot = postDraftSlot(community?.id);
  const parkedSlot = otherDraft
    ? postDraftSlot(draftCommunityId(otherDraft))
    : null;
  /** Clear this composer's draft (its current slot and any it moved from). */
  const clearOwnDraft = async () => {
    if (editKey) {
      writeCommentDraft(editKey, "");
      return;
    }
    const prev = slotRef.current;
    if (prev !== null && prev !== currentSlot && prev !== parkedSlot)
      await clearPostDraft(prev);
    if (currentSlot !== parkedSlot) await clearPostDraft(currentSlot);
  };
  /** Save into the current community's slot, moving it from the old one. */
  const saveDraftNow = async () => {
    if (editKey) {
      const changed = bodyText !== postMarkdown(editPost!);
      writeCommentDraft(
        editKey,
        changed ? stripUploadPlaceholders(bodyText) : "",
      );
      return;
    }
    const prev = slotRef.current;
    slotRef.current = currentSlot;
    if (prev !== null && prev !== currentSlot && prev !== parkedSlot)
      await clearPostDraft(prev);
    await savePostDraft(draftSnapshot());
  };

  // Auto-save — only once the restore finished, so an empty first render can
  // never clear a draft that hasn't been read yet. Each community has its own
  // slot, so this never touches another community's draft; a parked draft in
  // THIS community's slot is left alone until the banner is dealt with.
  /** Saves what the timer below still owes, now. */
  const owedSave = useRef<(() => void) | null>(null);
  useEffect(() => {
    owedSave.current = null;
    if (postedRef.current) return;
    if (!editing && (!restoreDone || parkedSlot === currentSlot)) return;
    const save = () => {
      owedSave.current = null;
      if (!postedRef.current) void saveDraftNow();
    };
    owedSave.current = save;
    const id = setTimeout(save, 600);
    return () => clearTimeout(id);
  }, [
    restoreDone,
    parkedSlot,
    community,
    title,
    bodyText,
    kind,
    url,
    images,
    nsfw,
    spoiler,
    flair.id,
  ]);
  // The last words typed don't wait for the timer when the app goes away (iOS
  // may end it there) or the screen does.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") owedSave.current?.();
    });
    return () => {
      sub.remove();
      owedSave.current?.();
    };
  }, []);

  // --- Community data (rules, emoji) ------------------------------------------
  useEffect(() => {
    let alive = true;
    // Rules: whatever's cached now; warm the cache so the sheet opens filled.
    setRules(
      target && active?.capabilities.supportsRules
        ? (peekCommunityRules(target.id)?.value ?? null)
        : null,
    );
    if (
      target &&
      active?.getCommunityRules &&
      active.capabilities.supportsRules
    )
      void loadCommunityRules(active, target.id, {
        onRefresh: (r) => alive && setRules(r),
      })
        .then((r) => alive && setRules(r))
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [target, active]);

  useEffect(() => {
    let alive = true;
    if (active?.getCustomEmojis) {
      active
        .getCustomEmojis()
        .then((e) => alive && setEmojis(e))
        .catch(() => alive && setEmojis([]));
    } else setEmojis([]);
    return () => {
      alive = false;
    };
  }, [active]);

  const canShowRules =
    !!target &&
    !!active?.getCommunityRules &&
    active.capabilities.supportsRules;
  const openRules = async () => {
    setRulesOpen(true);
    if (rules || !target || !active?.getCommunityRules) return;
    try {
      setRules(await loadCommunityRules(active, target.id));
    } catch {
      setRules([]);
    }
  };

  const canUpload = !!active?.capabilities.supportsImageUpload;
  const several = active?.capabilities.multipleImages;
  // Before there's a community, whatever the picker brings: it's checked
  // against the community's own limit once one is chosen.
  const maxImages = !active ? 20 : (asks?.maxImages ?? several?.max ?? 1);
  const addImages = async () => {
    const room = maxImages - images.length;
    if (room <= 0) return;
    touchedRef.current = true;
    try {
      pics.add(await pickLibraryImages(room));
    } catch {
      setError(localError("Couldn't open your photo library."));
    }
  };

  // --- Submit (W2/W4/W9/W13/W15) ------------------------------------------------
  const isReddit = (editPost?.source ?? community?.source) === "reddit";
  const caps = active?.capabilities;
  const canSpoiler = !!caps?.supportsSpoilers && (editing || !!community);
  // W33: what this source lets an author change.
  const editCaps = {
    title: !!caps?.postEdit?.title,
    url: !!caps?.postEdit?.url,
    body: editPost ? postBodyEditable(editPost) : false,
    spoiler: canSpoiler,
  };
  // A community that takes no text has nowhere to type it, unless there is
  // some already: that has to be seen to be removed.
  const noBody = !editing && asks?.body === "not_allowed";
  const bodyAllowed = editing
    ? editCaps.body
    : !noBody || !!bodyText || bodyFocused;
  // Lemmy: the post holds its first picture, the others go under its text.
  const outBody =
    kind === "image" && several?.as === "body"
      ? bodyWithImages(bodyText, images.slice(1))
      : bodyText;
  // An image still going up into the text, which has a placeholder for it.
  const bodyBusy = stripUploadPlaceholders(bodyText) !== bodyText;
  const problem = editing
    ? null
    : postProblem({
        community: community?.handle,
        kind,
        title,
        body: outBody,
        link: url,
        images,
        maxImages,
        bodyBusy,
        limits,
        asks,
        flair: { id: flair.id, count: flair.choices.length },
      });
  const edits = editPost
    ? postEditChanges(
        editPost,
        {
          title,
          body: bodyText,
          url: webAddress(url) ?? url,
          nsfw,
          spoiler,
        },
        editCaps,
      )
    : null;
  const canSubmit = editing
    ? !!active &&
      !!edits &&
      !bodyBusy &&
      title.trim().length > 0 &&
      (!editCaps.url || !url.trim() || !!webAddress(url)) &&
      !overLimit(title, limits?.title) &&
      !overLimit(bodyText, limits?.postBody) &&
      !submitting
    : !!writer && !resolving && !problem?.unfinished && !submitting;

  /** Why the button is off, said under it. */
  const why = editing
    ? bodyBusy
      ? BODY_BUSY
      : undefined
    : problem?.unfinished
      ? problem.message
      : undefined;

  /** W33: save an edit through the owning adapter, then go back. */
  const saveEdit = async () => {
    if (!editPost || !active || !edits || !canSubmit) return;
    setSubmitting(true);
    setError(undefined);
    const saved = (updated: Post, message: string) => {
      postedRef.current = true;
      void clearOwnDraft();
      emitPostEdited(updated);
      track("post_edited", { source: editPost.source });
      showToast({
        message,
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
      navigation.goBack();
    };
    try {
      let updated: Post;
      if (active.editPost) updated = await active.editPost(edits);
      else {
        // Body-only fallback for adapters without editPost.
        const r = await active.editContent(editPost.id, bodyText);
        updated =
          "title" in r
            ? r
            : { ...editPost, body: { markdown: bodyText, text: bodyText } };
      }
      saved(updated, "Post updated");
    } catch (e) {
      if (e instanceof SubmissionPendingError) {
        // It was saved, only not read back: what was typed stands in for it.
        const { title: newTitle, markdown } = edits;
        saved(
          {
            ...editPost,
            title: newTitle ?? editPost.title,
            body:
              markdown === undefined
                ? editPost.body
                : {
                    markdown,
                    text:
                      active.redrawBody?.(markdown, [editPost.body]) ??
                      markdown,
                  },
            isNSFW: edits.nsfw ?? editPost.isNSFW,
            isSpoiler: edits.spoiler ?? editPost.isSpoiler,
          },
          e.message,
        );
        return;
      }
      trackError("submit", e);
      setError(
        writeErrorInfo(e, {
          source: active.source,
          instance: active.instance,
          action: "edit",
        }),
      );
      setSubmitting(false);
    }
  };

  const submit = async () => {
    if (editing) return saveEdit();
    if (!writer || !canSubmit) return;
    if (problem) {
      // Finished, but not what the community takes: say so, and go there.
      setAsked(true);
      if (problem.about === "flair") {
        Keyboard.dismiss();
        setFlairOpen(true);
      }
      return;
    }
    const { adapter, community: dest } = writer;
    setSubmitting(true);
    setError(undefined);
    const finish = () => {
      postedRef.current = true;
      void clearOwnDraft();
      void bumpUsage("postsCreated", Date.now());
      track("post_created", { source: dest.source, kind, nsfw });
    };
    const lost: PostOmission[] = [];
    try {
      const first = images[0];
      const post = await adapter.submitPost({
        communityId: dest.id,
        title: title.trim(),
        kind,
        markdown: outBody.trim() ? outBody : undefined,
        url:
          kind === "link"
            ? webAddress(url)
            : kind === "image"
              ? first?.upload?.url
              : undefined,
        nsfw,
        spoiler: canSpoiler && spoiler ? true : undefined,
        altText:
          kind === "image" && caps?.supportsImageAltText
            ? first?.text
            : undefined,
        gallery:
          kind === "image" && several?.as === "gallery" && images.length > 1
            ? images.map((i) => ({
                url: i.upload!.url,
                mediaId: i.upload!.mediaId,
                caption: i.text,
              }))
            : undefined,
        flairId: flair.id,
        onOmitted: (what) => lost.push(what),
      });
      finish();
      // Uploaded but not used (switched to Text/Link): nothing links to them.
      if (kind !== "image") pics.removeAll();
      navigation.replace("Post", { post });
      if (lost.includes("body")) {
        // The words outlive the post they were left out of: they're the
        // start of its first comment.
        writeCommentDraft(draftKeys.reply(post.id), outBody);
        showToast({
          message:
            "Posted, but Reddit left your text out. It's saved as a comment to add.",
          icon: "alert-circle-outline",
          tone: "warning",
          durationMs: 8000,
        });
      } else if (lost.includes("captions"))
        showToast({
          message: "Posted, but Reddit left the captions out.",
          icon: "alert-circle-outline",
          tone: "warning",
          durationMs: 6000,
        });
    } catch (e) {
      if (e instanceof SubmissionPendingError) {
        // W4: it WAS posted — never invite a duplicate retry.
        finish();
        showToast({ message: e.message, icon: "time-outline" });
        navigation.goBack();
        return;
      }
      trackError("submit", e);
      setError(
        writeErrorInfo(e, {
          source: adapter.source,
          instance: adapter.instance,
          action: "post",
        }),
      );
      setSubmitting(false);
    }
  };

  // --- Header (W11) -------------------------------------------------------------
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useLayoutEffect(() => {
    navigation.setOptions?.({
      ...(editing ? { title: "Edit post" } : null),
      headerLeft: () => (
        <Button
          title="Cancel"
          variant="ghost"
          size="sm"
          accessibilityLabel="Cancel"
          onPress={() => navigation.goBack()}
        />
      ),
      headerRight: () => (
        <Button
          title={editing ? "Save" : "Post"}
          // iOS 26 draws a glass capsule around a bar button: a filled
          // button inside it read as two buttons.
          variant="ghost"
          size="sm"
          accessibilityLabel={editing ? "Save" : "Post"}
          loading={submitting}
          disabled={!canSubmit}
          onPress={() => void submitRef.current()}
        />
      ),
    });
  }, [navigation, submitting, canSubmit, editing]);

  const dirty = editing
    ? !!edits
    : !!title.trim() || !!bodyText.trim() || !!url.trim() || images.length > 0;
  const leaveItems: ActionItem[] = editing
    ? [
        {
          label: "Discard changes",
          icon: "trash-outline",
          destructive: true,
          onPress: () => {
            postedRef.current = true; // stop the autosave
            void clearOwnDraft().then(() => leave());
          },
        },
        { label: "Keep editing", icon: "create-outline", onPress: () => {} },
      ]
    : [
        {
          label: "Save draft",
          icon: "document-text-outline",
          subtitle:
            parkedSlot === currentSlot
              ? "Replaces the unsent draft you had here"
              : undefined,
          onPress: () => {
            void saveDraftNow().then(() => leave());
          },
        },
        {
          label: "Discard",
          icon: "trash-outline",
          destructive: true,
          onPress: () => {
            postedRef.current = true; // stop the autosave
            pics.removeAll();
            void clearOwnDraft().then(() => leave());
          },
        },
        { label: "Keep editing", icon: "create-outline", onPress: () => {} },
      ];
  const leave = () => {
    const action = leaveAction;
    setLeaveAction(null);
    postedRef.current = true;
    if (action)
      (navigation as unknown as { dispatch: (a: unknown) => void }).dispatch(
        action,
      );
    else navigation.goBack();
  };
  /**
   * The login opens in the app's root (LoginHost), which this sheet covers:
   * it has to close first. What's written stays behind as a draft.
   */
  const leaveToSignIn = (source: SourceKind, instance?: string) => {
    const go = async () => {
      if (dirty) await saveDraftNow();
      else owedSave.current?.();
      postedRef.current = true; // it's saved: nothing to ask on the way out
      navigation.goBack();
      requestLogin(source, instance);
    };
    if (!dirty || parkedSlot !== currentSlot) return void go();
    Alert.alert(
      "Save this as a draft?",
      "Signing in closes this post. Saving it replaces the unsent draft you had here.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Save and sign in", onPress: () => void go() },
      ],
    );
  };

  // --- Body editor (W9/W12) -----------------------------------------------------
  const editor = useMarkdownEditor({
    value: bodyText,
    onChangeValue: (v) => {
      touchedRef.current = true;
      setBodyText(v);
    },
    placeholder:
      !editing && asks?.body === "required" && kind === "self"
        ? "Text (required)"
        : "Text (optional)",
    accessibilityLabel: "Post body",
    source: community?.source,
    customEmojis: emojis,
    popularEmoji: active ? popularEmojiFor(active.instance) : [],
    emojiInstance: active?.instance,
    minHeight: 140,
    maxHeight: 360,
    editable: !submitting,
    limit: limits?.postBody,
    mentionAdapter: active,
    // Pictures inside the text: Lemmy servers host them. A Reddit body can't
    // link to an upload of its own.
    onUploadImage:
      active?.source === "lemmy" && canUpload && !active.account.isGuest
        ? (file) => active.uploadImage(file).then((r) => r.url)
        : undefined,
    onUploadError: (e, retry) =>
      setError({
        ...writeErrorInfo(e, {
          source: active?.source,
          instance: active?.instance,
          action: "upload",
        }),
        retry,
      }),
    onFocus: () => setBodyFocused(true),
    onBlur: () => setBodyFocused(false),
  });
  // Keyboard (W8/W12): the form is a KeyboardAwareScrollView — it insets
  // itself by the keyboard and scrolls the CARET (not just the field) into
  // view as you type, frame-synced with the keyboard. The toolbar OVERLAYS the
  // bottom in a KeyboardStickyView riding the keyboard; the content gets the
  // toolbar's height as padding, and the caret is kept above it via
  // `bottomOffset`. With the keyboard down (Preview), the bar sits above the
  // home indicator.
  const showToolbar = bodyAllowed && (bodyFocused || editor.previewing);
  // Seeded with the bar's known minimum: on the FIRST body focus the caret
  // is scrolled into view before the toolbar's onLayout has run, and a 0
  // there leaves the caret under the bar until the next selection change.
  const [toolbarHeight, setToolbarHeight] = useState(
    MARKDOWN_TOOLBAR_MIN_HEIGHT,
  );
  const toolbarSpace = showToolbar ? toolbarHeight : 0;

  const kindOptions = [
    { id: "self" as const, label: "Text", accessibilityLabel: "Text post" },
    { id: "link" as const, label: "Link", accessibilityLabel: "Link post" },
    ...(canUpload || !community
      ? [
          {
            id: "image" as const,
            label: "Image",
            accessibilityLabel: "Image post",
          },
        ]
      : []),
  ];

  // Pinned over the form, not inside it: pressing Post in the header has to
  // show what went wrong wherever the form is scrolled to. What the community
  // asks goes away by itself once it's met.
  const complaint =
    error?.message ??
    (asked && problem && !problem.unfinished ? problem.message : undefined);
  useAnnounce(complaint);
  const errorBanner = complaint ? (
    <View
      accessibilityRole="alert"
      style={{ padding: t.spacing.md, paddingBottom: 0 }}
      testID="compose-error"
    >
      <Banner
        tone="warning"
        icon="alert-circle-outline"
        message={complaint}
        primaryAction={
          error?.signIn && community
            ? {
                label: "Sign in",
                onPress: () =>
                  leaveToSignIn(community.source, community.instance),
              }
            : error?.retry
              ? {
                  label: "Try again",
                  onPress: () => {
                    setError(undefined);
                    error.retry?.();
                  },
                }
              : undefined
        }
        onDismiss={() => {
          setError(undefined);
          setAsked(false);
        }}
        dismissLabel="Dismiss the error"
      />
    </View>
  ) : null;

  /** Leave what's here for the other draft, which stays on offer in turn. */
  const swapDrafts = (to: PostDraft) => {
    owedSave.current?.();
    const mine = draftSnapshot();
    const keep = !isEmptyPost(mine);
    // Both in one slot: it had `to`, which kept what's here from being saved.
    // From now on the slot is this one's, and posting or discarding `to`
    // leaves it alone.
    if (keep && parkedSlot === currentSlot) void saveDraftNow();
    applyDraft(to);
    setOtherDraft(keep ? mine : null);
    if (keep) setDraftRestored(false);
  };
  const clearForm = () => {
    if (editPost) {
      // All of it, not just the text that was restored: the sheet said so.
      setTitle(editPost.title);
      setBodyText(postMarkdown(editPost));
      setUrl(postLinkUrl(editPost));
      setNsfw(editPost.isNSFW);
      setSpoiler(editPost.isSpoiler);
      setDraftRestored(false);
      void clearOwnDraft();
      return;
    }
    setTitle("");
    setBodyText("");
    setUrl("");
    pics.removeAll();
    setKind("self");
    setNsfw(false);
    setSpoiler(false);
    flair.choose(undefined, undefined);
    setDraftRestored(false);
    void clearOwnDraft();
  };
  const separator = (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        marginLeft: t.spacing.lg,
        backgroundColor: t.colors.border,
      }}
    />
  );
  const flairNeeded = !!asks?.flairRequired && flair.choices.length > 0;
  const afterTitle = () => {
    if (!editing && kind === "link") linkRef.current?.focus();
    else if (!editing && kind === "image" && !images.length) Keyboard.dismiss();
    else if (bodyAllowed) editor.handle.focus();
    else Keyboard.dismiss();
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {inNavigator ? (
        <PreventRemoveGuard
          prevent={dirty && !postedRef.current && !submitting}
          onAttempt={(action) => {
            if (postedRef.current) {
              (
                navigation as unknown as { dispatch: (a: unknown) => void }
              ).dispatch(action);
              return;
            }
            setLeaveAction(action);
          }}
        />
      ) : null}
      {errorBanner}
      <KeyboardAwareScrollView
        style={styles.fill}
        contentContainerStyle={[
          styles.body,
          showToolbar && { paddingBottom: 32 + toolbarHeight },
        ]}
        keyboardShouldPersistTaps="handled"
        // Pulling the form down takes the keyboard with it, as in Mail.
        keyboardDismissMode="interactive"
        bottomOffset={toolbarSpace + t.spacing.lg}
        testID="compose-scroll"
      >
        {otherDraft ? (
          <Banner
            tone="info"
            icon="document-text-outline"
            message={
              otherDraft.community
                ? `Unsent draft in ${otherDraft.community.handle}`
                : `Unsent draft${otherDraft.title.trim() ? `: ${otherDraft.title.trim()}` : ""}`
            }
            primaryAction={{
              label: "Open",
              onPress: () => swapDrafts(otherDraft),
            }}
            secondaryAction={{
              label: "Discard",
              onPress: () => setDiscarding("other"),
            }}
            style={styles.gap}
            testID="other-draft-banner"
          />
        ) : null}
        {draftRestored ? (
          <Banner
            tone="info"
            icon="document-text-outline"
            message={
              editing ? "Restored your unsaved changes" : "Restored your draft"
            }
            secondaryAction={{
              label: "Discard",
              onPress: () => setDiscarding("mine"),
            }}
            onDismiss={() => setDraftRestored(false)}
            dismissLabel="Keep the draft and hide this"
            style={styles.gap}
            testID="draft-banner"
          />
        ) : null}

        {editPost ? (
          <ListGroup inset={false} first>
            <ListRow
              icon={editPost.source === "reddit" ? "logo-reddit" : "planet"}
              iconTint={
                editPost.source === "reddit"
                  ? t.colors.redditText
                  : t.colors.lemmyText
              }
              title={editPost.community.handle}
              accessibilityLabel={`Editing a post in ${editPost.community.handle}`}
              testID="edit-community"
            />
            {active ? (
              <ListRow
                title="Posted as"
                accessory={<IdentityPill account={active.account} />}
                accessibilityLabel={`Posted as ${identityLabel(active.account)}`}
              />
            ) : null}
          </ListGroup>
        ) : (
          <ListGroup inset={false} first>
            <ListRow
              icon={
                community
                  ? community.source === "reddit"
                    ? "logo-reddit"
                    : "planet"
                  : "people-outline"
              }
              iconTint={
                community
                  ? community.source === "reddit"
                    ? t.colors.redditText
                    : t.colors.lemmyText
                  : t.colors.textTertiary
              }
              title={community ? community.handle : "Choose a community"}
              accessory="chevron"
              onPress={() => setPickerOpen(true)}
              accessibilityLabel={
                community
                  ? `Posting to ${community.handle}. Change community.`
                  : "Choose a community to post to"
              }
            />
            {community && writer ? (
              <ListRow
                title="Posting as"
                accessory={<IdentityPill account={writer.adapter.account} />}
                onPress={
                  canChooseAccount ? () => setAccountSheet(true) : undefined
                }
                accessibilityLabel={`Posting as ${identityLabel(
                  writer.adapter.account,
                )}`}
                hint={
                  canChooseAccount ? "Choose which account to use" : undefined
                }
                testID="posting-as"
              />
            ) : community && resolving ? (
              <ListRow
                title="Posting as"
                accessory={
                  <ActivityIndicator color={t.colors.accentText} size="small" />
                }
              />
            ) : null}
          </ListGroup>
        )}

        {noAccount ? (
          <View style={styles.errorRow} accessibilityRole="alert">
            <Ionicons
              name="person-circle-outline"
              size={t.iconSize.sm}
              color={t.colors.danger}
            />
            <JText
              variant="meta"
              tone="danger"
              style={{ marginLeft: t.spacing.xs, flex: 1 }}
            >
              No signed-in account on {where}
            </JText>
            <Button
              title="Sign in"
              variant="ghost"
              size="sm"
              onPress={() =>
                community && leaveToSignIn(community.source, community.instance)
              }
            />
          </View>
        ) : resolveError ? (
          <View style={styles.errorRow} accessibilityRole="alert">
            <JText variant="meta" tone="danger" style={styles.flex1}>
              {resolveError}
            </JText>
          </View>
        ) : null}

        {editing ? null : (
          <SegmentedControl
            options={kindOptions}
            value={kind}
            onChange={(k) => {
              // Switching kind re-lays the form out (an image box or URL
              // field appears above the body), which would leave a focused
              // body's caret under the keyboard: end the edit first.
              if (k !== kind) Keyboard.dismiss();
              setKind(k);
            }}
            style={styles.gapTop}
            testID="post-kind"
          />
        )}
        {community && !canUpload ? (
          <JText variant="small" tone="tertiary" style={styles.note}>
            Image posts aren't supported on {where}.
          </JText>
        ) : null}

        {/* What the post says: one card, a line between its parts. */}
        <View
          style={[
            styles.card,
            styles.gapTop,
            {
              backgroundColor: t.colors.card,
              borderColor: t.colors.border,
              borderRadius: t.radius.md,
            },
          ]}
        >
          <TextInput
            ref={titleRef}
            value={title}
            onChangeText={(v) => {
              touchedRef.current = true;
              setTitle(v);
            }}
            placeholder="Title"
            placeholderTextColor={t.colors.textTertiary}
            style={[
              t.type.headline,
              styles.title,
              { color: t.colors.text, paddingHorizontal: t.spacing.lg },
            ]}
            accessibilityLabel="Post title"
            multiline
            submitBehavior="submit"
            returnKeyType="next"
            onSubmitEditing={afterTitle}
            // No maxLength: it would cut the end off a pasted headline
            // without a word. The counter and Post say it's too long.
            editable={!submitting && (!editing || editCaps.title)}
            accessibilityState={{
              disabled: editing && !editCaps.title,
            }}
          />
          <CharCounter
            length={title.length}
            limit={limits?.title}
            style={[styles.counter, { marginRight: t.spacing.lg }]}
            testID="title-counter"
          />

          {(editing ? editCaps.url : kind === "link") ? (
            <>
              {separator}
              <ComposeLink
                ref={linkRef}
                value={url}
                onChange={(v) => {
                  touchedRef.current = true;
                  setUrl(v);
                }}
                onSubmit={() =>
                  bodyAllowed ? editor.handle.focus() : Keyboard.dismiss()
                }
                editable={!submitting}
                optional={editing}
              />
            </>
          ) : null}

          {!editing && kind === "image" ? (
            <>
              {separator}
              <View style={{ padding: t.spacing.lg }}>
                <ComposeImages
                  pics={pics}
                  max={maxImages}
                  words={
                    caps?.supportsImageAltText
                      ? "alt"
                      : several?.as === "gallery" && images.length > 1
                        ? "caption"
                        : null
                  }
                  waitingFor={
                    !community
                      ? "Uploads once you choose a community."
                      : !writer && !resolving
                        ? `Uploads once you sign in to ${where}.`
                        : undefined
                  }
                  disabled={submitting || (!!active && !canUpload)}
                  onAdd={() => void addImages()}
                />
              </View>
            </>
          ) : null}

          {bodyAllowed ? (
            <>
              {separator}
              <View
                style={{
                  paddingHorizontal: t.spacing.lg,
                  paddingTop: t.spacing.sm,
                }}
              >
                {editor.input}
              </View>
            </>
          ) : null}
        </View>
        {editing && !editCaps.title ? (
          <JText
            variant="small"
            tone="tertiary"
            style={styles.note}
            testID="title-locked-note"
          >
            {isReddit ? "Reddit doesn't allow" : "This source doesn't allow"}{" "}
            editing a post's title.
          </JText>
        ) : null}
        {!bodyAllowed ? (
          <JText variant="small" tone="tertiary" style={styles.note}>
            {editing
              ? "This post has no text to edit."
              : `${community?.handle} doesn't allow text in posts.`}
          </JText>
        ) : noBody && bodyText ? (
          <JText variant="small" tone="danger" style={styles.note}>
            {community?.handle} doesn't allow text in posts.
          </JText>
        ) : null}

        {/* How it's marked, and what the community says about posting. */}
        <ListGroup inset={false} first style={styles.gapTop}>
          {flair.choices.length > 0 ? (
            <ListRow
              title="Flair"
              value={flair.selected?.text ?? (flairNeeded ? undefined : "None")}
              accessory={
                flairNeeded && !flair.selected ? (
                  <View style={styles.required}>
                    <JText variant="label" tone="accent">
                      Required
                    </JText>
                    <Ionicons
                      name="chevron-forward"
                      size={t.iconSize.sm}
                      color={t.colors.textTertiary}
                    />
                  </View>
                ) : (
                  "chevron"
                )
              }
              onPress={() => {
                Keyboard.dismiss();
                setFlairOpen(true);
              }}
              accessibilityLabel={flairNeeded ? "Flair, required" : "Flair"}
              hint="Choose a flair for the post"
              testID="post-flair"
            />
          ) : flair.status === "failed" && !noAccount ? (
            <ListRow
              title="Flair"
              subtitle={
                asks?.flairRequired
                  ? `Couldn't load it, and ${community?.handle} wants one`
                  : "Couldn't load it"
              }
              value="Try again"
              onPress={flair.retry}
              testID="post-flair-retry"
            />
          ) : null}
          <ListRow
            title="Mark as NSFW"
            accessory="toggle"
            toggleValue={nsfw}
            onToggle={setNsfw}
          />
          {canSpoiler ? (
            <ListRow
              title="Mark as spoiler"
              accessory="toggle"
              toggleValue={spoiler}
              onToggle={setSpoiler}
              testID="spoiler-toggle"
            />
          ) : null}
          {canShowRules && !editing ? (
            <ListRow
              title="Community rules"
              accessory="chevron"
              onPress={() => void openRules()}
              testID="community-rules"
            />
          ) : null}
        </ListGroup>

        <Button
          title={editing ? "Save changes" : "Post"}
          accessibilityLabel={editing ? "Save changes" : "Submit post"}
          loading={submitting}
          disabled={!canSubmit}
          fullWidth
          haptic="light"
          onPress={() => void submit()}
          style={styles.submit}
        />
        {/* Only once there's something to post. */}
        {why && dirty ? (
          <JText
            variant="small"
            tone="tertiary"
            style={styles.why}
            testID="post-problem"
          >
            {why}
          </JText>
        ) : null}
      </KeyboardAwareScrollView>

      {showToolbar ? (
        <KeyboardStickyView
          offset={{ closed: -insets.bottom, opened: 0 }}
          onLayout={(e) => setToolbarHeight(e.nativeEvent.layout.height)}
          style={[styles.toolbarBar, { backgroundColor: t.colors.bgElevated }]}
          testID="compose-toolbar"
        >
          {editor.toolbar}
        </KeyboardStickyView>
      ) : null}
      {editor.overlays}

      {pickerOpen ? (
        <CommunityPicker
          adapters={adapters}
          scope={feedScope}
          current={community}
          onSelect={(sel) => {
            if (sel && sel !== "subscribed") {
              setCommunity(sel);
              setError(undefined);
              // Next thing to do, once the picker is out of the way.
              if (!title.trim() && !isScreenReaderOn())
                requestAnimationFrame(() => titleRef.current?.focus());
            }
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}

      <ActionSheet
        visible={accountSheet}
        title="Post as"
        items={[
          ...eligible.map(
            (a): ActionItem => ({
              label: identityLabel(a.account),
              icon:
                a.source === "reddit" ? "logo-reddit" : "person-circle-outline",
              selected: writer?.adapter === a,
              onPress: () => community && void chooseWriter(a, community),
            }),
          ),
          ...otherReddit.map(
            (r): ActionItem => ({
              label: `Switch to u/${r.username}…`,
              icon: "swap-horizontal",
              subtitle: "Switches the whole app to this account",
              onPress: () => confirmRedditSwitch(r.username),
            }),
          ),
        ]}
        onClose={() => setAccountSheet(false)}
      />
      <ActionSheet
        visible={leaveAction !== null}
        title={editing ? "Unsaved changes" : "Unsent post"}
        items={leaveItems}
        onClose={() => setLeaveAction(null)}
      />
      <ActionSheet
        visible={discarding !== null}
        title={
          discarding === "other" && otherDraft
            ? `Discard the draft${otherDraft.community ? ` in ${otherDraft.community.handle}` : ""}?`
            : editing
              ? "Go back to the post as it is?"
              : "Discard this draft?"
        }
        items={[
          {
            label: editing ? "Discard changes" : "Discard draft",
            icon: "trash-outline",
            destructive: true,
            onPress: () => {
              if (discarding === "mine") clearForm();
              else if (otherDraft) {
                setOtherDraft(null);
                void clearPostDraft(
                  postDraftSlot(draftCommunityId(otherDraft)),
                );
              }
            },
          },
          { label: "Keep it", icon: "create-outline", onPress: () => {} },
        ]}
        onClose={() => setDiscarding(null)}
      />
      <FlairSheet
        visible={flairOpen}
        title={
          flairNeeded && !flair.id
            ? `${community?.handle} needs a flair on every post`
            : "Flair"
        }
        choices={flair.choices}
        selectedId={flair.id}
        required={flairNeeded}
        onChoose={(id) => flair.choose(target?.id, id)}
        onClose={() => setFlairOpen(false)}
      />
      <Sheet
        visible={rulesOpen}
        onClose={() => setRulesOpen(false)}
        title={target ? `${target.handle} rules` : "Rules"}
        testID="rules-sheet"
      >
        <View style={{ paddingHorizontal: t.spacing.lg }}>
          {rules === null ? (
            <ActivityIndicator color={t.colors.accentText} />
          ) : rules.length === 0 ? (
            <JText tone="secondary">This community lists no rules.</JText>
          ) : (
            rules.map((r, i) => (
              <View key={`${i}-${r.name}`} style={styles.rule}>
                <JText variant="headline">
                  {i + 1}. {r.name}
                </JText>
                {r.description?.text ? (
                  <JText variant="small" tone="secondary" numberOfLines={4}>
                    {r.description.text}
                  </JText>
                ) : null}
              </View>
            ))
          )}
        </View>
      </Sheet>
    </View>
  );
}

/** A client-side (non-network) problem, in the same shape as a write error. */
function localError(message: string): WriteErrorInfo {
  return { message, kind: "other", retryable: false, signIn: false };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex1: { flex: 1 },
  required: { flexDirection: "row", alignItems: "center", gap: 8 },
  body: { padding: 16, paddingBottom: 32 },
  gap: { marginBottom: 12 },
  gapTop: { marginTop: 12 },
  note: { marginTop: 6 },
  counter: { alignSelf: "flex-end", marginBottom: 8 },
  card: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  title: { paddingTop: 14, paddingBottom: 14, minHeight: 48 },
  errorRow: { flexDirection: "row", alignItems: "center", marginTop: 14 },
  submit: { marginTop: 20 },
  why: { marginTop: 8, textAlign: "center" },
  rule: { marginBottom: 12 },
  toolbarBar: {
    borderTopWidth: 0,
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
});

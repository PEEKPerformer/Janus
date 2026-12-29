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
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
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
import { singleLineInputType, useTheme, withAlpha } from "../theme";
import { CommunityPicker } from "../components/CommunityPicker";
import { useMarkdownEditor } from "../components/MarkdownInput";
import { MARKDOWN_TOOLBAR_MIN_HEIGHT } from "../components/MarkdownToolbar";
import { IdentityPill, identityLabel } from "../components/IdentityPill";
import { CharCounter, overLimit } from "../components/CharCounter";
import { JText } from "../components/JText";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { SegmentedControl } from "../components/SegmentedControl";
import { ListGroup } from "../components/ListGroup";
import { ListRow } from "../components/ListRow";
import { Banner } from "../components/Banner";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { Sheet } from "../components/Sheet";
import { AltTextSheet } from "../components/AltTextSheet";
import { showToast } from "../components/Toast";
import { popularEmojiFor } from "../emojiPopular";
import { isHttpUrl } from "../links";
import { writeErrorInfo, type WriteErrorInfo } from "../writeErrors";
import { useAnnounce } from "../a11y";
import {
  getPostDraft,
  listPostDrafts,
  postDraftSlot,
  savePostDraft,
  clearPostDraft,
  type PostDraft,
} from "../../app/drafts";
import { pickLibraryImage } from "../imagePicker";
import { imageTypeProblem } from "../imageTypes";
import { emitPostEdited } from "../postEdits";
import { bumpUsage } from "../../app/usageStats";
import { track, trackError } from "../../app/analytics";
import {
  loadCommunityRules,
  loadExtras,
  loadPostFlairs,
  peekCommunityRules,
  peekExtras,
  peekPostFlairs,
  resolvedCommunitySpec,
} from "../../app/communityExtras";
import type {
  Community,
  CommunityRule,
  CustomEmoji,
  Post,
  PostFlairChoice,
} from "../../core/model";
import {
  SubmissionPendingError,
  type EditPostInput,
  type SourceAdapter,
  type SubmitKind,
} from "../../core/adapter";

type Props = NativeStackScreenProps<RootStackParamList, "Compose">;

/** The account a post goes out through, and the community as THAT account sees it. */
interface Writer {
  adapter: SourceAdapter;
  community: Community;
}

/** The attached image (W14): local preview first, then the uploaded copy. */
interface AttachedImage {
  localUri: string;
  status: "uploading" | "done" | "failed";
  url?: string;
  deleteToken?: string;
  error?: string;
  /** Kept so "Retry" can re-upload the same pick. */
  file?: { uri: string; name: string; mimeType: string };
  /**
   * The instance that HOSTS the upload — a delete must go there, not to
   * whichever account is writing now (it may have switched since).
   */
  hostInstance?: string;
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
 * Whether a post has editable body text: Lemmy posts always do; on Reddit only
 * self posts (link/image/gallery posts have no self text to edit).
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
  const { switchTo: switchRedditTo } = useRedditSwitch();
  const inNavigator = useContext(NavigationContext) != null;
  /** W33: edit mode — the post being edited (no drafts, no community switch). */
  const editPost = route.params?.editPost ?? null;
  const editing = editPost !== null;
  const preset = editing ? null : (route.params?.presetCommunity ?? null);
  // Shared into Janus: a link becomes a Link post, text the body.
  const shared = editing ? null : (route.params?.shared ?? null);

  const [community, setCommunity] = useState<Community | null>(preset);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [kind, setKind] = useState<SubmitKind>(shared?.url ? "link" : "self");
  const [title, setTitle] = useState(editPost?.title ?? shared?.title ?? "");
  const [bodyText, setBodyText] = useState(
    editPost ? postMarkdown(editPost) : (shared?.text ?? ""),
  );
  const [url, setUrl] = useState(
    editPost ? postLinkUrl(editPost) : (shared?.url ?? ""),
  );
  const [nsfw, setNsfw] = useState(editPost?.isNSFW ?? false);
  const [spoiler, setSpoiler] = useState(editPost?.isSpoiler ?? false);
  const [image, setImage] = useState<AttachedImage | null>(null);
  /** Alt text for the attached image post (W14; Lemmy `alt_text`). */
  const [imageAlt, setImageAlt] = useState("");
  const [altOpen, setAltOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<WriteErrorInfo>();
  const [emojis, setEmojis] = useState<CustomEmoji[]>([]);
  const [flairs, setFlairs] = useState<PostFlairChoice[]>([]);
  const [flairId, setFlairId] = useState<string>();
  const [draftRestored, setDraftRestored] = useState(false);
  /** A saved draft for a DIFFERENT community than the preset (W10). */
  const [otherDraft, setOtherDraft] = useState<PostDraft | null>(null);
  const [bodyFocused, setBodyFocused] = useState(false);
  const [leaveAction, setLeaveAction] = useState<unknown>(null);
  const [accountSheet, setAccountSheet] = useState(false);
  const [rules, setRules] = useState<CommunityRule[] | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const postedRef = useRef(false);
  const titleRef = useRef<TextInput>(null);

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
  useAnnounce(error?.message);
  useAnnounce(resolveError);
  const where = community
    ? community.source === "reddit"
      ? "Reddit"
      : community.instance
    : "";
  useAnnounce(noAccount ? `No signed-in account on ${where}` : null);
  // Upload progress: "Uploading", then the outcome. "Image uploaded" only
  // follows an upload seen here (not a restored draft's finished image).
  const uploadSeen = useRef(false);
  if (image?.status === "uploading") uploadSeen.current = true;
  useAnnounce(
    image?.status === "uploading"
      ? "Uploading image"
      : image?.status === "failed"
        ? `Upload failed${image.error ? `. ${image.error}` : ""}`
        : image?.status === "done" && uploadSeen.current
          ? "Image uploaded"
          : null,
  );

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
    if (d.kind === "image" && d.url)
      setImage({
        localUri: d.url,
        url: d.url,
        status: "done",
        deleteToken: d.imageDeleteToken,
        hostInstance: d.imageInstance,
      });
    else if (d.url) setUrl(d.url);
    setImageAlt(d.kind === "image" ? (d.imageAlt ?? "") : "");
    setNsfw(!!d.nsfw);
    setSpoiler(!!d.spoiler);
    pendingFlair.current = d.flairId;
    setDraftRestored(true);
  };
  const pendingFlair = useRef<string | undefined>(undefined);
  const [restoreDone, setRestoreDone] = useState(false);
  const didRestore = useRef(false);
  useEffect(() => {
    if (didRestore.current) return;
    didRestore.current = true;
    // W33: an edit never reads or writes post drafts — it must not clobber
    // (or be clobbered by) the create-post draft.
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

  const draftSnapshot = (): PostDraft => ({
    community: community ?? undefined,
    communityId: community?.id,
    title,
    body: bodyText,
    kind,
    url: kind === "image" ? image?.url : url,
    imageDeleteToken: kind === "image" ? image?.deleteToken : undefined,
    imageInstance: kind === "image" ? image?.hostInstance : undefined,
    imageAlt: kind === "image" && imageAlt ? imageAlt : undefined,
    nsfw,
    spoiler: spoiler || undefined,
    flairId,
    ts: Date.now(),
  });
  /** This composer's slot now (its community's). */
  const currentSlot = postDraftSlot(community?.id);
  const parkedSlot = otherDraft
    ? postDraftSlot(draftCommunityId(otherDraft))
    : null;
  /** Clear this composer's draft (its current slot and any it moved from). */
  const clearOwnDraft = async () => {
    const prev = slotRef.current;
    if (prev !== null && prev !== currentSlot && prev !== parkedSlot)
      await clearPostDraft(prev);
    if (currentSlot !== parkedSlot) await clearPostDraft(currentSlot);
  };
  /** Save into the current community's slot, moving it from the old one. */
  const saveDraftNow = async () => {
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
  useEffect(() => {
    if (editing || !restoreDone || postedRef.current) return;
    if (parkedSlot === currentSlot) return;
    const id = setTimeout(() => {
      if (postedRef.current) return;
      void saveDraftNow();
    }, 600);
    return () => clearTimeout(id);
  }, [
    restoreDone,
    parkedSlot,
    community,
    title,
    bodyText,
    kind,
    url,
    image,
    imageAlt,
    nsfw,
    spoiler,
    flairId,
  ]);

  // --- Community data (flairs, emoji, rules) ----------------------------------
  useEffect(() => {
    let alive = true;
    setFlairId(pendingFlair.current);
    pendingFlair.current = undefined;
    if (target && active?.getPostFlairs) {
      // Cached per account + community: chips paint instantly, refresh quietly.
      const cached = peekPostFlairs(active, target.id);
      setFlairs(cached?.value ?? []);
      loadPostFlairs(active, target.id, {
        onRefresh: (f) => alive && setFlairs(f),
      })
        .then((f) => alive && setFlairs(f))
        .catch(() => alive && !cached && setFlairs([]));
    } else setFlairs([]);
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

  // --- Image (W14) ------------------------------------------------------------
  const canUpload = !!active?.capabilities.supportsImageUpload;
  const uploadToken = useRef(0);
  const upload = async (file: NonNullable<AttachedImage["file"]>) => {
    if (!active) return;
    const host = active;
    const token = ++uploadToken.current;
    setImage({ localUri: file.uri, status: "uploading", file });
    try {
      const res = await host.uploadImage(file);
      if (token !== uploadToken.current) {
        // Cancelled mid-flight: discard the server copy.
        if (res.deleteToken)
          void host
            .deleteImage?.({ url: res.url, deleteToken: res.deleteToken })
            .catch(() => {});
        return;
      }
      setImage({
        localUri: file.uri,
        status: "done",
        url: res.url,
        deleteToken: res.deleteToken,
        file,
        hostInstance: host.instance,
      });
    } catch (e) {
      if (token !== uploadToken.current) return;
      const info = writeErrorInfo(e, {
        source: host.source,
        instance: host.instance,
        action: "upload",
      });
      setImage({
        localUri: file.uri,
        status: "failed",
        error: info.message,
        file,
      });
    }
  };

  const pickImage = async () => {
    if (!community || !active) {
      setError(localError("Choose a community first."));
      return;
    }
    if (!canUpload) return;
    try {
      const pick = await pickLibraryImage();
      if (pick.kind !== "picked") return;
      const wrongType = imageTypeProblem(
        pick.file,
        active.capabilities.imageTypes,
        where,
      );
      if (wrongType) {
        setError(localError(wrongType));
        return;
      }
      setError(undefined);
      await upload(pick.file);
    } catch {
      setError(localError("Couldn't open your photo library."));
    }
  };

  /**
   * The adapter for the instance that HOSTS an uploaded image — not whichever
   * account writes now (switched since, or a restored draft). Unknown host
   * (pre-fix drafts) falls back to the active adapter.
   */
  const imageHost = (img: AttachedImage): SourceAdapter | null => {
    if (!img.hostInstance || !community) return active;
    if (active?.instance.toLowerCase() === img.hostInstance.toLowerCase())
      return active;
    try {
      return adapterForEntity({
        source: community.source,
        instance: img.hostInstance,
      });
    } catch {
      return null; // no adapter for that instance any more
    }
  };
  const deleteUploaded = (img: AttachedImage | null) => {
    if (!img?.url || !img.deleteToken) return;
    const host = imageHost(img);
    if (host?.deleteImage)
      void host
        .deleteImage({ url: img.url, deleteToken: img.deleteToken })
        .catch(() => {});
  };

  const removeImage = () => {
    uploadToken.current++; // cancels an in-flight upload
    const img = image;
    setImage(null);
    setImageAlt("");
    deleteUploaded(img);
  };

  // --- Submit (W2/W4/W9/W13/W15) ------------------------------------------------
  const isReddit = (editPost?.source ?? community?.source) === "reddit";
  const caps = active?.capabilities;
  const canSpoiler = !!caps?.supportsSpoilers && (editing || !!community);
  const canAlt = !editing && kind === "image" && !!caps?.supportsImageAltText;
  // W33: what this source lets an author change.
  const editCaps = {
    title: !!caps?.postEdit?.title,
    url: !!caps?.postEdit?.url,
    body: editPost ? postBodyEditable(editPost) : false,
    spoiler: canSpoiler,
  };
  // Reddit link/image posts can't carry body text; Lemmy keeps it for every kind.
  const bodyAllowed = editing ? editCaps.body : !isReddit || kind === "self";
  const linkValid = editing
    ? !editCaps.url || !url.trim() || isHttpUrl(url.trim())
    : kind !== "link" || isHttpUrl(url.trim());
  const imageReady = kind !== "image" || image?.status === "done";
  const tooLong =
    overLimit(title, limits?.title) ||
    (bodyAllowed && overLimit(bodyText, limits?.postBody));
  const edits = editPost
    ? postEditChanges(
        editPost,
        { title, body: bodyText, url, nsfw, spoiler },
        editCaps,
      )
    : null;
  const canSubmit = editing
    ? !!active &&
      !!edits &&
      title.trim().length > 0 &&
      linkValid &&
      !tooLong &&
      !submitting
    : !!writer &&
      !resolving &&
      title.trim().length > 0 &&
      linkValid &&
      imageReady &&
      !tooLong &&
      !submitting;

  /** W33: save an edit through the owning adapter, then go back. */
  const saveEdit = async () => {
    if (!editPost || !active || !edits || !canSubmit) return;
    setSubmitting(true);
    setError(undefined);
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
      postedRef.current = true;
      emitPostEdited(updated);
      track("post_edited", { source: editPost.source });
      showToast({
        message: "Post updated",
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
      navigation.goBack();
    } catch (e) {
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
    const { adapter, community: dest } = writer;
    setSubmitting(true);
    setError(undefined);
    const finish = () => {
      postedRef.current = true;
      void clearOwnDraft();
      void bumpUsage("postsCreated", Date.now());
      track("post_created", { source: dest.source, kind, nsfw });
    };
    try {
      const post = await adapter.submitPost({
        communityId: dest.id,
        title: title.trim(),
        kind,
        markdown: bodyAllowed && bodyText.trim() ? bodyText : undefined,
        url:
          kind === "link"
            ? url.trim()
            : kind === "image"
              ? image?.url
              : undefined,
        nsfw,
        spoiler: canSpoiler && spoiler ? true : undefined,
        altText: canAlt && imageAlt.trim() ? imageAlt.trim() : undefined,
        flairId,
      });
      finish();
      // An image uploaded but not used (switched to Text/Link) is orphaned.
      if (kind !== "image") deleteUploaded(image);
      navigation.replace("Post", { post });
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
    : !!title.trim() || !!bodyText.trim() || !!url.trim() || !!image;
  const leaveItems: ActionItem[] = editing
    ? [
        {
          label: "Discard changes",
          icon: "trash-outline",
          destructive: true,
          onPress: () => leave(),
        },
        { label: "Keep editing", icon: "create-outline", onPress: () => {} },
      ]
    : [
        {
          label: "Save draft",
          icon: "document-text-outline",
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
            removeImage();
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

  // --- Body editor (W9/W12) -----------------------------------------------------
  const input = {
    color: t.colors.text,
    backgroundColor: t.colors.bgElevated,
    borderColor: t.colors.border,
    borderRadius: t.radius.md,
  };
  const editor = useMarkdownEditor({
    value: bodyText,
    onChangeValue: (v) => {
      touchedRef.current = true;
      setBodyText(v);
    },
    placeholder: isReddit
      ? "Body (optional, Markdown supported)"
      : "Body (optional)",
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
    inputStyle: [styles.bodyInput, input],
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

  const errorBlock = error ? (
    <View style={styles.errorRow} accessibilityRole="alert">
      <Ionicons
        name="alert-circle-outline"
        size={t.iconSize.sm}
        color={t.colors.danger}
      />
      <JText
        variant="meta"
        tone="danger"
        style={{ marginLeft: t.spacing.xs, flex: 1 }}
      >
        {error.message}
      </JText>
      {error.signIn && community ? (
        <Button
          title="Sign in"
          variant="ghost"
          size="sm"
          onPress={() => requestLogin(community.source)}
        />
      ) : null}
    </View>
  ) : null;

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
      <KeyboardAwareScrollView
        style={styles.fill}
        contentContainerStyle={[
          styles.body,
          showToolbar && { paddingBottom: 32 + toolbarHeight },
        ]}
        keyboardShouldPersistTaps="handled"
        bottomOffset={toolbarSpace + t.spacing.lg}
        testID="compose-scroll"
      >
        {otherDraft && otherDraft.community ? (
          <Banner
            tone="info"
            icon="document-text-outline"
            message={`Unsent draft in ${otherDraft.community.handle}`}
            primaryAction={{
              label: "Open",
              onPress: () => {
                applyDraft(otherDraft);
                setOtherDraft(null);
              },
            }}
            secondaryAction={{
              label: "Discard",
              onPress: () => {
                setOtherDraft(null);
                void clearPostDraft(
                  postDraftSlot(draftCommunityId(otherDraft)),
                );
              },
            }}
            style={styles.gap}
            testID="other-draft-banner"
          />
        ) : null}
        {draftRestored ? (
          <Banner
            tone="info"
            icon="document-text-outline"
            message="Restored your draft"
            secondaryAction={{
              label: "Discard",
              onPress: () => {
                setTitle("");
                setBodyText("");
                setUrl("");
                removeImage();
                setKind("self");
                setNsfw(false);
                setSpoiler(false);
                setFlairId(undefined);
                setDraftRestored(false);
                void clearOwnDraft();
              },
            }}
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
            {canShowRules ? (
              <ListRow
                icon="document-text-outline"
                title="Community rules"
                accessory="chevron"
                onPress={() => void openRules()}
                testID="community-rules"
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
              onPress={() => community && requestLogin(community.source)}
            />
          </View>
        ) : resolveError ? (
          <View style={styles.errorRow} accessibilityRole="alert">
            <JText variant="meta" tone="danger" style={styles.flex1}>
              {resolveError}
            </JText>
          </View>
        ) : null}

        {/* Flair (Reddit link flair) — radio chips; tap again to clear. */}
        {flairs.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.flairRow}
            keyboardShouldPersistTaps="handled"
            accessibilityRole="radiogroup"
            accessibilityLabel="Post flair"
          >
            {flairs.map((f) => {
              const selected = f.id === flairId;
              return (
                <Chip
                  key={f.id}
                  label={f.text}
                  role="radio"
                  tone="accent"
                  selected={selected}
                  onPress={() => setFlairId(selected ? undefined : f.id)}
                  accessibilityLabel={`Flair: ${f.text}`}
                  style={styles.flairChip}
                />
              );
            })}
          </ScrollView>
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

        <TextInput
          ref={titleRef}
          value={title}
          onChangeText={(v) => {
            touchedRef.current = true;
            setTitle(v);
          }}
          placeholder="Title"
          placeholderTextColor={t.colors.textTertiary}
          style={[t.type.headline, styles.input, input]}
          accessibilityLabel="Post title"
          multiline
          submitBehavior="blurAndSubmit"
          returnKeyType="next"
          onSubmitEditing={() => {
            if (bodyAllowed) editor.handle.focus();
          }}
          maxLength={limits?.title}
          editable={!submitting && (!editing || editCaps.title)}
          accessibilityState={{
            disabled: editing && !editCaps.title,
          }}
        />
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
        <CharCounter
          length={title.length}
          limit={limits?.title}
          style={styles.counter}
          testID="title-counter"
        />

        {(editing ? editCaps.url : kind === "link") ? (
          <>
            <TextInput
              value={url}
              onChangeText={(v) => {
                touchedRef.current = true;
                setUrl(v);
              }}
              placeholder={editing ? "Link (optional) https://…" : "https://…"}
              placeholderTextColor={t.colors.textTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[singleLineInputType(t.type.body), styles.input, input]}
              accessibilityLabel="Link URL"
              editable={!submitting}
            />
            {url.trim().length > 0 && !linkValid ? (
              <JText variant="small" tone="danger" style={styles.note}>
                Enter a valid http(s) URL.
              </JText>
            ) : null}
          </>
        ) : null}

        {!editing && kind === "image" ? (
          image ? (
            <View style={styles.gapTop}>
              <Image
                source={{ uri: image.localUri }}
                style={[
                  styles.imagePreview,
                  {
                    borderRadius: t.radius.md,
                    opacity: image.status === "done" ? 1 : 0.45,
                  },
                ]}
                contentFit="cover"
                // expo-image is invisible to VoiceOver without `accessible`
                // (A36); the label carries the alt text and upload state.
                accessible
                accessibilityRole="image"
                accessibilityLabel={`Attached image${
                  imageAlt.trim() ? `: ${imageAlt.trim()}` : ""
                }${
                  image.status === "uploading"
                    ? ", uploading"
                    : image.status === "failed"
                      ? ", upload failed"
                      : ""
                }`}
              />
              {image.status !== "done" ? (
                <View style={styles.imageOverlay}>
                  {image.status === "uploading" ? (
                    <>
                      <ActivityIndicator color={t.colors.onMedia} />
                      <JText
                        variant="label"
                        tone="onMedia"
                        style={{ marginTop: t.spacing.xs }}
                      >
                        Uploading…
                      </JText>
                      <Button
                        title="Cancel"
                        variant="secondary"
                        size="sm"
                        accessibilityLabel="Cancel upload"
                        onPress={removeImage}
                        style={{ marginTop: t.spacing.sm }}
                      />
                    </>
                  ) : (
                    <View
                      style={[
                        styles.failBox,
                        {
                          backgroundColor: t.colors.mediaScrim,
                          borderRadius: t.radius.md,
                        },
                      ]}
                    >
                      <JText variant="label" tone="onMedia">
                        Upload failed
                        {image.error ? ` · ${image.error}` : ""}
                      </JText>
                      <Button
                        title="Retry"
                        size="sm"
                        accessibilityLabel="Retry upload"
                        onPress={() => image.file && void upload(image.file)}
                        style={{ marginTop: t.spacing.sm }}
                      />
                    </View>
                  )}
                </View>
              ) : null}
              <Pressable
                onPress={removeImage}
                accessibilityRole="button"
                accessibilityLabel="Remove image"
                style={[
                  styles.removeImage,
                  { backgroundColor: t.colors.mediaScrim },
                ]}
              >
                <Ionicons
                  name="close"
                  size={t.iconSize.sm}
                  color={t.colors.onMedia}
                />
              </Pressable>
              {canAlt && image.status === "done" ? (
                <View style={styles.altRow}>
                  <JText
                    variant="small"
                    tone={imageAlt ? "secondary" : "tertiary"}
                    numberOfLines={2}
                    style={styles.flex1}
                  >
                    {imageAlt ? `Alt: ${imageAlt}` : "No alt text"}
                  </JText>
                  <Button
                    title={imageAlt ? "Edit alt text" : "Add alt text"}
                    variant="ghost"
                    size="sm"
                    onPress={() => setAltOpen(true)}
                    testID="image-alt-button"
                  />
                </View>
              ) : null}
            </View>
          ) : (
            <Pressable
              onPress={() => void pickImage()}
              disabled={!canUpload}
              accessibilityRole="button"
              accessibilityLabel="Choose image"
              accessibilityState={{ disabled: !canUpload }}
              style={({ pressed }) => [
                styles.attach,
                {
                  borderColor: t.colors.border,
                  borderRadius: t.radius.md,
                  backgroundColor: pressed
                    ? t.colors.cardPressed
                    : withAlpha(t.colors.bgElevated, 0.6),
                },
              ]}
            >
              <Ionicons
                name="image-outline"
                size={t.iconSize.lg}
                color={t.colors.accentText}
              />
              <JText variant="label" tone="accent" style={styles.gapTopXs}>
                Choose image
              </JText>
            </Pressable>
          )
        ) : null}

        {bodyAllowed ? (
          <View style={styles.gapTop}>{editor.input}</View>
        ) : editing ? (
          <JText variant="small" tone="tertiary" style={styles.note}>
            Only text posts have a body to edit.
          </JText>
        ) : (
          <JText variant="small" tone="tertiary" style={styles.note}>
            Reddit link and image posts can't have body text
            {bodyText.trim() ? " — your text is kept in the draft." : "."}
          </JText>
        )}

        <ListGroup inset={false} style={styles.gapTop}>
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
        </ListGroup>

        {errorBlock}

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
      <AltTextSheet
        visible={altOpen}
        imageUri={image?.localUri}
        initial={imageAlt}
        onSave={setImageAlt}
        onClose={() => setAltOpen(false)}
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
  body: { padding: 16, paddingBottom: 32 },
  gap: { marginBottom: 12 },
  gapTop: { marginTop: 12 },
  gapTopXs: { marginTop: 4 },
  note: { marginTop: 6 },
  counter: { alignSelf: "flex-end", marginTop: 4 },
  flairRow: { gap: 8, paddingTop: 12, paddingRight: 4 },
  flairChip: { maxWidth: 200 },
  attach: {
    alignItems: "center",
    justifyContent: "center",
    marginTop: 12,
    minHeight: 120,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
  },
  input: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 12,
    minHeight: 48,
  },
  bodyInput: {
    minHeight: 140,
    paddingHorizontal: 14,
    paddingTop: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  imagePreview: { width: "100%", aspectRatio: 1.4 },
  imageOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  failBox: { alignItems: "center", padding: 12, marginHorizontal: 24 },
  removeImage: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  errorRow: { flexDirection: "row", alignItems: "center", marginTop: 14 },
  submit: { marginTop: 20 },
  rule: { marginBottom: 12 },
  altRow: { flexDirection: "row", alignItems: "center", marginTop: 6 },
  toolbarBar: {
    borderTopWidth: 0,
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
});

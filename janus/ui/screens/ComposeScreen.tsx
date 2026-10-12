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
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NavigationContext, usePreventRemove } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useTheme, withAlpha } from "../theme";
import { CommunityPicker } from "../components/CommunityPicker";
import { useMarkdownEditor } from "../components/MarkdownInput";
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
import { showToast } from "../components/Toast";
import { popularEmojiFor } from "../emojiPopular";
import { isHttpUrl } from "../links";
import { useKeyboardOffset } from "../useKeyboardHeight";
import { writeErrorInfo, type WriteErrorInfo } from "../writeErrors";
import {
  getPostDraft,
  savePostDraft,
  clearPostDraft,
  type PostDraft,
} from "../../app/drafts";
import { bumpUsage } from "../../app/usageStats";
import { track } from "../../app/analytics";
import type {
  Community,
  CommunityRule,
  CustomEmoji,
  PostFlairChoice,
} from "../../core/model";
import {
  SubmissionPendingError,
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
}

function draftCommunityId(d: PostDraft): string | undefined {
  return d.community?.id ?? d.communityId;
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
  } = useAdapters();
  const inNavigator = useContext(NavigationContext) != null;
  const preset = route.params?.presetCommunity ?? null;

  const [community, setCommunity] = useState<Community | null>(preset);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [kind, setKind] = useState<SubmitKind>("self");
  const [title, setTitle] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [url, setUrl] = useState("");
  const [nsfw, setNsfw] = useState(false);
  const [image, setImage] = useState<AttachedImage | null>(null);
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

  const chooseWriter = useCallback(
    async (adapter: SourceAdapter, c: Community) => {
      setResolveError(undefined);
      if (adapter.instance.toLowerCase() === c.instance.toLowerCase()) {
        setWriter({ adapter, community: c });
        return;
      }
      setWriter(null);
      setResolving(true);
      try {
        const r = await adapter.resolveRemoteUrl(c.dedupKey);
        if (r.kind !== "community") throw new Error("not a community");
        const resolved = await adapter.getCommunity(r.id);
        setWriter({ adapter, community: resolved });
      } catch {
        setResolveError(
          `Couldn't find ${c.handle} from ${adapter.instance} — try another account`,
        );
      } finally {
        setResolving(false);
      }
    },
    [],
  );

  useEffect(() => {
    setWriter(null);
    setResolveError(undefined);
    if (!community || eligible.length === 0) return;
    void chooseWriter(eligible[0], community);
  }, [community, eligible, chooseWriter]);

  // The adapter every read/write goes through: the writer once chosen, else
  // the owner (reads like flairs work for guests too).
  const active: SourceAdapter | null = writer?.adapter ?? owner;
  const target: Community | null = writer?.community ?? community;
  const limits = active?.capabilities.limits;
  const noAccount = !!community && eligible.length === 0;
  const where = community
    ? community.source === "reddit"
      ? "Reddit"
      : community.instance
    : "";

  // --- Drafts (W10) -----------------------------------------------------------
  const applyDraft = (d: PostDraft) => {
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
      });
    else if (d.url) setUrl(d.url);
    setNsfw(!!d.nsfw);
    pendingFlair.current = d.flairId;
    setDraftRestored(true);
  };
  const pendingFlair = useRef<string | undefined>(undefined);
  const [restoreDone, setRestoreDone] = useState(false);
  const didRestore = useRef(false);
  useEffect(() => {
    if (didRestore.current) return;
    didRestore.current = true;
    void getPostDraft()
      .then((d) => {
        if (!d) return;
        const id = draftCommunityId(d);
        // Only restore into the community it was written for: a draft for r/A
        // must not appear in a composer opened from c/B.
        if (!preset || !id || id === preset.id) applyDraft(d);
        else setOtherDraft(d);
      })
      .finally(() => setRestoreDone(true));
  }, []);

  // Auto-save — only once the restore finished, so an empty first render can
  // never clear a draft that hasn't been read yet.
  useEffect(() => {
    if (!restoreDone || postedRef.current) return;
    // An unrelated draft is parked until the user opens or discards it.
    if (otherDraft && !title.trim() && !bodyText.trim()) return;
    const id = setTimeout(() => {
      if (postedRef.current) return;
      void savePostDraft({
        community: community ?? undefined,
        communityId: community?.id,
        title,
        body: bodyText,
        kind,
        url: kind === "image" ? image?.url : url,
        imageDeleteToken: kind === "image" ? image?.deleteToken : undefined,
        nsfw,
        flairId,
        ts: Date.now(),
      });
    }, 600);
    return () => clearTimeout(id);
  }, [
    restoreDone,
    otherDraft,
    community,
    title,
    bodyText,
    kind,
    url,
    image,
    nsfw,
    flairId,
  ]);

  // --- Community data (flairs, emoji, rules) ----------------------------------
  useEffect(() => {
    let alive = true;
    setFlairId(pendingFlair.current);
    pendingFlair.current = undefined;
    if (target && active?.getPostFlairs) {
      active
        .getPostFlairs(target.id)
        .then((f) => alive && setFlairs(f))
        .catch(() => alive && setFlairs([]));
    } else setFlairs([]);
    setRules(null);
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
      setRules(await active.getCommunityRules(target.id));
    } catch {
      setRules([]);
    }
  };

  // --- Image (W14) ------------------------------------------------------------
  const canUpload = !!active?.capabilities.supportsImageUpload;
  const uploadToken = useRef(0);
  const upload = async (file: NonNullable<AttachedImage["file"]>) => {
    if (!active) return;
    const token = ++uploadToken.current;
    setImage({ localUri: file.uri, status: "uploading", file });
    try {
      const res = await active.uploadImage(file);
      if (token !== uploadToken.current) {
        // Cancelled mid-flight: discard the server copy.
        if (res.deleteToken)
          void active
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
      });
    } catch (e) {
      if (token !== uploadToken.current) return;
      const info = writeErrorInfo(e, {
        source: active.source,
        instance: active.instance,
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
      const ImagePicker = await import("expo-image-picker");
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setError(
          localError("Photo library access is needed to attach an image."),
        );
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.8,
      });
      const asset = result.canceled ? undefined : result.assets?.[0];
      if (!asset) return;
      setError(undefined);
      await upload({
        uri: asset.uri,
        name: asset.fileName ?? "image.jpg",
        mimeType: asset.mimeType ?? "image/jpeg",
      });
    } catch {
      setError(localError("Couldn't open your photo library."));
    }
  };

  const removeImage = () => {
    uploadToken.current++; // cancels an in-flight upload
    const img = image;
    setImage(null);
    if (img?.url && img.deleteToken && active?.deleteImage)
      void active
        .deleteImage({ url: img.url, deleteToken: img.deleteToken })
        .catch(() => {});
  };

  // --- Submit (W2/W4/W9/W13/W15) ------------------------------------------------
  const isReddit = community?.source === "reddit";
  // Reddit link/image posts can't carry body text; Lemmy keeps it for every kind.
  const bodyAllowed = !isReddit || kind === "self";
  const linkValid = kind !== "link" || isHttpUrl(url.trim());
  const imageReady = kind !== "image" || image?.status === "done";
  const tooLong =
    overLimit(title, limits?.title) ||
    (bodyAllowed && overLimit(bodyText, limits?.postBody));
  const canSubmit =
    !!writer &&
    !resolving &&
    title.trim().length > 0 &&
    linkValid &&
    imageReady &&
    !tooLong &&
    !submitting;

  const submit = async () => {
    if (!writer || !canSubmit) return;
    const { adapter, community: dest } = writer;
    setSubmitting(true);
    setError(undefined);
    const finish = () => {
      postedRef.current = true;
      void clearPostDraft();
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
        flairId,
      });
      finish();
      // An image uploaded but not used (switched to Text/Link) is orphaned.
      if (kind !== "image" && image?.url && image.deleteToken)
        void adapter
          .deleteImage?.({ url: image.url, deleteToken: image.deleteToken })
          .catch(() => {});
      navigation.replace("Post", { post });
    } catch (e) {
      if (e instanceof SubmissionPendingError) {
        // W4: it WAS posted — never invite a duplicate retry.
        finish();
        showToast({ message: e.message, icon: "time-outline" });
        navigation.goBack();
        return;
      }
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
          title="Post"
          size="sm"
          accessibilityLabel="Post"
          loading={submitting}
          disabled={!canSubmit}
          onPress={() => void submitRef.current()}
        />
      ),
    });
  }, [navigation, submitting, canSubmit]);

  const dirty = !!title.trim() || !!bodyText.trim() || !!url.trim() || !!image;
  const leaveItems: ActionItem[] = [
    {
      label: "Save draft",
      icon: "document-text-outline",
      onPress: () => {
        void savePostDraft({
          community: community ?? undefined,
          communityId: community?.id,
          title,
          body: bodyText,
          kind,
          url: kind === "image" ? image?.url : url,
          imageDeleteToken: kind === "image" ? image?.deleteToken : undefined,
          nsfw,
          flairId,
          ts: Date.now(),
        }).then(() => leave());
      },
    },
    {
      label: "Discard",
      icon: "trash-outline",
      destructive: true,
      onPress: () => {
        postedRef.current = true; // stop the autosave
        removeImage();
        void clearPostDraft().then(() => leave());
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
    onChangeValue: setBodyText,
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
    inputStyle: [styles.bodyInput, input],
    onFocus: () => setBodyFocused(true),
    onBlur: () => setBodyFocused(false),
  });
  const kb = useKeyboardOffset();
  const bottomInset = insets.bottom;
  const barStyle = useAnimatedStyle(() => ({
    marginBottom: Math.max(kb.value, bottomInset),
  }));
  const showToolbar = bodyAllowed && (bodyFocused || editor.previewing);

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
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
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
                void clearPostDraft();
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
                setFlairId(undefined);
                setDraftRestored(false);
                void clearPostDraft();
              },
            }}
            style={styles.gap}
            testID="draft-banner"
          />
        ) : null}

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
                  ? t.colors.reddit
                  : t.colors.lemmy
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
                eligible.length > 1 ? () => setAccountSheet(true) : undefined
              }
              accessibilityLabel={`Posting as ${identityLabel(
                writer.adapter.account,
              )}`}
              hint={
                eligible.length > 1 ? "Choose which account to use" : undefined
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
            />
          ) : null}
        </ListGroup>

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

        <SegmentedControl
          options={kindOptions}
          value={kind}
          onChange={(k) => setKind(k)}
          style={styles.gapTop}
          testID="post-kind"
        />
        {community && !canUpload ? (
          <JText variant="small" tone="tertiary" style={styles.note}>
            Image posts aren't supported on {where}.
          </JText>
        ) : null}

        <TextInput
          ref={titleRef}
          value={title}
          onChangeText={setTitle}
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
          editable={!submitting}
        />
        <CharCounter
          length={title.length}
          limit={limits?.title}
          style={styles.counter}
          testID="title-counter"
        />

        {kind === "link" ? (
          <>
            <TextInput
              value={url}
              onChangeText={setUrl}
              placeholder="https://…"
              placeholderTextColor={t.colors.textTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[t.type.body, styles.input, input]}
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

        {kind === "image" ? (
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
                accessibilityLabel="Attached image preview"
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
        </ListGroup>

        {errorBlock}

        <Button
          title="Post"
          accessibilityLabel="Submit post"
          loading={submitting}
          disabled={!canSubmit}
          fullWidth
          haptic="light"
          onPress={() => void submit()}
          style={styles.submit}
        />
      </ScrollView>

      {showToolbar ? (
        <Animated.View
          style={[
            styles.toolbarBar,
            { backgroundColor: t.colors.bgElevated },
            barStyle,
          ]}
        >
          {editor.toolbar}
        </Animated.View>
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
        items={eligible.map((a) => ({
          label: identityLabel(a.account),
          icon: a.source === "reddit" ? "logo-reddit" : "person-circle-outline",
          selected: writer?.adapter === a,
          onPress: () => community && void chooseWriter(a, community),
        }))}
        onClose={() => setAccountSheet(false)}
      />
      <ActionSheet
        visible={leaveAction !== null}
        title="Unsent post"
        items={leaveItems}
        onClose={() => setLeaveAction(null)}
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
  toolbarBar: { borderTopWidth: 0 },
});

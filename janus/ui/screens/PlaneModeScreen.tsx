import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Image } from "expo-image";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useSettings } from "../SettingsContext";
import { useAsync, useOffline, usePackState } from "../hooks";
import { radius, spacing, useTheme } from "../theme";
import { compactNumber, spokenQuantity, spokenRelativeTime } from "../format";
import { useAnnounce } from "../a11y";
import { progressBarA11y, useProgressAnnouncements } from "../progressA11y";
import { Icon } from "../components/Icon";
import { EmptyView } from "../components/StateViews";
import { Button } from "../components/Button";
import { IconButton } from "../components/IconButton";
import { ScreenHeader } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import { SettingsGroup } from "../components/ListGroup";
import { ListRow, type RowPosition } from "../components/ListRow";
import { JText } from "../components/JText";
import { Banner } from "../components/Banner";
import {
  ActionRow,
  SegmentedRow,
  ToggleRow,
  type ChoiceOption,
} from "../components/SettingRows";
import { Wormhole } from "../components/Wormhole";
import { initReadLater, listReadLater } from "../../app/readLater";
import { initThreadSeries, listAllSeries } from "../../app/threadSeries";
import { resolveCommentSort } from "../../app/commentSortResolve";
import {
  getPackPrefs,
  setPackPrefs,
  togglePackCommunity,
  type PackPrefs,
} from "../../app/packPrefs";
import { CommunityPicker } from "../components/CommunityPicker";
import { maybeAutoPack } from "../backgroundPack";
import {
  runPack,
  buildPackScope,
  estimatePackTotal,
  type PackScope,
  type PackSummary,
} from "../../app/packer";
import {
  beginPacking,
  endPacking,
  reportPackProgress,
} from "../../app/packLock";
import {
  getPackManifest,
  getPackedPost,
  clearPack,
  type PackedItem,
} from "../../app/offlinePack";
import {
  listOutbox,
  removeOutboxEntry,
  drainOutbox,
  type OutboxEntry,
} from "../../app/outbox";
import { aiLensStatus, checkTextWithAiLens } from "../../app/aiLensService";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "PlaneMode">;

/** Rough wall-clock per packed thread (comments call + media), for the estimate. */
const EST_MS_PER_ITEM = 1500;

const FEED_LIMITS: readonly ChoiceOption<string>[] = [25, 50, 100].map((n) => ({
  id: String(n),
  label: String(n),
}));
const COMMUNITY_LIMITS: readonly ChoiceOption<string>[] = [10, 25, 50].map(
  (n) => ({ id: String(n), label: String(n) }),
);
const AUTO_REFRESH: readonly ChoiceOption<PackPrefs["autoRefresh"]>[] = [
  { id: "off", label: "Off" },
  { id: "onOpen", label: "On open" },
  { id: "background", label: "Background" },
];

/**
 * Plane Mode — pack your reading before a flight, then read (and interact)
 * fully offline. Packing bulk-warms the same caches the app already reads:
 * comments into the shared SWR cache, images into expo-image's disk cache.
 * The packed list below doubles as the offline browsing surface, and the
 * outbox shows what will send when you're back online. Cross-network like
 * everything else: Reddit threads and Lemmy threads pack identically.
 */
export function PlaneModeScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapters, adapterForEntity } = useAdapters();
  const { settings } = useSettings();
  const offline = useOffline();

  // The chosen extent + contexts of the scrape, persisted across launches.
  const [prefs, setPrefsState] = useState<PackPrefs>(() => getPackPrefs());
  const patch = (p: Partial<PackPrefs>) => setPrefsState(setPackPrefs(p));
  const [pickerOpen, setPickerOpen] = useState(false);
  const aiReady = aiLensStatus() === "ready";
  const scope: PackScope = buildPackScope(prefs, aiReady);
  // Packing state is process-wide now (the background refresher can start one
  // too), so read it from the shared store rather than local useState.
  const packState = usePackState();
  const packing = packState.packing;
  const progress = packState.progress;
  const packSource = packState.source;
  const [summary, setSummary] = useState<PackSummary | null>(null);
  const [version, setVersion] = useState(0);
  const stopRef = useRef(false);

  const ready = useAsync(
    () => Promise.all([initReadLater(), initThreadSeries()]).then(() => true),
    [],
  );

  useFocusEffect(
    useCallback(() => {
      setVersion((v) => v + 1);
    }, []),
  );

  const manifest = useMemo(() => {
    void version;
    void packing;
    return getPackManifest();
  }, [version, packing]);
  const outbox = useMemo(() => {
    void version;
    void offline;
    return listOutbox();
  }, [version, offline]);

  const readLaterCount = ready.data ? listReadLater().length : 0;
  const seriesCount = ready.data ? listAllSeries().length : 0;
  const estimate = ready.data ? estimatePackTotal(scope, prefs.feedLimit) : 0;
  const estimateMin = Math.max(
    1,
    Math.ceil((estimate * EST_MS_PER_ITEM) / 60_000),
  );

  const startPack = async () => {
    if (offline) return;
    // Claim the shared slot; bail (with feedback shown elsewhere) if a background
    // refresh is already mid-flight.
    if (!beginPacking("manual")) return;
    stopRef.current = false;
    setSummary(null);
    try {
      await activateKeepAwakeAsync("janus-pack");
    } catch {
      /* keep-awake is best-effort */
    }
    try {
      const result = await runPack(scope, {
        reddit: adapters.reddit,
        lemmy: adapters.lemmy,
        adapterForEntity,
        resolveSort: (adapter, communityId) =>
          resolveCommentSort({
            sorts: adapter.capabilities.sorts.comment,
            preferred: settings.defaultCommentSort,
            communityId,
            rememberCommunitySort: settings.rememberCommunitySort,
          }),
        prefetchImage: (url) => Image.prefetch(url),
        judgeText:
          aiReady && prefs.aiScan
            ? (text) => checkTextWithAiLens(text)
            : undefined,
        feedLimit: prefs.feedLimit,
        onProgress: reportPackProgress,
        shouldStop: () => stopRef.current,
      });
      setSummary(result);
    } finally {
      try {
        void deactivateKeepAwake("janus-pack");
      } catch {
        /* best-effort */
      }
      endPacking();
      setVersion((v) => v + 1);
    }
  };

  // Auto-refresh a stale pack when you open Plane Mode (onOpen or background
  // mode). Runs through the SHARED automatic path — a quiet background-source
  // pack (banner, not the manual takeover); the helper handles the staleness /
  // online / single-slot gates, so these re-runs are safe no-ops.
  useEffect(() => {
    if (!ready.data) return;
    void maybeAutoPack({ adapters, adapterForEntity, settings });
  }, [
    manifest,
    prefs.autoRefresh,
    offline,
    ready.data,
    adapters,
    adapterForEntity,
    settings,
  ]);

  const openPacked = (item: PackedItem) => {
    const post = getPackedPost(item.id);
    if (post) navigation.navigate("Post", { post });
    else
      Alert.alert(
        "Not packed",
        "This thread didn't finish packing — re-pack when you're online.",
      );
  };

  const confirmClear = () => {
    Alert.alert("Clear pack", "Remove all packed threads?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: () => {
          clearPack();
          setVersion((v) => v + 1);
        },
      },
    ]);
  };

  const sendOutboxNow = async () => {
    const result = await drainOutbox(adapterForEntity);
    setVersion((v) => v + 1);
    if (result.failed > 0)
      Alert.alert(
        "Some didn't send",
        `${result.sent} sent, ${result.failed} failed — they'll retry next time.`,
      );
  };

  const items = manifest?.items ?? [];
  const pct =
    progress && progress.phase === "pack" && progress.total > 0
      ? progress.done / progress.total
      : 0;
  const progressText = progress
    ? progress.phase === "gather"
      ? `Gathering… ${progress.title}`
      : `${progress.done} / ${progress.total} · ${progress.title}`
    : "Starting…";
  const summaryText = summary
    ? `${summary.cancelled ? "Stopped early — " : ""}${summary.packed} packed${
        summary.partial > 0 ? `, ${summary.partial} partial` : ""
      }${summary.failed > 0 ? `, ${summary.failed} unreachable` : ""}.`
    : null;

  // VoiceOver (A20): a manual pack runs for minutes behind a takeover —
  // speak its start and each quarter; the summary covers done vs stopped.
  useProgressAnnouncements(
    "Packing",
    packing && packSource === "manual" ? pct : null,
  );
  useAnnounce(summaryText);

  const toggle = (
    label: string,
    hint: string,
    key: "readLater" | "series" | "feedSnapshot" | "includeImages" | "aiScan",
  ) => (
    <ToggleRow
      label={label}
      hint={hint}
      value={prefs[key]}
      onChange={(v) => patch({ [key]: v })}
      disabled={packing}
      testID={`pack-${key}`}
    />
  );

  const outboxLabel = (entry: OutboxEntry): string => {
    if (entry.action.kind === "vote") {
      const v = entry.action.vote;
      return v > 0 ? "Upvote" : v < 0 ? "Downvote" : "Remove vote";
    }
    return `Reply on “${entry.action.postTitle}”`;
  };

  const bgMode = prefs.autoRefresh === "background";
  // Manual packs take over the whole screen, so the only way the pack button
  // is visible while packing is a background refresh in flight.
  const packDisabled = offline || estimate === 0 || packing;

  const header = (
    <View>
      {packing && packSource === "manual" ? (
        <View style={styles.packingWrap}>
          <Wormhole />
          <JText variant="title" style={{ marginTop: 18, textAlign: "center" }}>
            Packing for your flight
          </JText>
          <JText
            variant="small"
            tone="secondary"
            style={{ marginTop: 6, textAlign: "center" }}
          >
            Leave Janus open — about {estimateMin} min. Threads, comments and
            images are coming aboard.
          </JText>
          <View
            {...progressBarA11y(
              "Packing progress",
              pct,
              progress && progress.phase === "pack"
                ? `${progress.done} of ${progress.total} threads`
                : "gathering threads",
            )}
            style={[styles.progressTrack, { backgroundColor: t.colors.border }]}
          >
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: t.colors.accent,
                  width: `${Math.round(pct * 100)}%`,
                },
              ]}
            />
          </View>
          <JText
            variant="small"
            tone="tertiary"
            numberOfLines={1}
            // The bar's value carries the count; "12 / 40" reads badly.
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {progressText}
          </JText>
          <Button
            title="Stop"
            variant="secondary"
            accessibilityLabel="Stop packing"
            onPress={() => {
              stopRef.current = true;
            }}
            style={{ marginTop: t.spacing.lg }}
          />
        </View>
      ) : (
        <View style={{ paddingTop: t.spacing.sm }}>
          {packing && packSource === "background" ? (
            <Banner
              tone="info"
              icon="sync-outline"
              message={
                progress && progress.phase !== "gather"
                  ? `Auto-refreshing… ${progress.done}/${progress.total}`
                  : "Auto-refreshing your pack…"
              }
              style={styles.banner}
              testID="pack-refreshing"
            />
          ) : null}
          {offline ? (
            <Banner
              tone="warning"
              icon="airplane"
              message={`You're offline — your pack is below.${
                outbox.length > 0
                  ? ` ${outbox.length} queued ${
                      outbox.length === 1 ? "action" : "actions"
                    } will send when you're back.`
                  : ""
              }`}
              style={styles.banner}
              testID="pack-offline"
            />
          ) : null}

          <SettingsGroup
            first
            header="What to pack"
            footer="Threads pack with their comments, ready to read with zero signal."
          >
            {toggle(
              `Read Later (${readLaterCount})`,
              "Your queue — the flight reading list",
              "readLater",
            )}
            {toggle(
              `Followed series (${seriesCount})`,
              "Newest edition of each megathread",
              "series",
            )}
            {toggle(
              "Feed snapshot",
              "Top posts from each network's home feed",
              "feedSnapshot",
            )}
            {prefs.feedSnapshot ? (
              <SegmentedRow
                label="Posts per network"
                value={String(prefs.feedLimit)}
                options={FEED_LIMITS}
                onChange={(v) => patch({ feedLimit: Number(v) })}
                disabled={packing}
                testID="pack-feed-limit"
              />
            ) : null}
          </SettingsGroup>

          {/* Specific communities — pack a sub you know you'll want. */}
          <SettingsGroup
            header={`Communities (${prefs.communities.length})`}
            footer={
              prefs.communities.length > 0
                ? "Pack specific communities, beyond the home feed. Tap one to remove it."
                : "Pack specific communities, beyond the home feed."
            }
          >
            {prefs.communities.map((c) => (
              <ListRow
                key={c.id}
                title={c.handle}
                leading={
                  <View
                    style={[
                      styles.dot,
                      {
                        backgroundColor:
                          c.source === "reddit"
                            ? t.colors.reddit
                            : t.colors.lemmy,
                      },
                    ]}
                  />
                }
                accessory={
                  <Icon
                    name="close-circle"
                    size={t.iconSize.md}
                    color={t.colors.textTertiary}
                  />
                }
                disabled={packing}
                onPress={() => setPrefsState(togglePackCommunity(c))}
                accessibilityLabel={`Remove ${c.handle} from the pack`}
              />
            ))}
            {prefs.communities.length > 0 ? (
              <SegmentedRow
                label="Posts per community"
                value={String(prefs.communityLimit)}
                options={COMMUNITY_LIMITS}
                onChange={(v) => patch({ communityLimit: Number(v) })}
                disabled={packing}
                testID="pack-community-limit"
              />
            ) : null}
            <ActionRow
              title="Add a community…"
              icon="add-circle-outline"
              disabled={packing || offline}
              accessibilityLabel="Add a community to the pack"
              onPress={() => setPickerOpen(true)}
              testID="pack-add-community"
            />
          </SettingsGroup>

          <SettingsGroup header="Options">
            {toggle(
              "Include images",
              "Off = text-only pack (faster, smaller)",
              "includeImages",
            )}
            {aiReady
              ? toggle(
                  "AI Lens scan",
                  "Judge posts + top comments while packing — land with chips on",
                  "aiScan",
                )
              : null}
          </SettingsGroup>

          <SettingsGroup
            header="Staying current"
            footer={
              bgMode
                ? "Stays current in the background while you browse — no need to sit on this screen."
                : undefined
            }
          >
            <SegmentedRow
              label="Auto-refresh"
              hint={
                manifest?.packedAt
                  ? `Keep it fresh when stale (over 6 hours). Packed ${spokenRelativeTime(manifest.packedAt)}.`
                  : "Re-pack automatically once the pack is over 6 hours old"
              }
              value={prefs.autoRefresh}
              options={AUTO_REFRESH}
              onChange={(v) => patch({ autoRefresh: v })}
              disabled={packing}
              testID="pack-auto-refresh"
            />
          </SettingsGroup>

          <Button
            title={
              packing
                ? "Auto-refreshing your pack…"
                : bgMode
                  ? `Refresh now · ~${estimate} items`
                  : `Pack for flight · ~${estimate} items · ~${estimateMin} min`
            }
            icon={bgMode ? "refresh" : "airplane"}
            loading={packing}
            disabled={packDisabled}
            fullWidth
            haptic="medium"
            accessibilityLabel={
              packing
                ? "Refreshing the pack"
                : bgMode
                  ? "Refresh pack now"
                  : "Pack for flight"
            }
            onPress={() => void startPack()}
            style={styles.packBtn}
            testID="pack-start"
          />

          {summary ? (
            <JText
              variant="small"
              tone="secondary"
              style={{ textAlign: "center", marginBottom: t.spacing.sm }}
            >
              {summaryText}
            </JText>
          ) : null}

          {outbox.length > 0 ? (
            <SettingsGroup
              header="Outbox — sends when you're online"
              headerAction={
                offline
                  ? undefined
                  : { label: "Send now", onPress: () => void sendOutboxNow() }
              }
            >
              {outbox.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={outboxLabel(entry)}
                  subtitle={
                    entry.status === "failed"
                      ? `Failed — will retry. ${entry.error ?? ""}`.trim()
                      : undefined
                  }
                  icon={
                    entry.action.kind === "vote"
                      ? "arrow-up-circle-outline"
                      : "chatbubble-ellipses-outline"
                  }
                  iconTint={
                    entry.status === "failed" ? t.colors.danger : undefined
                  }
                  accessory={
                    <IconButton
                      icon="close-circle"
                      size="sm"
                      tone="tertiary"
                      label="Discard queued action"
                      onPress={() => {
                        removeOutboxEntry(entry.id);
                        setVersion((v) => v + 1);
                      }}
                    />
                  }
                />
              ))}
            </SettingsGroup>
          ) : null}

          {manifest && items.length > 0 ? (
            // Spoken form on screen too: "PACKED 5M" read as "5 meters" (A9).
            <SectionHeader
              title={`Packed ${spokenRelativeTime(manifest.packedAt)}`}
            />
          ) : null}
        </View>
      )}
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="Plane Mode"
        back={() => navigation.goBack()}
        testID="plane-mode-header"
        actions={
          items.length > 0 && !packing
            ? [
                {
                  icon: "trash-outline",
                  label: "Clear pack",
                  tone: "secondary",
                  onPress: confirmClear,
                },
              ]
            : undefined
        }
      />

      <FlashList
        data={packing ? [] : items}
        keyExtractor={(i) => i.id}
        ListHeaderComponent={header}
        renderItem={({ item, index }) => (
          <PackedRow
            item={item}
            position={
              items.length === 1
                ? "only"
                : index === 0
                  ? "first"
                  : index === items.length - 1
                    ? "last"
                    : "middle"
            }
            onPress={() => openPacked(item)}
          />
        )}
        ListEmptyComponent={
          packing ? null : (
            <EmptyView
              title="No pack yet"
              detail="Choose what to bring and pack before you board — threads, comments and images, readable with zero signal."
              icon="airplane-outline"
            />
          )
        }
        contentContainerStyle={{ ...readable, paddingBottom: 40 }}
      />

      {pickerOpen ? (
        <CommunityPicker
          adapters={adapters}
          scope="all"
          onSelect={(sel) => {
            if (sel && sel !== "subscribed") {
              setPrefsState(
                togglePackCommunity({
                  id: sel.id,
                  handle: sel.handle,
                  source: sel.source,
                }),
              );
            }
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </View>
  );
}

/** One packed thread, drawn as a row of an inset-grouped card. */
function PackedRow({
  item,
  position,
  onPress,
}: {
  item: PackedItem;
  position: RowPosition;
  onPress: () => void;
}) {
  const t = useTheme();
  const r = t.radius.md;
  const corners: ViewStyle | null =
    position === "first"
      ? { borderTopLeftRadius: r, borderTopRightRadius: r }
      : position === "last"
        ? { borderBottomLeftRadius: r, borderBottomRightRadius: r }
        : position === "only"
          ? { borderRadius: r }
          : null;
  const separator = position === "first" || position === "middle";
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}. ${item.source === "reddit" ? "Reddit" : "Lemmy"}, ${item.community}, ${spokenQuantity(item.commentCount, "comment")}${
        item.status === "packed" ? "" : `, ${item.status}`
      }`}
      accessibilityHint="Opens the packed thread"
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.card,
          marginHorizontal: t.spacing.lg,
          paddingHorizontal: t.spacing.lg,
        },
        corners,
      ]}
    >
      <View style={styles.rowMeta}>
        <View
          style={[
            styles.dot,
            {
              backgroundColor:
                item.source === "reddit" ? t.colors.reddit : t.colors.lemmy,
            },
          ]}
        />
        <JText
          variant="small"
          tone="secondary"
          numberOfLines={1}
          style={{ flexShrink: 1 }}
        >
          {item.community}
        </JText>
        <View style={{ flex: 1 }} />
        <Ionicons
          name="chatbubble-outline"
          size={12}
          color={t.colors.textTertiary}
        />
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginLeft: spacing.xs }}
        >
          {compactNumber(item.commentCount)}
        </JText>
        {item.status !== "packed" ? (
          <JText variant="small" tone="tertiary" style={{ marginLeft: 6 }}>
            {item.status === "partial" ? "partial" : "failed"}
          </JText>
        ) : null}
      </View>
      <JText
        variant="body"
        numberOfLines={2}
        style={{ marginTop: spacing.xxs }}
      >
        {item.title}
      </JText>
      {separator ? (
        <View
          pointerEvents="none"
          style={[
            styles.separator,
            { left: t.spacing.lg, backgroundColor: t.colors.border },
          ]}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  packingWrap: {
    alignItems: "center",
    paddingHorizontal: spacing.xxl,
    paddingTop: 28,
    paddingBottom: spacing.lg,
  },
  progressTrack: {
    height: 4,
    borderRadius: radius.pill,
    alignSelf: "stretch",
    marginTop: 18,
    marginBottom: spacing.sm,
    overflow: "hidden",
  },
  progressFill: { height: 4, borderRadius: radius.pill },
  banner: { marginHorizontal: spacing.lg, marginBottom: spacing.sm },
  packBtn: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.xl,
    marginBottom: spacing.md,
  },
  row: { paddingVertical: 10, minHeight: 44 },
  rowMeta: { flexDirection: "row", alignItems: "center" },
  dot: { width: 8, height: 8, borderRadius: radius.pill, marginRight: 6 },
  separator: {
    position: "absolute",
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});

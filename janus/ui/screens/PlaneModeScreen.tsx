import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, StyleSheet, View } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Paths } from "expo-file-system";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useSettings } from "../SettingsContext";
import { useAsync, useOffline, usePackState } from "../hooks";
import { spacing, useTheme } from "../theme";
import { useAnnounce } from "../a11y";
import { useProgressAnnouncements } from "../progressA11y";
import { Icon } from "../components/Icon";
import { EmptyView } from "../components/StateViews";
import { JText } from "../components/JText";
import { Button } from "../components/Button";
import { ScreenHeader } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import { SettingsGroup } from "../components/ListGroup";
import { ListRow } from "../components/ListRow";
import { Banner } from "../components/Banner";
import { showToast } from "../components/Toast";
import {
  ActionRow,
  SegmentedRow,
  ToggleRow,
  type ChoiceOption,
} from "../components/SettingRows";
import {
  SettingsHighlightProvider,
  useSettingsReveal,
} from "../components/settingsHighlight";
import { CommunityPicker } from "../components/CommunityPicker";
import {
  maybeAutoPack,
  maybeExpirePack,
  stopAutoPack,
} from "../backgroundPack";
import { packSummaryMessage } from "../planeCopy";
import { browsingBytes, confirmClearBrowsing } from "../confirmClearBrowsing";
import { initReadLater, listReadLater } from "../../app/readLater";
import { initThreadSeries, listAllSeries } from "../../app/threadSeries";
import {
  excludeFrequentCommunity,
  getPackPrefs,
  subscribePackPrefs,
  restoreFrequentCommunities,
  setPackPrefs,
  togglePackCommunity,
  PACK_BUDGETS_MB,
  PACK_COMMUNITY_LIMITS,
  PACK_FEED_LIMITS,
  PACK_FREQUENT_LIMITS,
  PACK_REFRESH_LABELS,
  PACK_SORT_LABELS,
  type PackPrefs,
} from "../../app/packPrefs";
import {
  excludedFavorites,
  favoritePoolSize,
  loadPackCommunities,
  loadPackFavorites,
  manualPicks,
  resolvePackCommunities,
  type ResolvedPackCommunity,
} from "../../app/packCommunities";
import { buildPackScope, estimatePackTotal } from "../../app/packer";
import {
  bytesPerThread,
  estimatePack,
  formatBytes,
  manifestFreshness,
  planSmartPack,
  MB,
} from "../../app/packPlanner";
import {
  clearPack,
  getPackedPost,
  packBreakdown,
  packContentAt,
  packImagesOnCache,
  packStats,
  removePackedItem,
  type PackedItem,
} from "../../app/offlinePack";
import { drainOutbox, outboxMayHavePosted } from "../../app/outbox";
import { aiLensStatus } from "../../app/aiLensService";
import { useReadableInsets } from "../layout";
import { sourceTint } from "../sourceLook";
import type { SourceKind } from "../../core/ids";
import { usePackManifest, useOutboxEntries } from "./plane/usePlaneData";
import { usePackRunner } from "./plane/usePackRunner";
import { PackingProgress } from "./plane/PackingProgress";
import { PackSummaryCard } from "./plane/PackSummaryCard";
import { FlightReadyCard, budgetLabel } from "./plane/FlightReadyCard";
import { PreflightChecklist } from "./plane/PreflightChecklist";
import { OutboxSection } from "./plane/OutboxSection";
import { StorageSection } from "./plane/StorageSection";
import { PackedRow } from "./plane/PackedRow";

type Props = NativeStackScreenProps<RootStackParamList, "PlaneMode">;

const FEED_LIMITS: readonly ChoiceOption<string>[] = PACK_FEED_LIMITS.map(
  (n) => ({ id: String(n), label: String(n) }),
);
const COMMUNITY_LIMITS: readonly ChoiceOption<string>[] =
  PACK_COMMUNITY_LIMITS.map((n) => ({ id: String(n), label: String(n) }));
const FREQUENT_LIMITS: readonly ChoiceOption<string>[] =
  PACK_FREQUENT_LIMITS.map((n) => ({ id: String(n), label: String(n) }));
const AUTO_REFRESH: readonly ChoiceOption<PackPrefs["autoRefresh"]>[] = (
  ["off", "onOpen", "background"] as const
).map((id) => ({ id, label: PACK_REFRESH_LABELS[id] }));
const PACK_SORTS: readonly ChoiceOption<PackPrefs["packSort"]>[] = (
  ["mix", "hot", "topDay", "topWeek"] as const
).map((id) => ({ id, label: PACK_SORT_LABELS[id] }));
const PACK_SORT_FOOTER: Record<PackPrefs["packSort"], string> = {
  mix: "Half Top this week, half Hot: the week's best threads plus what's live now.",
  hot: "What's live right now. Newer threads, often with fewer comments yet.",
  topDay: "Today's best threads, with their discussions already filled in.",
  topWeek:
    "The week's best threads: settled discussions, made for reading offline.",
};
const SIZE_LIMITS: readonly ChoiceOption<string>[] = [
  { id: "0", label: "No limit" },
  ...PACK_BUDGETS_MB.map((mb) => ({ id: String(mb), label: budgetLabel(mb) })),
];
/** The flight card's budget when the user hasn't picked one. */
const DEFAULT_SMART_BUDGET_MB = 250;

const AUTO_REFRESH_FOOTER: Record<PackPrefs["autoRefresh"], string> = {
  off: "Janus only packs when you tap Pack. A pack that gets cut off waits for you to tap Continue.",
  onOpen:
    "Opening Plane Mode finishes a pack that got cut off, and refreshes one over 6 hours old.",
  background:
    "While you're using Janus, a pack that got cut off finishes itself once you're back online, and one over 6 hours old refreshes quietly. Nothing runs while Janus is closed.",
};

function freeDiskBytes(): number | null {
  try {
    const n = (Paths as unknown as { availableDiskSpace?: number })
      .availableDiskSpace;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** Reddit/Lemmy colour dot leading a community row. */
function SourceDot({ source }: { source: string }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.dot,
        {
          borderRadius: t.radius.pill,
          backgroundColor: sourceTint(t.colors, source as SourceKind),
        },
      ]}
    />
  );
}

/** "Read Later, Saved, your feed and 6 favorite communities" */
function contentsLine(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "Your feed";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * Plane Mode — pack your reading before a flight, then read (and interact)
 * fully offline. Packing bulk-warms the same caches the app already reads:
 * comments into the shared SWR cache, images into expo-image's disk cache.
 *
 * Top to bottom: what's onboard (summary + Continue), the one-tap "Get ready
 * for a flight" plan sized to a budget, a pre-flight checklist, the fine
 * controls, what's waiting to send, storage, and the packed threads
 * themselves (tap to read, long-press to remove). Cross-network like
 * everything else: Reddit threads and Lemmy threads pack identically.
 */
export function PlaneModeScreen({ navigation, route }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  // A Settings search hit: every option is in the list's header.
  const listRef = useRef<FlashListRef<PackedItem>>(null);
  const headerRef = useRef<View>(null);
  const reveal = useSettingsReveal(
    route?.params?.highlight,
    headerRef,
    (offset, animated) => listRef.current?.scrollToOffset({ offset, animated }),
  );
  const { adapters, adapterForEntity, manager } = useAdapters();
  const { settings } = useSettings();
  const offline = useOffline();

  // The chosen extent + contexts of the scrape, persisted across launches.
  const [prefs, setPrefsState] = useState<PackPrefs>(() => getPackPrefs());
  const patch = (p: Partial<PackPrefs>) => setPrefsState(setPackPrefs(p));
  useEffect(() => subscribePackPrefs(() => setPrefsState(getPackPrefs())), []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const aiReady = aiLensStatus() === "ready";
  // Packing state is process-wide (the background refresher can start one
  // too), so read it from the shared store rather than local useState.
  const packState = usePackState();
  const { packing, progress, source: packSource } = packState;
  const runner = usePackRunner();
  const signedIn = manager?.signedInAdapters() ?? [];
  const [storageTick, setStorageTick] = useState(0);

  const ready = useAsync(
    () => Promise.all([initReadLater(), initThreadSeries()]).then(() => true),
    [],
  );
  // Favorites (pins + Frequent), re-read on every focus so the auto-included
  // communities follow your reading; resolution itself is pure (instant on
  // exclude / limit changes). Every pack run resolves fresh again.
  const [focusTick, setFocusTick] = useState(0);
  const poolSize = favoritePoolSize(prefs);
  const favorites = useAsync(
    () => loadPackFavorites(prefs),
    [focusTick, prefs.includeFrequent, poolSize],
  );
  const favoriteList = useMemo(() => favorites.data ?? [], [favorites.data]);
  const resolved = useMemo(
    () => resolvePackCommunities(prefs, favoriteList),
    [prefs, favoriteList],
  );
  const autoPicks = resolved.filter((c) => c.origin !== "manual");
  const leftOut = excludedFavorites(prefs, favoriteList).length;

  useFocusEffect(
    useCallback(() => {
      // Auto-delete (online only) before anything reads the manifest.
      maybeExpirePack();
      setStorageTick((n) => n + 1);
      setFocusTick((n) => n + 1);
    }, []),
  );

  const manifest = usePackManifest();
  const outbox = useOutboxEntries();
  const toSend = outbox.filter((e) => !outboxMayHavePosted(e)).length;
  const items = manifest?.items ?? [];
  const stats = useMemo(() => packStats(items), [items]);
  const groups = useMemo(() => packBreakdown(items), [items]);
  const perThread = useMemo(() => bytesPerThread(items), [items]);
  const openSession =
    manifest?.session && !manifest.session.complete ? manifest.session : null;
  const now = Date.now();

  const readLaterCount = ready.data ? listReadLater().length : 0;
  const seriesCount = ready.data ? listAllSeries().length : 0;

  // --- The one-tap plan, sized to the chosen budget ------------------------
  const smartBudgetMB = prefs.budgetMB || DEFAULT_SMART_BUDGET_MB;
  // Its communities are the resolved list (manual picks, then auto-included
  // favorites when that's on) — trimmed to the budget by the plan.
  const planFor = useCallback(
    (list: ResolvedPackCommunity[]) =>
      planSmartPack({
        budgetMB: smartBudgetMB,
        favorites: list.filter((c) => c.origin !== "manual"),
        current: list.filter((c) => c.origin === "manual"),
        readLaterCount,
        seriesCount,
        savedSources: prefs.saved ? signedIn.length : 0,
        perThread,
      }),
    [
      smartBudgetMB,
      readLaterCount,
      seriesCount,
      prefs.saved,
      signedIn.length,
      perThread,
    ],
  );
  const plan = useMemo(() => planFor(resolved), [planFor, resolved]);
  const planPrefs: PackPrefs = { ...prefs, ...plan };
  const savedOpts = { savedSources: signedIn.length };
  const smartEstimate = estimatePack({
    threads: ready.data
      ? estimatePackTotal(
          buildPackScope(planPrefs, aiReady),
          planPrefs.feedLimit,
          savedOpts,
        )
      : 0,
    includeImages: planPrefs.includeImages,
    perThread,
    budgetBytes: smartBudgetMB * MB,
  });
  const contents = contentsLine(
    [
      readLaterCount > 0 ? "Read Later" : "",
      planPrefs.saved && signedIn.length > 0 ? "Saved" : "",
      seriesCount > 0 ? "followed series" : "",
      "your feed",
      planPrefs.communities.length > 0
        ? `${planPrefs.communities.length} favorite ${
            planPrefs.communities.length === 1 ? "community" : "communities"
          }`
        : "",
    ].filter(Boolean),
  );

  // --- The hand-tuned pack ---------------------------------------------------
  // Estimated over the resolved list, so auto-included favorites count.
  const customEstimate = estimatePack({
    threads: ready.data
      ? estimatePackTotal(
          buildPackScope(prefs, aiReady, resolved),
          prefs.feedLimit,
          savedOpts,
        )
      : 0,
    includeImages: prefs.includeImages,
    perThread,
    budgetBytes: prefs.budgetMB ? prefs.budgetMB * MB : undefined,
  });

  const packSmart = async () => {
    // Re-resolve at press time (fresh favorites), then pack exactly the
    // planned list. Only manual picks persist — auto-included favorites are
    // never baked into your hand-picked list, so later packs keep following
    // your habits.
    const fresh = planFor(await loadPackCommunities(prefs));
    const next = setPackPrefs({
      ...fresh,
      communities: manualPicks(fresh.communities),
    });
    setPrefsState(next);
    void runner.start(next, { communities: fresh.communities });
  };

  const excludeAuto = (c: ResolvedPackCommunity) => {
    setPrefsState(excludeFrequentCommunity(c.id));
    showToast({
      message: `${c.handle} won't be packed automatically`,
      icon: "remove-circle-outline",
      action: {
        label: "Undo",
        onPress: () => setPrefsState(restoreFrequentCommunities(c.id)),
      },
    });
  };

  // "Pack for a flight" (home-screen quick action → janus://plane?pack=1):
  // run the one-tap pack once the plan's inputs have loaded. Online only, and
  // never on top of a pack already running.
  const startPack = route?.params?.startPack === true;
  const startedFromRoute = React.useRef(false);
  useEffect(() => {
    if (!startPack || startedFromRoute.current || !ready.data) return;
    startedFromRoute.current = true;
    navigation.setParams({ startPack: undefined });
    if (offline || packing) return;
    void packSmart();
  }, [startPack, ready.data]);

  // Auto-refresh a stale pack when you open Plane Mode (onOpen or background
  // mode). Runs through the SHARED automatic path — a quiet background-source
  // pack (banner, not the manual takeover); the helper handles the staleness /
  // online / single-slot gates, so these re-runs are safe no-ops.
  useEffect(() => {
    if (!ready.data) return;
    void maybeAutoPack({
      adapters,
      adapterForEntity,
      settings,
      signedIn: manager?.signedInAdapters(),
    });
  }, [
    manifest?.packedAt,
    prefs.autoRefresh,
    offline,
    ready.data,
    adapters,
    adapterForEntity,
    settings,
    manager,
  ]);

  const openPacked = (item: PackedItem) => {
    const post = item.status === "failed" ? null : getPackedPost(item.id);
    if (post) navigation.navigate("Post", { post });
    else
      Alert.alert(
        "Not in your pack",
        "This thread couldn't be reached while packing. Refresh the pack when you're online to try again.",
      );
  };

  const confirmRemoveItem = (item: PackedItem) =>
    Alert.alert("Remove from pack?", item.title, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => removePackedItem(item.id),
      },
    ]);

  const confirmDeletePack = () =>
    Alert.alert(
      "Delete pack?",
      `Removes ${stats.threads} packed thread${stats.threads === 1 ? "" : "s"} and their saved images. Your recent browsing isn't affected.${
        prefs.keepPack
          ? " Janus also stops keeping a pack on its own (turn it back on under Staying current)."
          : ""
      }`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            clearPack();
            // Deleting means you don't want one now: don't quietly rebuild it.
            if (prefs.keepPack) patch({ keepPack: false });
            setStorageTick((n) => n + 1);
          },
        },
      ],
    );

  const sendOutboxNow = () => void drainOutbox(adapterForEntity, "manual");

  // Storage numbers (re-measured on focus and after a clear/pack).
  const storage = useMemo(() => {
    void storageTick;
    void packing;
    return {
      browsingBytes: browsingBytes(items),
      freeBytes: freeDiskBytes(),
    };
  }, [storageTick, packing, items]);

  const summaryText = runner.summary
    ? packSummaryMessage(runner.summary)
    : null;
  const manualPacking = packing && packSource === "manual";
  // What blocks the pack buttons: a manual pack (or one being handed the
  // slot). An automatic refresh doesn't — pressing Pack takes over from it.
  const packBusy = manualPacking || runner.starting;
  const pct =
    progress && progress.phase === "pack" && progress.total > 0
      ? progress.done / progress.total
      : 0;
  // VoiceOver (A20): a manual pack runs for minutes behind a takeover —
  // speak its start and each quarter; the summary covers done vs stopped.
  useProgressAnnouncements("Packing", manualPacking ? pct : null);
  useAnnounce(summaryText);

  const toggle = (
    label: string,
    hint: string,
    key:
      | "readLater"
      | "saved"
      | "series"
      | "feedSnapshot"
      | "includeImages"
      | "aiScan"
      | "autoOnCellular"
      | "keepPack",
    off = false,
  ) => (
    <ToggleRow
      label={label}
      hint={hint}
      value={prefs[key]}
      onChange={(v) => patch({ [key]: v })}
      disabled={packing || off}
      testID={`pack-${key}`}
    />
  );

  const autoOff = prefs.autoRefresh === "off";

  const customSummary = `~${customEstimate.threads} threads · ~${formatBytes(
    customEstimate.bytes,
  )} · ~${customEstimate.minutes} min`;

  const header = manualPacking ? (
    <PackingProgress
      progress={progress}
      onStop={runner.stop}
      onBrowse={() =>
        navigation.canGoBack()
          ? navigation.goBack()
          : navigation.navigate("Feed")
      }
    />
  ) : (
    <View
      ref={headerRef}
      collapsable={false}
      style={{ paddingTop: t.spacing.sm }}
    >
      {packing && packSource === "background" ? (
        <Banner
          tone="info"
          icon="sync-outline"
          message={
            progress && progress.phase !== "gather"
              ? `Refreshing your pack… ${progress.done} of ${progress.total}`
              : "Refreshing your pack…"
          }
          secondaryAction={{ label: "Stop", onPress: () => stopAutoPack() }}
          style={styles.banner}
          testID="pack-refreshing"
        />
      ) : null}
      {offline ? (
        <Banner
          tone="warning"
          icon="airplane"
          message={
            items.length > 0
              ? `You're offline — open any feed to read your pack, or pick a thread below.${
                  toSend > 0
                    ? ` ${toSend} queued ${
                        toSend === 1 ? "action" : "actions"
                      } will send when you're back.`
                    : ""
                }`
              : "You're offline. Packing needs a connection — feeds and threads you've browsed recently still open."
          }
          style={styles.banner}
          testID="pack-offline"
        />
      ) : null}

      {manifest && (items.length > 0 || openSession) ? (
        <PackSummaryCard
          packedAt={packContentAt(manifest)}
          stats={stats}
          freshness={manifestFreshness(manifest, now)}
          imagesOnCache={packImagesOnCache(items)}
          openSession={openSession}
          offline={offline}
          busy={packBusy}
          autoContinues={prefs.autoRefresh === "background"}
          refreshing={packing && packSource === "background"}
          onContinue={() => void runner.start(prefs, { resume: true })}
          onRefresh={() => void runner.start(prefs)}
        />
      ) : null}

      <FlightReadyCard
        budgetMB={smartBudgetMB}
        onBudget={(mb) => patch({ budgetMB: mb })}
        estimate={smartEstimate}
        contents={contents}
        includeImages={planPrefs.includeImages}
        offline={offline}
        busy={packBusy}
        onPack={() => void packSmart()}
      />

      <PreflightChecklist
        state={{
          includeImages: planPrefs.includeImages,
          aiScanWanted: prefs.aiScan,
          aiReady,
          freeBytes: storage.freeBytes,
          plannedBytes: smartEstimate.bytes,
          outboxCount: toSend,
        }}
        onOpenAiLens={() => navigation.navigate("AiLens")}
      />

      <SectionHeader title="Customize" />
      <SettingsGroup
        first
        header="What to pack"
        footer="Threads pack with the comments they open with, ready to read with zero signal. Posts your mutes and filters hide are left out. To pack one specific thread, add it to Read Later."
      >
        {toggle(
          `Read Later (${readLaterCount})`,
          "Your queue — the flight reading list",
          "readLater",
        )}
        {signedIn.length > 0
          ? toggle("Saved posts", "What you've saved on your accounts", "saved")
          : null}
        {toggle(
          `Followed series (${seriesCount})`,
          "Newest edition of each megathread",
          "series",
        )}
        {toggle(
          "Feed snapshot",
          "Posts from each network's home feed",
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

      {/* Specific communities — pack a sub you know you'll want — plus your
          favorites, auto-included (packCommunities.ts). */}
      <SettingsGroup
        header={`Communities (${resolved.length})`}
        testID="pack-communities"
        footer={
          <View style={[styles.footer, { paddingHorizontal: t.spacing.lg }]}>
            <JText variant="small" tone="tertiary">
              {prefs.includeFrequent
                ? "Your pinned and most-read communities are added automatically after your own picks, and the list updates as your reading changes. Tap one to leave it out."
                : prefs.communities.length > 0
                  ? "Pack specific communities, beyond the home feed. Tap one to remove it."
                  : "Pack specific communities, beyond the home feed."}
            </JText>
            {prefs.includeFrequent && prefs.excludedFrequent.length > 0 ? (
              <Button
                title={
                  leftOut > 0
                    ? `Restore excluded (${leftOut})`
                    : "Restore excluded"
                }
                variant="ghost"
                size="sm"
                icon="refresh-outline"
                disabled={packing}
                accessibilityLabel={
                  leftOut > 0
                    ? `Restore ${leftOut} excluded ${
                        leftOut === 1 ? "community" : "communities"
                      }`
                    : "Restore excluded communities"
                }
                hint="Lets them be packed automatically again"
                onPress={() => setPrefsState(restoreFrequentCommunities())}
                style={styles.restore}
                testID="pack-restore-excluded"
              />
            ) : null}
          </View>
        }
      >
        {prefs.communities.map((c) => (
          <ListRow
            key={c.id}
            title={c.handle}
            leading={<SourceDot source={c.source} />}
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
        {autoPicks.map((c) => {
          const kind = c.origin === "pinned" ? "Pinned" : "Frequent";
          return (
            <ListRow
              key={`auto-${c.id}`}
              title={c.handle}
              subtitle={`${kind} · auto`}
              leading={<SourceDot source={c.source} />}
              accessory={
                <Icon
                  name="remove-circle-outline"
                  size={t.iconSize.md}
                  color={t.colors.textTertiary}
                />
              }
              disabled={packing}
              onPress={() => excludeAuto(c)}
              accessibilityLabel={`${c.handle}, ${kind.toLowerCase()}, added automatically`}
              hint="Double-tap to leave it out of the pack"
              testID={`pack-auto-${c.id}`}
            />
          );
        })}
        <ActionRow
          title="Add a community…"
          icon="add-circle-outline"
          disabled={packing || offline}
          accessibilityLabel="Add a community to the pack"
          onPress={() => setPickerOpen(true)}
          testID="pack-add-community"
        />
        <ToggleRow
          label="Include my frequent communities"
          hint="Pinned and most-read, from the sidebar"
          value={prefs.includeFrequent}
          onChange={(v) => patch({ includeFrequent: v })}
          disabled={packing}
          testID="pack-includeFrequent"
        />
        {prefs.includeFrequent ? (
          <SegmentedRow
            label="Frequent communities"
            value={String(prefs.frequentLimit)}
            options={FREQUENT_LIMITS}
            onChange={(v) => patch({ frequentLimit: Number(v) })}
            disabled={packing}
            testID="pack-frequent-limit"
          />
        ) : null}
        {resolved.length > 0 ? (
          <SegmentedRow
            label="Posts per community"
            value={String(prefs.communityLimit)}
            options={COMMUNITY_LIMITS}
            onChange={(v) => patch({ communityLimit: Number(v) })}
            disabled={packing}
            testID="pack-community-limit"
          />
        ) : null}
      </SettingsGroup>

      {prefs.feedSnapshot || resolved.length > 0 ? (
        <SettingsGroup
          header="Which posts"
          footer={`${PACK_SORT_FOOTER[prefs.packSort]} Used for your feed and every community, over their own sorts.`}
        >
          <SegmentedRow
            label="Sort"
            value={prefs.packSort}
            options={PACK_SORTS}
            onChange={(v) => patch({ packSort: v })}
            disabled={packing}
            testID="pack-sort"
          />
        </SettingsGroup>
      ) : null}

      <SettingsGroup
        header="Options"
        footer={
          prefs.budgetMB
            ? `A ceiling, not a target: packing stops if the pack reaches ${budgetLabel(prefs.budgetMB)} (Read Later and Saved come first). These settings come to about ${formatBytes(customEstimate.bytes)}.`
            : undefined
        }
      >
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
        <SegmentedRow
          label="Max size"
          value={String(prefs.budgetMB)}
          options={SIZE_LIMITS}
          onChange={(v) => patch({ budgetMB: Number(v) })}
          disabled={packing}
          testID="pack-size-limit"
        />
      </SettingsGroup>

      <SettingsGroup
        header="Staying current"
        footer={AUTO_REFRESH_FOOTER[prefs.autoRefresh]}
      >
        <SegmentedRow
          label="Auto-refresh"
          value={prefs.autoRefresh}
          options={AUTO_REFRESH}
          onChange={(v) => patch({ autoRefresh: v })}
          disabled={packing}
          testID="pack-auto-refresh"
        />
        {toggle(
          "Keep a pack on my phone",
          autoOff
            ? "Turn on Auto-refresh to use this."
            : "With no pack, Janus builds one on Wi-Fi while you browse",
          "keepPack",
          autoOff,
        )}
        {toggle(
          "Refresh on cellular",
          autoOff
            ? "Turn on Auto-refresh to use this."
            : "Off = routine refreshes wait for Wi-Fi. Finishing a cut-off pack always goes ahead.",
          "autoOnCellular",
          autoOff,
        )}
      </SettingsGroup>

      <Button
        title={
          offline
            ? "Connect to pack"
            : `Pack with these settings · ${customSummary}`
        }
        variant="secondary"
        icon="airplane-outline"
        loading={packBusy}
        disabled={offline || packBusy || customEstimate.threads === 0}
        fullWidth
        haptic="medium"
        accessibilityLabel={`Pack with these settings, ${customSummary.replace(/~/g, "about ")}`}
        onPress={() => void runner.start(prefs)}
        style={styles.packBtn}
        testID="pack-start"
      />

      <OutboxSection
        entries={outbox}
        offline={offline}
        onSendNow={sendOutboxNow}
      />

      <StorageSection
        packBytes={stats.bytes}
        groups={groups}
        browsingBytes={storage.browsingBytes}
        expireDays={prefs.expireDays}
        onExpireDays={(d) => patch({ expireDays: d })}
        onClearBrowsing={() =>
          confirmClearBrowsing(() => setStorageTick((n) => n + 1))
        }
        onDeletePack={confirmDeletePack}
        disabled={packing}
      />

      {items.length > 0 ? (
        <SectionHeader
          title={`Packed threads (${items.length})`}
          testID="pack-list-header"
        />
      ) : null}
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
                  label: "Delete pack",
                  tone: "secondary",
                  onPress: confirmDeletePack,
                },
              ]
            : undefined
        }
      />

      <FlashList
        data={manualPacking ? [] : items}
        keyExtractor={(i) => i.id}
        ref={listRef}
        ListHeaderComponent={
          <SettingsHighlightProvider value={reveal}>
            {header}
          </SettingsHighlightProvider>
        }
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
            onLongPress={() => confirmRemoveItem(item)}
          />
        )}
        ListEmptyComponent={
          manualPacking ? null : (
            <EmptyView
              title="No pack yet"
              detail="Pick a size above and pack before you board — threads, comments and images, readable with zero signal."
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
          toRead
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

const styles = StyleSheet.create({
  fill: { flex: 1 },
  banner: { marginHorizontal: spacing.lg, marginBottom: spacing.sm },
  packBtn: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    marginBottom: spacing.md,
  },
  dot: { width: 8, height: 8, marginRight: 6 },
  footer: { marginTop: spacing.sm },
  restore: { alignSelf: "flex-start", marginTop: spacing.xs },
});

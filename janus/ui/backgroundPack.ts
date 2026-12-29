import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { Image } from "expo-image";
import { File } from "expo-file-system";

import { useAdapters, type AdapterMap } from "./AdapterContext";
import { useSettings } from "./SettingsContext";
import { picturesIn } from "./components/Markdown";
import { showToast } from "./components/Toast";
import { isFiltered } from "./postFilters";
import type { SourceAdapter } from "../core/adapter";
import type { SourceKind } from "../core/ids";
import type { JanusSettings } from "../app/settingsStore";
import { isOffline, isOnCellular, subscribeOffline } from "../app/offline";
import { getPackPrefs, type PackPrefs } from "../app/packPrefs";
import {
  clearPack,
  getPackManifest,
  openPackSession,
} from "../app/offlinePack";
import {
  runPack,
  trackPackRun,
  type PackDeps,
  type PackProgress,
} from "../app/packer";
import { trackError } from "../app/analytics";
import { resolvePackScope } from "../app/packCommunities";
import { shouldAutoRefresh } from "../app/packAutoRefresh";
import { shouldExpirePack } from "../app/packPlanner";
import {
  beginPacking,
  endPacking,
  getPackState,
  reportPackProgress,
  isPackingNow,
  waitForPackIdle,
} from "../app/packLock";
import {
  resolveCommentSort,
  resolveFeedSort,
  resolveFeedWindow,
} from "../app/commentSortResolve";
import { aiLensStatus } from "../app/aiLensService";
import { aiQueue, createLaneJudge } from "../app/aiLensQueue";
import { noteAiVerdict, type AiStrikeSubject } from "../app/aiLensAutoMute";
import {
  aiLensFastPath,
  readConditions,
  throttleFor,
} from "../app/aiLensConditions";
import { onOutboxDrained, type DrainResult } from "../app/outbox";
import type { AiLensResult } from "../app/aiLens";
import { storePackImage } from "../app/packImages";
import { atPriority, type RequestPriority } from "../core/requestBudget";

// How often we re-check staleness while you're using the app. The 6h staleness
// gate means almost every check is a cheap no-op (read a timestamp, compare) —
// in practice this packs about once per 6h of active use, plus on each return
// to the foreground.
const CHECK_INTERVAL_MS = 15 * 60 * 1000;
// Let launch settle (don't fight the first feed load) before the first check.
const INITIAL_DELAY_MS = 45 * 1000;

/** What every pack run needs from the app (adapters, accounts, settings). */
export interface PackContext {
  adapters: AdapterMap;
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter;
  settings: JanusSettings;
  /** Signed-in adapters (Saved posts + feed-cache seeding). */
  signedIn?: SourceAdapter[];
}

/** On-disk size of a prefetched image (null when the cache can't say). */
async function imageBytesOnDisk(url: string): Promise<number | null> {
  try {
    const path = await Image.getCachePathAsync(url);
    if (!path) return null;
    const file = new File(path.startsWith("file://") ? path : `file://${path}`);
    return file.size || null;
  } catch {
    return null;
  }
}

/** Resolves once the app is in the foreground (immediately if it is). */
export function whenForeground(): Promise<void> {
  if (AppState.currentState === "active") return Promise.resolve();
  return new Promise((resolve) => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        sub.remove();
        resolve();
      }
    });
  });
}

/**
 * The PackDeps both pack paths share (manual button + automatic refresher), so
 * they can't drift: comment-sort parity with PostScreen, feed-sort parity with
 * FeedScreen (the seeded page-1 cache), durable image files with real
 * sizes, offline detection, Saved sources, and AI Lens judging when on.
 */
export function buildPackDeps(
  ctx: PackContext,
  prefs: PackPrefs,
  extra: Partial<PackDeps> = {},
  /**
   * Request-budget tier for every fetch the pack makes: `visible` for the
   * user's Pack button (they're watching it), `background` for automatic
   * refreshes (paced, and shed when the budget runs low — the refresh just
   * tries again later).
   */
  priority: RequestPriority = "visible",
): PackDeps {
  const aiReady = aiLensStatus() === "ready";
  const { settings } = ctx;
  const tier = <A extends object>(a: A): A => atPriority(a, priority);
  return {
    reddit: tier(ctx.adapters.reddit),
    lemmy: tier(ctx.adapters.lemmy),
    adapterForEntity: (e) => tier(ctx.adapterForEntity(e)),
    resolveSort: (adapter, communityId) =>
      resolveCommentSort({
        sorts: adapter.capabilities.sorts.comment,
        preferred: settings.defaultCommentSort,
        communityId,
        rememberCommunitySort: settings.rememberCommunitySort,
      }),
    feedSortFor: (adapter, communityId) =>
      resolveFeedSort({
        sorts: adapter.capabilities.sorts.feed,
        preferred: settings.defaultPostSort,
        communityId,
        rememberCommunitySort: settings.rememberCommunitySort,
      }),
    topTimeWindow: settings.topTimeWindow,
    feedWindowFor: (communityId) =>
      resolveFeedWindow({
        communityId,
        rememberCommunitySort: settings.rememberCommunitySort,
      }),
    // Fallback only (storeImage wins): disk-only prefetch, so a 1 GB pack
    // never decodes hundreds of stills into RAM.
    prefetchImage: (url) => Image.prefetch(url, { cachePolicy: "disk" }),
    imageBytes: imageBytesOnDisk,
    // Durable files in the documents dir — expo-image's disk cache evicts
    // anything older than 7 days, which used to empty week-old packs.
    storeImage: storePackImage,
    bodyImages: picturesIn,
    isOffline,
    savedSources: (ctx.signedIn ?? []).map(tier),
    accountIds: (ctx.signedIn ?? []).map((a) => a.account.id),
    exclude: (post, { pickedCommunity }) =>
      isFiltered(post, {
        filters: settings.filters,
        hideNsfw: settings.hideNsfw,
        inCommunity: pickedCommunity,
      }),
    // Through the shared lane (speculative tier), never beside it: Low Power,
    // thermal and background holds apply, twins dedupe with the feed's
    // prefetch, and a held lane skips the garnish instead of stalling the pack.
    judgeText:
      aiReady && prefs.aiScan
        ? withStrikes(
            createLaneJudge(aiQueue, {
              priority: 3,
              isHeld: () =>
                throttleFor(3, readConditions(), aiLensFastPath()).pause !==
                null,
            }),
          )
        : undefined,
    feedLimit: prefs.feedLimit,
    onProgress: (p: PackProgress) => reportPackProgress(p),
    ...extra,
  };
}

/**
 * A pack judge whose verdicts also count toward AI Lens auto-mute (opt-in;
 * the ledger ignores anything that isn't strike-grade). Pack scans run
 * through the same ledger as the feed, and the resulting mute is local, so it
 * holds offline exactly as online.
 */
export function withStrikes(
  judge: (text: string) => Promise<AiLensResult | null>,
): (text: string, subject?: AiStrikeSubject | null) => Promise<unknown> {
  return async (text, subject) => {
    const r = await judge(text);
    if (r?.kind === "verdict") noteAiVerdict(subject, r.verdict);
    return r;
  };
}

export interface AutoPackDeps extends PackContext {
  /** Defaults to "stop if the app leaves the foreground". */
  shouldStop?: () => boolean;
}

/** A stop was asked of the running automatic refresh (Stop, or a manual pack). */
let autoStopRequested = false;

/**
 * Stop the running AUTOMATIC refresh (no-op for a manual pack). What it packed
 * so far is kept; the run records reason "stopped", which holds further
 * automatic refreshes off for one staleness window (packAutoRefresh.ts) so the
 * next check doesn't just start it again. Returns whether one was running.
 */
export function stopAutoPack(): boolean {
  const s = getPackState();
  if (!s.packing || s.source !== "background") return false;
  autoStopRequested = true;
  return true;
}

/** How long a manual pack waits for a stopping automatic refresh to let go. */
const HANDOFF_TIMEOUT_MS = 20_000;

/**
 * Make room for a pack the user asked for: stop a running automatic refresh
 * and wait for it to release the slot (it stops at the next thread or image).
 * Resolves true when the slot is free, false if a MANUAL pack holds it or the
 * refresh didn't let go in time.
 */
export async function preemptAutoPack(
  timeoutMs: number = HANDOFF_TIMEOUT_MS,
): Promise<boolean> {
  const s = getPackState();
  if (!s.packing) return true;
  if (s.source !== "background") return false;
  stopAutoPack();
  return waitForPackIdle(timeoutMs);
}

/**
 * Run an AUTOMATIC pack refresh — the shared path for both triggers that aren't
 * the manual button (the on-open staleness check and the while-you-browse
 * timer). Always claims the slot as "background" so the UI shows the quiet
 * banner, never the full takeover (that's reserved for a pack the user
 * explicitly asked for). No-ops unless the user opted in, the pack is stale (or
 * missing, with "Keep a pack" on), the device is online, and nothing else is
 * packing. An earlier refresh that was
 * cut short (app backgrounded, signal lost) is CONTINUED, not restarted.
 */
export async function maybeAutoPack(deps: AutoPackDeps): Promise<void> {
  if (isOffline()) return;
  const prefsNow = getPackPrefs();
  if (
    !shouldAutoRefresh({
      mode: prefsNow.autoRefresh,
      manifest: getPackManifest(),
      now: Date.now(),
      online: true,
      packing: isPackingNow(),
      cellular: isOnCellular(),
      allowCellular: prefsNow.autoOnCellular,
      keepPack: prefsNow.keepPack,
    })
  )
    return;
  if (!beginPacking("background")) return;
  autoStopRequested = false;
  const appStop = deps.shouldStop ?? (() => AppState.currentState !== "active");
  const startedAt = Date.now();
  try {
    const prefs = getPackPrefs();
    // Communities resolve fresh (manual picks + current favorites), so an
    // auto-refresh follows your reading habits like a manual pack does.
    const summary = await runPack(
      await resolvePackScope(prefs, aiLensStatus() === "ready"),
      buildPackDeps(
        deps,
        prefs,
        {
          resume: !!openPackSession(),
          shouldStop: () => autoStopRequested || appStop(),
          // The user's Stop (or a manual pack taking over) is "stopped";
          // leaving the app is "background" (continued on return).
          stopReason: () => (autoStopRequested ? "stopped" : "background"),
          // Nobody's watching a refresh: rather than sit on a rate limit, it
          // ends interrupted and a later check continues it.
          onRateLimit: "stop",
        },
        "background",
      ),
    );
    trackPackRun(summary, Date.now() - startedAt, true);
  } catch (e) {
    /* best-effort: a failed background refresh just tries again later */
    trackError("pack", e);
  } finally {
    autoStopRequested = false;
    endPacking();
  }
}

/**
 * Apply the user's auto-delete choice. Online only (a long trip never loses
 * its pack), never mid-pack. Returns whether the pack was deleted.
 */
export function maybeExpirePack(now: number = Date.now()): boolean {
  const expire = shouldExpirePack({
    manifest: getPackManifest(),
    expireDays: getPackPrefs().expireDays,
    now,
    online: !isOffline(),
    packing: isPackingNow(),
  });
  if (expire) clearPack();
  return expire;
}

/** The reconnect sync summary — pure, so tests can pin the copy. */
export function drainToastMessage(r: DrainResult): string {
  const n = (k: number) => `${k} queued action${k === 1 ? "" : "s"}`;
  if (r.failed === 0) return `Back online — sent ${n(r.sent)}`;
  if (r.maybeSent) {
    // Not "didn't send", and nothing retries them.
    const rest = r.failed - r.maybeSent;
    return [
      r.sent > 0 ? `Sent ${r.sent}` : "",
      r.maybeSent === 1
        ? "1 reply may have posted"
        : `${r.maybeSent} replies may have posted`,
      rest > 0 ? `${rest} didn't send` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  if (r.sent === 0)
    return `${n(r.failed).replace(/^./, (c) => c.toUpperCase())} didn't send — they'll retry`;
  return `Sent ${r.sent}, ${r.failed} didn't send — they'll retry`;
}

/**
 * Keeps the Plane Mode pack fresh in the background WHILE YOU BROWSE (the in-app
 * refresher, not an iOS background task), and finishes a cut-off pack the
 * moment you're back online. The timer, foreground and reconnect triggers only
 * fire in "background" mode; "onOpen" refreshes are driven by the Plane Mode
 * screen's focus instead. Also applies auto-delete, and toasts the outbox sync
 * summary when queued actions go out. Mount once, near the app root, inside the
 * providers.
 */
export function useBackgroundPack(onReviewOutbox?: () => void): void {
  const { adapters, adapterForEntity, manager } = useAdapters();
  const { settings } = useSettings();
  // Keep the latest deps without re-arming the timers every render.
  const deps = useRef<PackContext>({ adapters, adapterForEntity, settings });
  deps.current = {
    adapters,
    adapterForEntity,
    settings,
    signedIn: manager?.signedInAdapters(),
  };
  const review = useRef(onReviewOutbox);
  review.current = onReviewOutbox;

  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      maybeExpirePack();
      if (getPackPrefs().autoRefresh !== "background") return;
      void maybeAutoPack({
        ...deps.current,
        shouldStop: () => cancelled || AppState.currentState !== "active",
      });
    };
    const kick = setTimeout(tick, INITIAL_DELAY_MS);
    const timer = setInterval(tick, CHECK_INTERVAL_MS);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") tick();
    });
    // Signal's back (landed, out of the garage): a pack that lost its
    // connection picks up without a trip to Plane Mode.
    const unsubOnline = subscribeOffline((offline) => {
      if (!offline) tick();
    });
    return () => {
      cancelled = true;
      clearTimeout(kick);
      clearInterval(timer);
      sub.remove();
      unsubOnline();
    };
  }, []);

  // Reconnect sync summary: one calm toast per drain that did something.
  useEffect(
    () =>
      onOutboxDrained((r) => {
        showToast({
          message: drainToastMessage(r),
          icon: r.failed ? "alert-circle-outline" : "cloud-done-outline",
          tone: r.failed ? "warning" : "success",
          action:
            r.failed && r.trigger === "auto" && review.current
              ? { label: "Review", onPress: () => review.current?.() }
              : undefined,
        });
      }),
    [],
  );
}

/** Null component that runs {@link useBackgroundPack}; mount inside the providers. */
export function BackgroundPackService({
  onReviewOutbox,
}: {
  /** Opens Plane Mode's outbox from the sync toast. */
  onReviewOutbox?: () => void;
} = {}): null {
  useBackgroundPack(onReviewOutbox);
  return null;
}

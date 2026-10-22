import type { PackManifest } from "./offlinePack";
import type { PackAutoRefresh } from "./packPrefs";

/**
 * When a pack counts as "stale" enough to auto-refresh. Long enough that opening
 * Plane Mode twice in an afternoon won't burn data re-packing something fresh,
 * short enough that an overnight-old pack gets renewed before a morning flight.
 */
export const PACK_STALE_MS = 6 * 60 * 60 * 1000; // 6h

/**
 * How long an automatic refresh that a server rate-limited stays down before
 * the next check continues it — at least one Reddit window, so the retry
 * doesn't land straight back in the limit.
 */
export const PACK_RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * Age of the last COMPLETED pack. Infinity when there's none — including an
 * interrupted first pack (packedAt 0), so it's stale and gets continued
 * rather than reading as fresh for 6h.
 */
export function packAgeMs(manifest: PackManifest | null, now: number): number {
  if (!manifest || !manifest.packedAt) return Infinity;
  return now - manifest.packedAt;
}

export function isPackStale(
  manifest: PackManifest | null,
  now: number,
  staleMs = PACK_STALE_MS,
): boolean {
  return packAgeMs(manifest, now) > staleMs;
}

/**
 * Whether to silently kick off an auto re-pack right now. Never while offline
 * or already packing. With no pack yet, only builds one when you asked Janus
 * to keep a pack (`keepPack`, offered in onboarding) — on Wi-Fi like any
 * routine refresh, and not again for a staleness window after a run that
 * came up empty or that you stopped.
 *
 *  - A pack that got CUT OFF (lost signal, left the app, the app was killed,
 *    a server's rate limit) is continued at the next chance, however fresh
 *    the last finished pack is: finishing it shouldn't need a trip back to
 *    Plane Mode. On cellular too — it's the pack you asked for. A rate-limited
 *    one first waits out {@link PACK_RATE_LIMIT_COOLDOWN_MS}.
 *  - A run the USER stopped is respected for one staleness window — Stop on
 *    an automatic refresh would otherwise be undone by the next check.
 *  - Otherwise it's a routine refresh: only once the pack is stale, and on
 *    cellular only when `allowCellular` (a refresh can be 100+ MB).
 */
export function shouldAutoRefresh(args: {
  mode: PackAutoRefresh;
  manifest: PackManifest | null;
  now: number;
  online: boolean;
  packing: boolean;
  staleMs?: number;
  /** The connection is cellular (routine refreshes wait for Wi-Fi). */
  cellular?: boolean;
  allowCellular?: boolean;
  /** Keep a pack: build the first one when there's none. */
  keepPack?: boolean;
}): boolean {
  const { mode, manifest, now, online, packing, staleMs } = args;
  if (mode === "off") return false;
  if (!online || packing) return false;
  const wifiOk = !args.cellular || !!args.allowCellular;
  if (!manifest || manifest.items.length === 0) {
    // Nothing packed: only on request, and a Stop on that first build (or a
    // run that found nothing) holds for a staleness window.
    if (!args.keepPack || !wifiOk) return false;
    const s = manifest?.session;
    if (
      s &&
      !s.complete &&
      s.reason === "stopped" &&
      now - (s.endedAt ?? s.startedAt) < (staleMs ?? PACK_STALE_MS)
    )
      return false;
    return isPackStale(manifest, now, staleMs);
  }
  const s = manifest.session;
  if (s && !s.complete) {
    const since = now - (s.endedAt ?? s.startedAt);
    if (s.reason === "stopped") {
      if (since < (staleMs ?? PACK_STALE_MS)) return false;
    } else if (s.reason === "rateLimited") {
      return since >= PACK_RATE_LIMIT_COOLDOWN_MS;
    } else return true;
  }
  if (!wifiOk) return false;
  return isPackStale(manifest, now, staleMs);
}

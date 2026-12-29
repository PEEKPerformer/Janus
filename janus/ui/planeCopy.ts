/**
 * Plane Mode's words, in one place: the offline strips (feed + thread), the
 * pack summary, freshness, and outbox rows. Pure — pinned by tests so the
 * screen, the feed and the thread can't drift into three dialects.
 */
import type { OfflineFeed } from "../app/offlineFeed";
import type { PackProgress, PackSummary } from "../app/packer";
import type { PackStats } from "../app/offlinePack";
import {
  outboxMayHavePosted,
  outboxRetries,
  type OutboxEntry,
} from "../app/outbox";
import { formatBytes, type PackFreshness } from "../app/packPlanner";
import { compactNumber, spokenRelativeTime } from "./format";

/** The feed's pinned offline strip. */
export function offlineStripMessage(
  from: OfflineFeed | null,
  now: number = Date.now(),
): string {
  if (from?.source === "pack" && from.at)
    return `Offline · reading your pack from ${spokenRelativeTime(from.at, now)}`;
  if (from?.source === "cache" && from.at)
    return `Offline · from your recent browsing, ${spokenRelativeTime(from.at, now)}`;
  return "Offline · this feed isn't saved — tap for Plane Mode";
}

/** The thread's pinned offline strip. */
export function offlineThreadMessage(args: {
  packedAt: number | null;
  /** Comments in the packed page, when known. */
  commentsPacked?: number;
  commentCount?: number;
  hasCachedComments: boolean;
  now?: number;
}): string {
  const now = args.now ?? Date.now();
  if (args.packedAt) {
    const base = `Offline · from your pack, ${spokenRelativeTime(args.packedAt, now)}`;
    const { commentsPacked, commentCount } = args;
    return commentsPacked !== undefined &&
      commentCount !== undefined &&
      commentsPacked < commentCount
      ? `${base} · first ${compactNumber(commentsPacked)} of ${compactNumber(commentCount)} comments`
      : base;
  }
  return args.hasCachedComments
    ? "Offline · from your recent browsing"
    : "Offline · this thread isn't in your pack";
}

export function freshnessLabel(f: PackFreshness): string {
  switch (f) {
    case "fresh":
      return "Fresh";
    case "aging":
      return "A little old";
    case "stale":
      return "Getting stale";
    case "old":
      return "Over a week old";
    case "incomplete":
      return "Not finished";
  }
}

/** "312 threads · 1.2k images · ~148 MB" */
export function packStatsLine(s: PackStats): string {
  const parts = [
    `${compactNumber(s.threads)} thread${s.threads === 1 ? "" : "s"}`,
  ];
  if (s.images > 0)
    parts.push(`${compactNumber(s.images)} image${s.images === 1 ? "" : "s"}`);
  if (s.bytes > 0) parts.push(`~${formatBytes(s.bytes)}`);
  return parts.join(" · ");
}

/** What's missing from the pack, in plain words (null when nothing is). */
export function packGapsLine(s: PackStats): string | null {
  const parts: string[] = [];
  if (s.partial > 0) parts.push(`${s.partial} missing some comments or images`);
  if (s.failed > 0) parts.push(`${s.failed} couldn't be reached`);
  if (s.textOnly > 0 && s.textOnly === s.threads)
    parts.push("text only — no images");
  return parts.length ? parts.join(" · ") : null;
}

/**
 * The manual pack's status line while it waits out a rate limit:
 * "Reddit asked Janus to slow down · resuming in 2 minutes".
 */
export function packWaitMessage(
  waitingOn: string | undefined,
  waitUntil: number,
  now: number = Date.now(),
): string {
  const left = Math.max(0, waitUntil - now);
  const mins = Math.ceil(left / 60_000);
  const when =
    left < 60_000
      ? "resuming in under a minute"
      : `resuming in ${mins} minute${mins === 1 ? "" : "s"}`;
  return `${waitingOn ?? "The server"} asked Janus to slow down · ${when}`;
}

/**
 * The feed's strip while a pack you started runs behind it:
 * "Packing for your flight · 120 of 424 — keep browsing".
 */
export function packingStripMessage(progress: PackProgress | null): string {
  if (progress?.waitUntil)
    return packWaitMessage(progress.waitingOn, progress.waitUntil);
  const count =
    progress?.phase === "pack" && progress.total > 0
      ? ` · ${progress.done} of ${progress.total}`
      : "";
  return `Packing for your flight${count} — keep browsing`;
}

/** One-line result of a pack run (also announced to VoiceOver). */
export function packSummaryMessage(s: PackSummary): string {
  const packed = s.packed + s.skipped;
  const size = s.bytes > 0 ? ` · ~${formatBytes(s.bytes)}` : "";
  if (s.interrupted === "offline")
    return `Lost connection — ${packed} packed so far. Continue when you're back online.`;
  if (s.interrupted === "rateLimited")
    return `${s.rateLimitedBy ?? "The server"} is limiting requests — ${packed} packed so far. Continue in a few minutes.`;
  if (s.interrupted)
    return `Stopped — ${packed} packed so far${size}. You can continue later.`;
  const extras = [
    s.partial > 0 ? `${s.partial} partial` : "",
    s.failed > 0 ? `${s.failed} unreachable` : "",
  ].filter(Boolean);
  return `Packed ${packed} thread${packed === 1 ? "" : "s"}${size}${
    s.budgetReached ? " (size limit reached)" : ""
  }${extras.length ? ` — ${extras.join(", ")}` : ""}.`;
}

/** Outbox row title: what will be sent, and on what. */
export function outboxTitle(
  entry: OutboxEntry,
  fallbackTitle?: string,
): string {
  if (entry.action.kind === "vote") {
    const v = entry.action.vote;
    const verb = v > 0 ? "Upvote" : v < 0 ? "Downvote" : "Remove vote";
    const on = entry.action.title ?? fallbackTitle;
    if (on) return `${verb} · ${on}`;
    return `${verb} on a ${/:comment:/.test(entry.action.target) ? "comment" : "post"}`;
  }
  return `Reply on “${entry.action.postTitle}”`;
}

/**
 * Outbox row subtitle: age, or why it didn't send. `held`: it was queued as
 * an account the app isn't browsing as (another Reddit account) — it waits
 * for that account rather than sending as someone else.
 */
export function outboxSubtitle(
  entry: OutboxEntry,
  now: number = Date.now(),
  held = false,
): string {
  if (outboxMayHavePosted(entry))
    return "May have posted — check the thread, then discard or send again";
  if (held && entry.account)
    return `Waiting for ${entry.account.label} — sends after you switch to it`;
  if (entry.status === "failed")
    return `Didn't send${entry.error ? ` (${entry.error})` : ""}${
      outboxRetries(entry) ? " — retries when you're online" : ""
    }`;
  return `Queued ${spokenRelativeTime(entry.queuedAt, now)}`;
}

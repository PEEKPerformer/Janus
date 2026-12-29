import { createMMKV } from "react-native-mmkv";
import { parseId, type JanusId, type SourceKind } from "../core/ids";
import type { SourceAdapter } from "../core/adapter";
import type { Vote } from "../core/vote";
import type { Comment } from "../core/model";
import { isConnectivityError, NetworkError, ParseError } from "../core/errors";
import {
  isPreflight,
  isRedirected,
  isRefused,
} from "../sources/reddit/routeMarks";

/**
 * The offline outbox — interact on the plane, send on landing. Two tiers,
 * because their failure modes differ:
 *
 *  - VOTES are absolute-state, idempotent ops (`vote(id, Up)` sets the state,
 *    it doesn't increment), so they queue silently and replay safely;
 *    re-voting the same target overwrites the queued entry (last-write-wins).
 *  - COMMENTS are visible in the outbox until sent. A failed send keeps the
 *    entry (with the error) instead of dropping it — a reply written over the
 *    Atlantic is never silently lost, and never double-sent: one that went
 *    out and got no answer in time, or a server error for one, may have
 *    posted, so it waits for the user ({@link sendMayHaveLanded},
 *    {@link serverFailedAfterSend}).
 *
 * Cross-network like everything else: each entry replays through whichever
 * adapter owns its JanusId. MMKV-backed, synchronous reads.
 *
 * Each entry also records WHO queued it ({@link OutboxEntry.account}) and only
 * ever sends as that account. With several Reddit accounts one is active at a
 * time, so an action queued as u/alice waits ("held") while the app browses
 * as u/bob, and goes out on the first drain after switching back — it never
 * triggers a session swap of its own.
 */

const store = createMMKV({ id: "janus.outbox.v1" });
const KEY = "entries";
const CAP = 200;

export type OutboxAction =
  | {
      kind: "vote";
      target: string;
      vote: Vote;
      /** What was voted on, for the outbox list (absent on older entries). */
      title?: string;
    }
  | {
      kind: "comment";
      postId: string;
      parentId: string;
      markdown: string;
      /** For display in the outbox list. */
      postTitle: string;
    };

/** The account an action was queued as. */
export interface OutboxAccount {
  /** AccountRef id ("reddit:www.reddit.com:user:alice"). */
  id: string;
  /** For the outbox list: "u/alice" / "alice@lemmy.world". */
  label: string;
}

export interface OutboxEntry {
  id: string;
  action: OutboxAction;
  /**
   * Who queued it; it sends only as this account. Absent on entries from
   * before accounts were recorded (and when nobody was signed in) — those
   * send as whoever owns the target's origin.
   */
  account?: OutboxAccount;
  queuedAt: number;
  status: "queued" | "failed";
  error?: string;
  /** Failed sends that reached the server (connectivity failures don't count). */
  attempts?: number;
  /** An automatic drain leaves a failed entry alone until this time (backoff). */
  retryAt?: number;
  /** A reply that went out and may be up (read it with {@link outboxMayHavePosted}). */
  maybeSent?: boolean;
}

/**
 * Did this reply go out, and may it be up? No drain sends it again, "Send
 * now" included: only {@link resendOutboxEntry}, once the user has looked.
 * Entries from 0.7.17 say so in their error alone.
 */
export function outboxMayHavePosted(e: OutboxEntry): boolean {
  return e.maybeSent ?? /it may have posted/i.test(e.error ?? "");
}

/**
 * Automatic retries per entry before it waits for the user ("Send now" in
 * Plane Mode retries it). A vote on a deleted post fails forever —
 * without a cap it retried (and toasted) on every return to the feed.
 */
export const MAX_AUTO_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 6 * 60 * 60_000;

/** How long an automatic drain waits after the `attempts`-th failure. */
export function outboxBackoffMs(attempts: number): number {
  return Math.min(
    BACKOFF_MAX_MS,
    BACKOFF_BASE_MS * 4 ** Math.max(0, attempts - 1),
  );
}

/** Has a failed entry any automatic retries left? */
export function outboxRetries(e: OutboxEntry): boolean {
  return !outboxMayHavePosted(e) && (e.attempts ?? 0) < MAX_AUTO_ATTEMPTS;
}

/** Will an automatic drain try this entry at `now`? */
export function autoRetryDue(e: OutboxEntry, now: number): boolean {
  if (e.status !== "failed") return true;
  return outboxRetries(e) && (e.retryAt ?? 0) <= now;
}

function load(): OutboxEntry[] {
  try {
    const raw = store.getString(KEY);
    const parsed = raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();
let version = 0;

function save(entries: OutboxEntry[]): void {
  try {
    store.set(KEY, JSON.stringify(entries.slice(-CAP)));
  } catch {
    /* best-effort */
  }
  version++;
  for (const l of [...listeners]) l();
}

/** Re-render on any outbox change (queue, send, fail, discard). */
export function subscribeOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever the outbox does — a `useSyncExternalStore` snapshot. */
export function outboxVersion(): number {
  return version;
}

export interface DrainResult {
  sent: number;
  failed: number;
  /** Of `failed`, entries that hadn't failed before this drain. */
  newlyFailed?: number;
  /** Of `failed`, replies that may have posted all the same. */
  maybeSent?: number;
  /** Entries left waiting for another account (not attempted). */
  held?: number;
  /** "auto" = a reconnect/focus drain; "manual" = the user tapped Send now. */
  trigger: "auto" | "manual";
}
const drainListeners = new Set<(r: DrainResult) => void>();

/**
 * Hear about every drain with NEWS — something sent, or something failing for
 * the first time (a manual drain always reports) — the reconnect sync summary
 * ("Back online — sent 3 queued actions"). A drain where only already-failed
 * entries failed again is silent: the same toast after every thread was noise.
 */
export function onOutboxDrained(fn: (r: DrainResult) => void): () => void {
  drainListeners.add(fn);
  return () => {
    drainListeners.delete(fn);
  };
}

/**
 * Per-target view of what's still queued, memoized per outbox version so the
 * thread can ask once per comment row while rendering (no JSON parse per row).
 */
let index: {
  version: number;
  votes: Map<string, Vote>;
  comments: OutboxEntry[];
} | null = null;
function outboxIndex(): NonNullable<typeof index> {
  if (index && index.version === version) return index;
  const votes = new Map<string, Vote>();
  const comments: OutboxEntry[] = [];
  for (const e of listOutbox()) {
    if (e.action.kind === "vote") votes.set(e.action.target, e.action.vote);
    else comments.push(e);
  }
  index = { version, votes, comments };
  return index;
}

/** The vote queued for `target` (not yet sent), or null. */
export function queuedVoteFor(target: string): Vote | null {
  const v = outboxIndex().votes.get(target);
  return v === undefined ? null : v;
}

/** Replies queued on a thread (oldest first), including failed-and-retrying ones. */
export function queuedCommentsFor(postId: string): OutboxEntry[] {
  return outboxIndex().comments.filter(
    (e) => e.action.kind === "comment" && e.action.postId === postId,
  );
}

/**
 * Forget a queued vote on `target` — an online vote just landed, so the
 * stale queued one must not replay over it on the next drain.
 */
export function dropQueuedVote(target: string): void {
  if (queuedVoteFor(target) === null) return;
  removeOutboxEntry(`vote:${target}`);
}

export interface SentComment {
  entry: OutboxEntry;
  /** The comment the server created (replaces the thread's pending row). */
  created: Comment;
}
const sentListeners = new Set<(s: SentComment) => void>();

/**
 * Hear about each queued reply as it sends, with the server's comment, so an
 * open thread can swap its greyed "pending" row for the real one. Fires
 * before the entry leaves the outbox (same tick), so there's no frame with
 * neither.
 */
export function onOutboxCommentSent(fn: (s: SentComment) => void): () => void {
  sentListeners.add(fn);
  return () => {
    sentListeners.delete(fn);
  };
}

export interface SentVote {
  /** The post or comment voted on. */
  target: string;
  vote: Vote;
  /** The score with the vote in, when the server's answer said. */
  score?: number;
  /** Who it was queued (and sent) as; absent on entries with no account. */
  accountId?: string;
}
const voteSentListeners = new Set<(s: SentVote) => void>();

/**
 * Hear about each queued vote as it sends. Like {@link onOutboxCommentSent},
 * it fires before the entry leaves the outbox, so the vote never blinks out.
 */
export function onOutboxVoteSent(fn: (s: SentVote) => void): () => void {
  voteSentListeners.add(fn);
  return () => {
    voteSentListeners.delete(fn);
  };
}

/** Oldest first — the order they'll send in. */
export function listOutbox(): OutboxEntry[] {
  return load().sort((a, b) => a.queuedAt - b.queuedAt);
}

export function outboxCount(): number {
  return load().length;
}

/**
 * Who would act on `routeId` (a post/comment id) right now — injected by the
 * UI shell, which knows the live accounts. Null: nobody signed in there.
 */
let accountResolver: ((routeId: string) => OutboxAccount | null) | null = null;

export function setOutboxAccountResolver(
  fn: ((routeId: string) => OutboxAccount | null) | null,
): void {
  accountResolver = fn;
}

function accountFor(routeId: string): OutboxAccount | undefined {
  try {
    return accountResolver?.(routeId) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Is this entry waiting for an account the app isn't signed in as (another
 * Reddit account than the active one)? `activeIds` = every live account id.
 */
export function outboxEntryHeld(
  entry: OutboxEntry,
  activeIds: readonly string[],
): boolean {
  if (!entry.account) return false;
  const id = entry.account.id.toLowerCase();
  return !activeIds.some((a) => a.toLowerCase() === id);
}

/** Forget every action queued as `accountId` (the account was removed). */
export function dropOutboxForAccount(accountId: string): number {
  const id = accountId.toLowerCase();
  const entries = load();
  const keep = entries.filter((e) => e.account?.id.toLowerCase() !== id);
  if (keep.length !== entries.length) save(keep);
  return entries.length - keep.length;
}

/** How many actions are queued as `accountId`. */
export function outboxCountFor(accountId: string): number {
  const id = accountId.toLowerCase();
  return load().filter((e) => e.account?.id.toLowerCase() === id).length;
}

/** Queue a vote; re-voting the same target replaces the queued entry. */
export function enqueueVote(
  target: string,
  vote: Vote,
  now: number = Date.now(),
  title?: string,
): void {
  const id = `vote:${target}`;
  const entries = load().filter((e) => e.id !== id);
  const account = accountFor(target);
  entries.push({
    id,
    action: { kind: "vote", target, vote, ...(title ? { title } : {}) },
    ...(account ? { account } : {}),
    queuedAt: now,
    status: "queued",
  });
  save(entries);
}

/**
 * A send that failed in a way that says it may still have reached the
 * server: it went out and no answer came back in time (a timeout), rather
 * than a connection that never got through. Sending a new comment again
 * after one of these can post it twice, so it is never queued or retried
 * on its own; the user checks the thread first.
 */
export function sendMayHaveLanded(e: unknown): boolean {
  if (!isConnectivityError(e)) return false;
  const err = e as Error | null;
  return err?.name === "AbortError" || /timed? ?out/i.test(err?.message ?? "");
}

/**
 * A server error after the request went out, or an answer that can't be
 * read: the write may have landed all the same (Reddit's backend timing out
 * behind its app API reads as a 504). An answer that says the request never
 * ran (a login wall, a retired app query) isn't one of these.
 */
export function serverFailedAfterSend(e: unknown): boolean {
  if (e instanceof ParseError)
    return !isPreflight(e) && !isRefused(e) && !isRedirected(e);
  return e instanceof NetworkError && (e.status ?? 0) >= 500;
}

/** The outbox's note on a comment it kept back because it may be up. */
export const MAY_HAVE_POSTED =
  "It may have posted. Check the thread before you send it again.";

let commentSeq = 0;

export function enqueueComment(
  input: {
    postId: string;
    parentId: string;
    markdown: string;
    postTitle: string;
  },
  now: number = Date.now(),
): void {
  const entries = load();
  const account = accountFor(input.postId);
  entries.push({
    id: `comment:${now}:${commentSeq++}`,
    action: { kind: "comment", ...input },
    ...(account ? { account } : {}),
    queuedAt: now,
    status: "queued",
  });
  save(entries);
}

export function removeOutboxEntry(id: string): void {
  save(load().filter((e) => e.id !== id));
}

/** The user looked, and the reply isn't up: the next drain sends it again. */
export function resendOutboxEntry(id: string): void {
  save(
    load().map((e) =>
      e.id === id
        ? {
            id: e.id,
            action: e.action,
            ...(e.account ? { account: e.account } : {}),
            queuedAt: e.queuedAt,
            status: "queued",
          }
        : e,
    ),
  );
}

export function clearOutbox(): void {
  save([]);
}

let draining = false;

/**
 * Send everything, oldest first, each entry through the adapter that owns it.
 * Successes are removed; failures stay marked "failed" (with the message).
 * An AUTOMATIC drain retries a failed entry only after its backoff, and gives
 * up after {@link MAX_AUTO_ATTEMPTS} server-side failures (it stays in the
 * outbox for the user); a MANUAL drain retries everything now. Neither sends
 * a reply that may have posted ({@link outboxMayHavePosted}). Connectivity
 * failures neither back off nor use up attempts. Re-entrant calls no-op so
 * a flappy connection can't double-send. An entry queued as an account the
 * owning adapter isn't signed in as right now is skipped (held), untouched.
 */
export async function drainOutbox(
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter,
  trigger: DrainResult["trigger"] = "auto",
  now: number = Date.now(),
): Promise<{ sent: number; failed: number; held: number }> {
  if (draining) return { sent: 0, failed: 0, held: 0 };
  draining = true;
  try {
    let sent = 0;
    let failed = 0;
    let newlyFailed = 0;
    let maybeSent = 0;
    let held = 0;
    for (const entry of listOutbox()) {
      if (outboxMayHavePosted(entry)) continue;
      if (trigger === "auto" && !autoRetryDue(entry, now)) continue;
      const routeId =
        entry.action.kind === "vote"
          ? entry.action.target
          : entry.action.postId;
      try {
        const parts = parseId(routeId as JanusId);
        const adapter = adapterForEntity({
          source: parts.source as SourceKind,
          instance: parts.instance,
        });
        if (
          entry.account &&
          (adapter.account.isGuest ||
            adapter.account.id.toLowerCase() !== entry.account.id.toLowerCase())
        ) {
          held++; // waits for its own account (never sent as another)
          continue;
        }
        if (entry.action.kind === "vote") {
          const { target, vote } = entry.action;
          const res = await adapter.vote(target as JanusId, vote);
          for (const l of [...voteSentListeners]) {
            try {
              l({
                target,
                vote,
                score: res?.score,
                accountId: entry.account?.id,
              });
            } catch {
              /* a listener's problem, not the drain's */
            }
          }
        } else {
          const created = await adapter.submitComment({
            postId: entry.action.postId as JanusId,
            parentId: entry.action.parentId as JanusId,
            markdown: entry.action.markdown,
          });
          if (created)
            for (const l of [...sentListeners]) {
              try {
                l({ entry, created });
              } catch {
                /* a listener's problem, not the drain's */
              }
            }
        }
        // Voted the other way while this one was going out: that vote took
        // its place in the outbox, and still has to be sent.
        const replaced =
          entry.action.kind === "vote" &&
          (queuedVoteFor(entry.action.target) ?? entry.action.vote) !==
            entry.action.vote;
        if (!replaced) removeOutboxEntry(entry.id);
        sent++;
      } catch (e) {
        const entries = load();
        const i = entries.findIndex((x) => x.id === entry.id);
        if (i >= 0) {
          // A comment that got no answer in time, or a server error, may
          // have posted: no drain sends it again until the user has looked.
          // That goes for a 5xx that names a reason too: a look at the
          // thread costs less than the same comment twice.
          const mayHavePosted =
            entry.action.kind === "comment" &&
            (sendMayHaveLanded(e) || serverFailedAfterSend(e));
          // Unreachable says nothing about the action and costs the server
          // nothing: no backoff (the reconnect drain must go right away) and
          // no attempt used — the budget is for answers from the server.
          const unreachable = isConnectivityError(e) && !mayHavePosted;
          const attempts = mayHavePosted
            ? Math.max(MAX_AUTO_ATTEMPTS, (entries[i].attempts ?? 0) + 1)
            : (entries[i].attempts ?? 0) + (unreachable ? 0 : 1);
          entries[i] = {
            ...entries[i],
            status: "failed",
            error: mayHavePosted
              ? MAY_HAVE_POSTED
              : e instanceof Error
                ? e.message
                : String(e),
            attempts,
            retryAt: unreachable
              ? entries[i].retryAt
              : now + outboxBackoffMs(attempts),
            ...(mayHavePosted ? { maybeSent: true } : {}),
          };
          save(entries);
          if (mayHavePosted) maybeSent++;
        }
        if (entry.status !== "failed") newlyFailed++;
        failed++;
      }
    }
    const news = sent > 0 || newlyFailed > 0;
    if (news || (trigger === "manual" && failed > 0))
      for (const l of [...drainListeners]) {
        try {
          l({ sent, failed, newlyFailed, maybeSent, held, trigger });
        } catch {
          /* a listener's problem, not the drain's */
        }
      }
    return { sent, failed, held };
  } finally {
    draining = false;
  }
}

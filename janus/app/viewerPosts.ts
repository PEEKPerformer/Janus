import type { SourceAdapter } from "../core/adapter";
import { isConnectivityError } from "../core/errors";
import { parseId, type JanusId } from "../core/ids";
import type { Post } from "../core/model";
import type { Vote } from "../core/vote";
import { track } from "./analytics";
import { isOffline } from "./offline";
import {
  dropQueuedVote,
  enqueueVote,
  onOutboxVoteSent,
  queuedVoteFor,
  removeOutboxEntry,
  type OutboxEntry,
} from "./outbox";
import { createPostIdStore } from "./postIdStore";
import { noteUsage, noteVote } from "./usageStats";

/**
 * What YOU did with a post: your vote, whether you saved it, whether you hid
 * it. One store for the whole app, so an upvote from a swipe, the thread, the
 * Reel or the long-press menu shows on every copy of that post.
 *
 * Each screen holds its own copy of a post, with the vote and score the
 * server had when that copy was fetched. This store keeps only what you
 * changed since, per post and per account, in memory: {@link withViewerState}
 * lays it over a copy. Votes made offline also sit in the outbox, which
 * survives a relaunch, so a queued one shows even with nothing here.
 *
 * Scores are worked out per copy. The copy you voted on shows your vote
 * counted in (or the score the server answered with); a copy fetched later
 * already counts it and shows its own score, so a refreshed feed is never
 * stuck on the number from the moment you voted.
 *
 * Hidden posts are different: neither network is told, so they're a list on
 * this device, and guests have them too.
 */

export interface PostViewerState {
  userVote: Vote;
  score: number;
  saved: boolean;
}

/**
 * What the server has while a write of yours is unanswered or queued: that
 * write falls back to this if it's refused, or discarded unsent.
 */
interface Settled {
  vote: Vote;
  /** Absent when the answer that settled the vote carried no score. */
  score?: number;
  saved: boolean;
}

/** Replaced, never mutated: its identity is what subscribers compare. */
interface Entry {
  /** Your vote. Absent: you haven't voted here, the copy's own stands. */
  vote?: Vote;
  /** The score with `vote` counted, for the copies in `votedOn`. */
  score: number;
  /** The copies (see {@link copyKey}) that predate your vote. */
  votedOn: ReadonlySet<string>;
  saved?: boolean;
  settled: Settled;
  /** The latest vote / save sent, so an older one's answer is ignored. */
  voteSeq: number;
  saveSeq: number;
  /** The latest vote put in the outbox; `voteSeq` when that's this one. */
  queuedSeq: number;
  /** When the server answered; Infinity while unanswered or queued. */
  voteAt: number;
  saveAt: number;
}

const FRESH: Entry = {
  score: 0,
  votedOn: new Set(),
  settled: { vote: 0, saved: false },
  voteSeq: 0,
  saveSeq: 0,
  queuedSeq: 0,
  voteAt: 0,
  saveAt: 0,
};

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;
let seq = 0;

function changed(): void {
  version++;
  for (const l of [...listeners]) l();
}

/** Told after every vote, save or hide, anywhere. Returns the unsubscribe. */
export function subscribeViewerPosts(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Goes up with every change (a `useSyncExternalStore` snapshot). */
export function viewerPostsVersion(): number {
  return version;
}

/**
 * Who is looking at `postId` right now: the account that owns its origin.
 * Injected by the UI shell, which knows the live accounts, so u/alice's votes
 * never show while the app browses as u/bob.
 */
let accountResolver: ((postId: string) => string | null) | null = null;

export function setViewerAccountResolver(
  fn: ((postId: string) => string | null) | null,
): void {
  accountResolver = fn;
}

/** The accounts changed (sign-in, sign-out, switch): show the right votes. */
export function viewerAccountsChanged(): void {
  if (entries.size > 0) changed();
}

/** `as`: the account it's about, when that isn't who's looking right now. */
function keyOf(postId: string, as?: string): string {
  let account: string | null = as ?? null;
  try {
    account ??= accountResolver?.(postId) ?? null;
  } catch {
    /* an id with no origin: shared, like a guest's */
  }
  return `${account?.toLowerCase() ?? ""}\n${postId}`;
}

/**
 * This post's entry, or undefined when you've done nothing with it. A stable
 * reference until something about it changes (a `useSyncExternalStore`
 * snapshot).
 */
export function viewerEntry(postId: string): object | undefined {
  return entryOf(postId);
}

function entryOf(postId: string): Entry | undefined {
  return entries.size === 0 ? undefined : entries.get(keyOf(postId));
}

/** Tells copies of a post apart: the vote and score they arrived with. */
const copyKey = (p: Pick<Post, "userVote" | "score">) =>
  `${p.userVote}:${p.score}`;

/** Your vote, the score and the saved state to show for this copy. */
export function viewerStateOf(p: Post): PostViewerState {
  const e = entryOf(p.id);
  const vote = e?.vote ?? queuedVoteFor(p.id) ?? p.userVote;
  return {
    userVote: vote,
    score:
      e?.vote !== undefined && e.votedOn.has(copyKey(p))
        ? e.score
        : p.score + (vote - p.userVote),
    saved: e?.saved ?? p.saved,
  };
}

const shownCopies = new WeakMap<
  Post,
  { entry: Entry | undefined; queued: Vote | null; shown: Post }
>();

/**
 * `p` as you should see it. Returns `p` itself when there's nothing to add,
 * and the same object until something changes, so memoized rows hold.
 */
export function withViewerState(p: Post): Post {
  const entry = entryOf(p.id);
  const queued = queuedVoteFor(p.id);
  if (!entry && queued === null) return p;
  const known = shownCopies.get(p);
  if (known && known.entry === entry && known.queued === queued)
    return known.shown;
  const s = viewerStateOf(p);
  const shown =
    s.userVote === p.userVote && s.score === p.score && s.saved === p.saved
      ? p
      : { ...p, ...s };
  shownCopies.set(p, { entry, queued, shown });
  return shown;
}

/** How a vote or save went, for the screen to put into words. */
export type WriteOutcome =
  /** The server took it. */
  | { status: "sent" }
  /** Offline: kept, and the outbox sends it later (votes only). */
  | { status: "queued" }
  /** Offline, and this can't be queued: nothing changed. */
  | { status: "offline" }
  /** You changed your mind before it settled; the newer one reports. */
  | { status: "superseded" }
  /** Refused: what was on screen before is back. */
  | { status: "failed"; error: unknown };

/**
 * Vote on a post: shown everywhere at once, then sent as whoever owns it.
 * `vote` is the state you want (None clears), not a toggle. Never rejects.
 */
export async function castPostVote(
  adapter: Pick<SourceAdapter, "vote">,
  post: Post,
  vote: Vote,
): Promise<WriteOutcome> {
  const key = keyOf(post.id);
  const before = viewerStateOf(post);
  const mine = ++seq;
  const cur = entries.get(key) ?? FRESH;
  entries.set(key, {
    ...cur,
    vote,
    score: before.score + (vote - before.userVote),
    votedOn: new Set([...cur.votedOn, copyKey(post)]),
    settled: {
      ...cur.settled,
      // With an earlier vote still out, the server has what it had then.
      ...(cur.voteAt === Infinity
        ? null
        : cur.vote === undefined
          ? { vote: post.userVote, score: post.score }
          : { vote: before.userVote, score: before.score }),
    },
    voteSeq: mine,
    voteAt: Infinity,
  });
  changed();
  if (vote !== 0 && vote !== before.userVote) {
    noteVote(vote);
    track("vote", { source: post.source, target: "post", dir: vote });
  }
  const queue = (): WriteOutcome => {
    entries.set(key, { ...(entries.get(key) ?? FRESH), queuedSeq: mine });
    if (post.title) enqueueVote(post.id, vote, Date.now(), post.title);
    else enqueueVote(post.id, vote);
    return { status: "queued" };
  };
  if (isOffline()) return queue();
  try {
    const res = await adapter.vote(post.id, vote);
    const now = entries.get(key) ?? FRESH;
    // Sent live: a vote queued earlier must not replay over this one. (One
    // queued since is newer, and still has to go.)
    if (now.queuedSeq < mine) dropQueuedVote(post.id);
    if (now.voteSeq !== mine) {
      // Voted again meanwhile: this answer is about the older vote. Remember
      // it as the server's, in case the newer one is refused.
      entries.set(key, {
        ...now,
        settled: { ...now.settled, vote: res.userVote, score: res.score },
      });
      return { status: "superseded" };
    }
    entries.set(key, {
      ...now,
      vote: res.userVote,
      score: res.score ?? now.score,
      voteAt: Date.now(),
    });
    changed();
    return { status: "sent" };
  } catch (error) {
    const now = entries.get(key) ?? FRESH;
    if (now.voteSeq !== mine) return { status: "superseded" };
    // Transient connectivity (garage, tunnel): keep it, send it later.
    if (isConnectivityError(error)) return queue();
    // An earlier vote still waiting to send is what was on screen before.
    const waiting = queuedVoteFor(post.id);
    entries.set(
      key,
      waiting === null
        ? withoutVote(now)
        : {
            ...now,
            vote: waiting,
            score: now.score + (waiting - (now.vote ?? 0)),
            queuedSeq: mine,
          },
    );
    changed();
    return { status: "failed", error };
  }
}

/**
 * The latest vote isn't happening: back to what the server has. The entry
 * stays to say so, because a copy may have been kept with that vote counted
 * in (the feed's cached page, a thread opened since), and has to lose it.
 */
function withoutVote(e: Entry): Entry {
  const { vote, score } = e.settled;
  return {
    ...e,
    vote,
    score: score ?? e.score + (vote - (e.vote ?? 0)),
    voteAt: Date.now(),
  };
}

/**
 * The outbox sent a queued vote: it's on the server now, so it's kept here
 * like one sent live. After a relaunch the outbox was all that knew of it,
 * and it would vanish from the open thread as it went through.
 */
onOutboxVoteSent(({ target, vote, score, accountId }) => {
  if (parseId(target as JanusId).kind !== "post") return;
  const key = keyOf(target, accountId);
  const now = entries.get(key) ?? FRESH;
  const queued = queuedVoteFor(target);
  // Voted again since, live or into the queue: that vote stands.
  const newer =
    now.vote !== undefined &&
    (now.queuedSeq !== now.voteSeq || (queued !== null && queued !== vote));
  entries.set(
    key,
    newer
      ? { ...now, settled: { ...now.settled, vote, score } }
      : { ...now, vote, score: score ?? now.score, voteAt: Date.now() },
  );
  if (!newer) changed();
});

/**
 * Discard an action waiting in the outbox. A vote is taken back everywhere it
 * shows, since it will never be sent.
 */
export function discardOutboxEntry(entry: OutboxEntry): void {
  if (entry.action.kind === "vote") {
    const key = keyOf(entry.action.target, entry.account?.id);
    const e = entries.get(key);
    // Unless you voted again since, and that one went out live.
    if (e && e.voteAt === Infinity && e.queuedSeq === e.voteSeq) {
      entries.set(key, withoutVote(e));
      changed();
    }
  }
  removeOutboxEntry(entry.id);
}

/**
 * Save or unsave a post, shown everywhere at once. Offline it does nothing
 * and says so: saves aren't queued. Never rejects.
 */
export async function setPostSaved(
  adapter: Pick<SourceAdapter, "save">,
  post: Post,
  saved: boolean,
): Promise<WriteOutcome> {
  if (isOffline()) return { status: "offline" };
  const key = keyOf(post.id);
  const mine = ++seq;
  const cur = entries.get(key) ?? FRESH;
  entries.set(key, {
    ...cur,
    saved,
    settled: {
      ...cur.settled,
      ...(cur.saveAt === Infinity ? null : { saved: cur.saved ?? post.saved }),
    },
    saveSeq: mine,
    saveAt: Infinity,
  });
  changed();
  if (saved) noteUsage("saves");
  try {
    await adapter.save(post.id, saved);
    const now = entries.get(key) ?? FRESH;
    const latest = now.saveSeq === mine;
    entries.set(key, {
      ...now,
      ...(latest
        ? { saveAt: Date.now() }
        : { settled: { ...now.settled, saved } }),
    });
    return { status: latest ? "sent" : "superseded" };
  } catch (error) {
    const now = entries.get(key) ?? FRESH;
    if (now.saveSeq !== mine) return { status: "superseded" };
    // Kept, saying "not saved", for the same reason as withoutVote.
    entries.set(key, {
      ...now,
      saved: now.settled.saved,
      saveAt: Date.now(),
    });
    changed();
    return { status: "failed", error };
  }
}

/**
 * How far a listing may run behind your own writes. Reddit's can still show
 * the old vote for a while after taking the new one; believing it would flash
 * your vote away.
 */
const LISTING_LAG_MS = 60_000;

/** Does this copy say how you voted? Some Reddit routes can't. */
const saysVote = (p: Post) =>
  p.ext?.source !== "reddit" || !p.ext.viewerUnknown;

/** …and whether you saved it? A feed's bare cells (`partial`) don't. */
const saysSaved = (p: Post) =>
  p.ext?.source !== "reddit" || !(p.ext.viewerUnknown || p.ext.partial);

/**
 * Fresh posts arrived from a server, in answer to a request made at
 * `requestedAt`. Where one disagrees with what you did here well before that,
 * you changed it somewhere else (the website, another phone): the server
 * wins. Anything in flight, queued or recent stays yours, and so does what
 * the page had no way to report.
 */
export function noteServerPosts(
  posts: readonly Post[],
  requestedAt: number,
): void {
  if (entries.size === 0) return;
  let any = false;
  for (const p of posts) {
    const key = keyOf(p.id);
    const e = entries.get(key);
    if (!e) continue;
    let next = e;
    if (e.vote !== undefined && queuedVoteFor(p.id) === null) {
      if (e.voteAt === Infinity && e.queuedSeq === e.voteSeq) {
        // It left the outbox without word: from now on it's settled.
        next = { ...next, voteAt: Date.now() };
      } else if (
        e.voteAt + LISTING_LAG_MS < requestedAt &&
        saysVote(p) &&
        p.userVote !== e.vote
      ) {
        next = { ...next, vote: p.userVote, score: p.score };
        any = true;
      }
    }
    if (
      e.saved !== undefined &&
      e.saveAt + LISTING_LAG_MS < requestedAt &&
      saysSaved(p) &&
      p.saved !== e.saved
    ) {
      next = { ...next, saved: p.saved };
      any = true;
    }
    if (next !== e) entries.set(key, next);
  }
  if (any) changed();
}

// --- Hidden posts ------------------------------------------------------------

const hidden = createPostIdStore("janus.hiddenPosts.v1", 2000);
hidden.subscribe(changed);

export const isPostHidden = hidden.has;
export const hidePosts = hidden.add;
export const unhidePosts = hidden.remove;
export const hiddenPostCount = hidden.count;
export const clearHiddenPosts = hidden.clear;
/** Hides only: a list that filters by them ignores votes and saves. */
export const subscribeHiddenPosts = hidden.subscribe;
export const hiddenPostsVersion = hidden.version;

/** Test-only: forget everything in memory, as a relaunch does. */
export function __resetViewerPosts(): void {
  entries.clear();
  hidden.__reset();
  accountResolver = null;
}

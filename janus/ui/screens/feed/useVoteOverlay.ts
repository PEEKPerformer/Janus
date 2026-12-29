import type React from "react";
import { useState } from "react";

import { track } from "../../../app/analytics";
import { isOffline } from "../../../app/offline";
import {
  dropQueuedVote,
  enqueueVote,
  queuedVoteFor,
} from "../../../app/outbox";
import { applyVote } from "../../swipeVote";
import { isConnectivityError } from "../../../core/errors";
import type { Vote } from "../../../core/vote";
import type { Post } from "../../../core/model";
import type { AdapterForEntity, VoteOverlay } from "./types";
import { showToast } from "../../components/Toast";
import { announce, isScreenReaderOn } from "../../a11y";
import { noteUsage, noteVote } from "../../../app/usageStats";

/** What VoiceOver hears after a vote lands optimistically. */
function voteWord(next: number, prev: number): string {
  if (next > 0) return "Upvoted";
  if (next < 0) return "Downvoted";
  return prev > 0 ? "Upvote removed" : "Downvote removed";
}

/**
 * Optimistic swipe-vote/save state, keyed by post id (per instance). A vote
 * goes to the post's own adapter; offline — or a transient connectivity
 * failure — keeps the optimistic state and queues it in the outbox; any
 * other failure rolls back.
 *
 * Every function is a fresh closure each render (as before): stable callers
 * (rows, the Reel) reach them through a `latest` ref, and the gallery memo
 * keys on `voteOverlay`, never on `effectivePost`.
 *
 * VoiceOver: with the screen reader on, votes/saves come from the card's
 * custom actions (swipes are VoiceOver gestures), so the outcome is
 * announced ("Upvoted", "Saved"). A real failure rolls back AND shows a
 * danger toast ("Couldn't vote — try again"), so it's never silent.
 */
export function useVoteOverlay(adapterForEntity: AdapterForEntity): {
  voteOverlay: Record<string, VoteOverlay>;
  setVoteOverlay: React.Dispatch<
    React.SetStateAction<Record<string, VoteOverlay>>
  >;
  effectivePost: (p: Post) => Post;
  swipeVotePost: (post: Post, target: Vote) => void;
  swipeSavePost: (post: Post) => void;
} {
  // Optimistic swipe-vote/save state, keyed by post id.
  const [voteOverlay, setVoteOverlay] = useState<Record<string, VoteOverlay>>(
    {},
  );

  // No overlay yet, but a vote still queued in the outbox (reopened offline):
  // show it as cast — the card marks it pending.
  const queuedOverlay = (p: Post): VoteOverlay | undefined => {
    const q = queuedVoteFor(p.id);
    if (q === null || q === p.userVote) return undefined;
    return { userVote: q, score: p.score + (q - p.userVote), saved: p.saved };
  };

  const effectivePost = (p: Post): Post => {
    const o = voteOverlay[p.id] ?? queuedOverlay(p);
    return o
      ? { ...p, userVote: o.userVote, score: o.score, saved: o.saved }
      : p;
  };

  const swipeVotePost = (post: Post, target: Vote) => {
    const cur = voteOverlay[post.id] ??
      queuedOverlay(post) ?? {
        userVote: post.userVote,
        score: post.score,
        saved: post.saved,
      };
    const voted = applyVote(
      { userVote: cur.userVote, score: cur.score },
      target,
    );
    setVoteOverlay((o) => ({
      ...o,
      [post.id]: { ...voted, saved: cur.saved },
    }));
    if (isScreenReaderOn() && voted.userVote !== cur.userVote)
      announce(voteWord(voted.userVote, cur.userVote));
    if (voted.userVote !== 0 && voted.userVote !== cur.userVote) {
      noteVote(voted.userVote);
      track("vote", {
        source: post.source,
        target: "post",
        dir: voted.userVote,
      });
    }
    // Offline: keep the optimistic state and queue the vote for landing.
    if (isOffline()) {
      enqueueVote(post.id, voted.userVote);
      return;
    }
    adapterForEntity(post)
      .vote(post.id, voted.userVote)
      .then((res) => {
        // Sent live: a vote queued earlier must not replay over this one.
        dropQueuedVote(post.id);
        setVoteOverlay((o) => {
          const cur = o[post.id];
          // Voted again meanwhile: this answer is about the older vote.
          if (cur && cur.userVote !== voted.userVote) return o;
          return {
            ...o,
            [post.id]: {
              userVote: res.userVote,
              score: res.score ?? cur?.score ?? voted.score,
              saved: cur?.saved ?? post.saved,
            },
          };
        });
      })
      .catch((e) => {
        // Transient connectivity: keep the optimistic state, queue it.
        if (isConnectivityError(e)) {
          enqueueVote(post.id, voted.userVote);
          return;
        }
        setVoteOverlay((o) => {
          const next = { ...o };
          delete next[post.id];
          return next;
        });
        showToast({
          message: "Couldn't vote — try again",
          icon: "alert-circle",
          tone: "danger",
          haptic: "warning",
        });
      });
  };

  const swipeSavePost = (post: Post) => {
    const cur = voteOverlay[post.id];
    const wasSaved = cur?.saved ?? post.saved;
    const nextSaved = !wasSaved;
    setVoteOverlay((o) => ({
      ...o,
      [post.id]: {
        userVote: o[post.id]?.userVote ?? post.userVote,
        score: o[post.id]?.score ?? post.score,
        saved: nextSaved,
      },
    }));
    if (isScreenReaderOn()) announce(nextSaved ? "Saved" : "Unsaved");
    if (nextSaved) noteUsage("saves");
    adapterForEntity(post)
      .save(post.id, nextSaved)
      .catch(() => {
        setVoteOverlay((o) => ({
          ...o,
          [post.id]: { ...o[post.id], saved: wasSaved },
        }));
        showToast({
          message: nextSaved
            ? "Couldn't save — try again"
            : "Couldn't unsave — try again",
          icon: "alert-circle",
          tone: "danger",
          haptic: "warning",
        });
      });
  };
  return {
    voteOverlay,
    setVoteOverlay,
    effectivePost,
    swipeVotePost,
    swipeSavePost,
  };
}

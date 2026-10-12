import type React from "react";
import { useState } from "react";

import { track } from "../../../app/analytics";
import { isOffline } from "../../../app/offline";
import { enqueueVote } from "../../../app/outbox";
import { applyVote } from "../../swipeVote";
import { isConnectivityError } from "../../../core/errors";
import type { Vote } from "../../../core/vote";
import type { Post } from "../../../core/model";
import type { AdapterForEntity, VoteOverlay } from "./types";

/**
 * Optimistic swipe-vote/save state, keyed by post id (per instance). A vote
 * goes to the post's own adapter; offline — or a transient connectivity
 * failure — keeps the optimistic state and queues it in the outbox; any
 * other failure rolls back.
 *
 * Every function is a fresh closure each render (as before): stable callers
 * (rows, the Reel) reach them through a `latest` ref, and the gallery memo
 * keys on `voteOverlay`, never on `effectivePost`.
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

  const effectivePost = (p: Post): Post => {
    const o = voteOverlay[p.id];
    return o
      ? { ...p, userVote: o.userVote, score: o.score, saved: o.saved }
      : p;
  };

  const swipeVotePost = (post: Post, target: Vote) => {
    const cur = voteOverlay[post.id] ?? {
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
    if (voted.userVote !== 0 && voted.userVote !== cur.userVote)
      track("vote", {
        source: post.source,
        target: "post",
        dir: voted.userVote,
      });
    // Offline: keep the optimistic state and queue the vote for landing.
    if (isOffline()) {
      enqueueVote(post.id, voted.userVote);
      return;
    }
    adapterForEntity(post)
      .vote(post.id, voted.userVote)
      .then((res) =>
        setVoteOverlay((o) => ({
          ...o,
          [post.id]: {
            userVote: res.userVote,
            score: res.score,
            saved: o[post.id]?.saved ?? post.saved,
          },
        })),
      )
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
    adapterForEntity(post)
      .save(post.id, nextSaved)
      .catch(() =>
        setVoteOverlay((o) => ({
          ...o,
          [post.id]: { ...o[post.id], saved: wasSaved },
        })),
      );
  };
  return {
    voteOverlay,
    setVoteOverlay,
    effectivePost,
    swipeVotePost,
    swipeSavePost,
  };
}

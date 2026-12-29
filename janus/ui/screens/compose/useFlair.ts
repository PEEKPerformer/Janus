import { useEffect, useState } from "react";

import {
  loadPostFlairs,
  loadPostRequirements,
  peekPostFlairs,
  peekPostRequirements,
} from "../../../app/communityExtras";
import type { SourceAdapter } from "../../../core/adapter";
import type { JanusId } from "../../../core/ids";
import type { PostFlairChoice, PostRequirements } from "../../../core/model";

/**
 * A community's post flairs and the one chosen (Reddit). The choice belongs
 * to the community it was made for: moving the post elsewhere shows none, and
 * coming back finds it again. A draft hands its flair over with `choose`.
 */
export function useFlair(
  adapter: SourceAdapter | null,
  communityId: JanusId | undefined,
) {
  const can = !!adapter?.getPostFlairs && !!communityId;
  const [choices, setChoices] = useState<PostFlairChoice[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const [chosen, setChosen] = useState<{ communityId: string; id: string }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!can) {
      setChoices([]);
      setStatus("ready");
      return;
    }
    let alive = true;
    const show = (list: PostFlairChoice[]) => {
      if (!alive) return;
      setChoices(list);
      setStatus("ready");
    };
    // Cached per account + community: shown at once, refreshed quietly.
    const cached = peekPostFlairs(adapter, communityId);
    setChoices(cached?.value ?? []);
    setStatus(cached ? "ready" : "loading");
    loadPostFlairs(adapter, communityId, { onRefresh: show })
      .then(show)
      .catch(() => alive && !cached && setStatus("failed"));
    return () => {
      alive = false;
    };
  }, [adapter, communityId, can, attempt]);

  const id = chosen?.communityId === communityId ? chosen?.id : undefined;
  const selected = choices.find((c) => c.id === id);
  return {
    choices,
    status,
    /**
     * What to send. A flair the community has since dropped isn't sent, but
     * one that can't be checked (the list won't load) still is.
     */
    id: status === "ready" ? selected?.id : id,
    selected,
    choose: (forCommunity: string | undefined, flairId: string | undefined) =>
      setChosen(
        forCommunity && flairId
          ? { communityId: forCommunity, id: flairId }
          : undefined,
      ),
    retry: () => setAttempt((n) => n + 1),
  };
}

/** What the community asks of a new post, as soon as that's known. */
export function useRequirements(
  adapter: SourceAdapter | null,
  communityId: JanusId | undefined,
): PostRequirements | undefined {
  const [asks, setAsks] = useState<PostRequirements>();
  useEffect(() => {
    if (!adapter?.getPostRequirements || !communityId) {
      setAsks(undefined);
      return;
    }
    let alive = true;
    const show = (r: PostRequirements | null) =>
      alive && setAsks(r ?? undefined);
    setAsks(peekPostRequirements(adapter, communityId));
    loadPostRequirements(adapter, communityId, { onRefresh: show })
      .then(show)
      // Posting works without them; Reddit's own refusal just says less.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [adapter, communityId]);
  return asks;
}

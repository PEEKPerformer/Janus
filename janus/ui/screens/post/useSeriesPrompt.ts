import { useCallback, useEffect, useState } from "react";
import type { Post } from "../../../core/model";
import { listHistory } from "../../../app/threadVisits";
import {
  seriesKeyForTitle,
  initThreadSeries,
  isFollowedSeries,
  followSeries,
} from "../../../app/threadSeries";
import {
  isSeriesSuggestionDismissed,
  dismissSeriesSuggestion,
} from "../../../app/hints";
import { showToast } from "../../components/Toast";

/**
 * Teach series-following at the moment it matters: you're reading another
 * edition of a series you've read before but never followed.
 */
export function useSeriesPrompt(post: Post) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let alive = true;
    void initThreadSeries().then(() => {
      if (!alive) return;
      const key = seriesKeyForTitle(post.title);
      if (!key || key.split(" ").length < 2) return;
      if (isFollowedSeries(post.community.id, post.title)) return;
      if (isSeriesSuggestionDismissed(post.community.id, key)) return;
      const prior = listHistory().filter(
        (v) =>
          v.id !== post.id &&
          (v.communityId
            ? v.communityId === post.community.id
            : v.community === post.community.handle &&
              v.source === post.source) &&
          seriesKeyForTitle(v.title) === key,
      ).length;
      if (prior >= 1) setShow(true);
    });
    return () => {
      alive = false;
    };
  }, [post.id]);

  const follow = useCallback(() => {
    followSeries(post);
    setShow(false);
    showToast({
      message: "Following — see your Briefing",
      icon: "calendar-outline",
      tone: "success",
    });
  }, [post]);
  const dismiss = useCallback(() => {
    dismissSeriesSuggestion(post.community.id, seriesKeyForTitle(post.title));
    setShow(false);
  }, [post.community.id, post.title]);

  return { show, follow, dismiss };
}

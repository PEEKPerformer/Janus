import { useEffect, useRef, useState } from "react";

import { track } from "../../../app/analytics";
import { subscriptionOf } from "../../../app/communityAbout";
import {
  emitSubscriptionChanged,
  onSubscriptionChanged,
} from "../../../app/subscriptionEvents";
import { isCommunitySnapshot } from "../../communityNav";
import { showToast } from "../../components/Toast";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community } from "../../../core/model";
import { hasHome } from "../../../core/adapter";

/**
 * Follow state for the community on screen (its feed, its About page):
 * optimistic, with a per-instance busy guard. A change is broadcast on the
 * shared `subscriptionEvents` bus so the drawer/picker patch their lists
 * (D11), and heard from it: following on About must show on the feed under it.
 * It starts from the last change made here, not just from `community`, which
 * can be a search result from before you followed it.
 *
 * `toggleFollow` is a fresh closure every render.
 */
export function useCommunityFollow(
  community: Community | null,
  /** Non-null whenever `community` is. */
  communityAdapter: SourceAdapter | null,
): {
  following: boolean;
  canFollow: boolean;
  toggleFollow: () => Promise<void>;
} {
  const [following, setFollowing] = useState(false);
  const followBusy = useRef(false);
  useEffect(() => {
    const now = community ? subscriptionOf(community) : "none";
    // Pending = you asked and the other instance hasn't confirmed yet.
    setFollowing(now === "subscribed" || now === "pending");
  }, [community?.id, community?.subscription, communityAdapter?.account.id]);
  useEffect(
    () =>
      onSubscriptionChanged((change) => {
        if (change.communityId === community?.id)
          setFollowing(change.subscribed);
      }),
    [community?.id],
  );
  // Not while it's unknown whether you already follow it.
  const canFollow =
    !!community &&
    !isCommunitySnapshot(community) &&
    hasHome(communityAdapter!);
  const toggleFollow = async () => {
    if (!community || followBusy.current) return;
    followBusy.current = true;
    const next = !following;
    setFollowing(next);
    track("subscribe", { source: community.source, on: next });
    try {
      await communityAdapter!.setSubscription(community.id, next);
      // D11: the drawer/picker patch their subscription lists from this.
      emitSubscriptionChanged({
        communityId: community.id,
        subscribed: next,
        community,
      });
      showToast({
        message: next
          ? `Following ${community.handle}`
          : `Unfollowed ${community.handle}`,
        icon: next ? "checkmark-circle" : undefined,
        tone: next ? "success" : "default",
      });
    } catch {
      setFollowing(!next);
      showToast({
        message: `Couldn't ${next ? "follow" : "unfollow"} ${community.handle}`,
        tone: "danger",
      });
    } finally {
      followBusy.current = false;
    }
  };
  return { following, canFollow, toggleFollow };
}

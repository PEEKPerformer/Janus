import { useEffect, useRef, useState } from "react";

import { track } from "../../../app/analytics";
import { emitSubscriptionChanged } from "../../../app/subscriptionEvents";
import { isCommunitySnapshot } from "../../communityNav";
import { showToast } from "../../components/Toast";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community } from "../../../core/model";

/**
 * Follow state for the currently-viewed community (optimistic), with a
 * per-instance busy guard. A change is broadcast on the shared
 * `subscriptionEvents` bus so the drawer/picker patch their lists (D11).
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
    setFollowing(community?.subscription === "subscribed");
  }, [community?.id, community?.subscription]);
  // Not while it's unknown whether you already follow it.
  const canFollow =
    !!community &&
    !isCommunitySnapshot(community) &&
    !communityAdapter!.account.isGuest;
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

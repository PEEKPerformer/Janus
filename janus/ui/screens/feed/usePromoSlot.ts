import { useEffect, useState } from "react";

import {
  clearApprovalReminder,
  maybeCheckApproval,
} from "../../../app/aiLensReminder";
import { hasSeenHint, markHintSeen } from "../../../app/hints";
import { getPangramState } from "../../../app/pangramModel";
import type { FeedRouteCaps } from "./feedRoute";
import { useHintSeen } from "../../hooks";
import type { FirstRunState } from "../../../app/firstRun";
import {
  HINT_ADD_REDDIT,
  HINT_FINISH_SETUP,
  pickPromo,
  type FeedScopeId,
  type PromoId,
} from "../../../app/firstRunFeed";

/**
 * The approval-wait reminder: Pangram's gate takes days — when access finally
 * opens, say so right here instead of hoping they re-check. Root feed only
 * (`caps.rootPromos`); checked once on mount. Its own hook so this effect
 * keeps running before the post menu's tip effect, as it always has.
 */
export function useApprovalReminder(caps: FeedRouteCaps): {
  approvalReady: boolean;
  dismissApproval: () => void;
} {
  const [approvalReady, setApprovalReady] = useState(false);
  useEffect(() => {
    // Root feed only — a pushed community never shows the reminder.
    if (!caps.rootPromos) return;
    void maybeCheckApproval((url, init) => fetch(url, init)).then(
      setApprovalReady,
    );
  }, []);
  return {
    approvalReady,
    dismissApproval: () => {
      clearApprovalReminder();
      setApprovalReady(false);
    },
  };
}

/**
 * Which promo card the list header shows — `pickPromo` (firstRunFeed): the
 * approval reminder, the gallery offer, "Add Reddit" (a signed-out Reddit
 * outside the Lemmy scope; it replaced the old warning strip), "Finish
 * setting up" (after a forced onboarding skip), the AI Lens hero, the
 * long-press tip. All but the gallery offer are root-only.
 *
 * The hero/tip follow onboarding: legacy installs as before; onboarded ones
 * see the tip from the second launch and the hero only after "Maybe later"
 * plus three launches. `aiHeroSeen` is a one-time snapshot of the
 * `aiLens.hero` hint per instance (preserved quirk); the other hints are live.
 */
export function usePromoSlot({
  caps,
  scope,
  oneCommunity,
  approvalReady,
  galleryOfferVisible,
  redditIsGuest,
  longPressTipSeen,
  firstRun,
}: {
  caps: FeedRouteCaps;
  scope: FeedScopeId;
  /** A single community (or a multireddit) is open in the root feed. */
  oneCommunity?: boolean;
  approvalReady: boolean;
  galleryOfferVisible: boolean;
  redditIsGuest: boolean;
  longPressTipSeen: boolean;
  firstRun: FirstRunState;
}): { kind: PromoId | null; dismissHero: () => void } {
  const addRedditSeen = useHintSeen(HINT_ADD_REDDIT);
  const finishSetupSeen = useHintSeen(HINT_FINISH_SETUP);
  const [aiHeroSeen, setAiHeroSeen] = useState(() =>
    hasSeenHint("aiLens.hero"),
  );
  const dismissHero = () => {
    markHintSeen("aiLens.hero");
    setAiHeroSeen(true);
  };
  return {
    kind: pickPromo({
      isCommunityRoute: !caps.rootPromos,
      scope,
      oneCommunity,
      approvalReady,
      galleryOfferVisible,
      redditIsGuest,
      addRedditSeen,
      finishSetupSeen,
      aiHeroSeen,
      pangramPhase: getPangramState().phase,
      longPressTipSeen,
      firstRun,
    }),
    dismissHero,
  };
}

import React from "react";

import { Banner } from "../../components/Banner";
import { markHintSeen } from "../../../app/hints";
import type { GalleryOffer } from "../../useOfferGalleryMode";
import { resetFirstRun } from "../../../app/firstRun";
import {
  ADD_REDDIT_PROMO,
  FINISH_SETUP_PROMO,
  HINT_ADD_REDDIT,
  HINT_FINISH_SETUP,
  type PromoId,
} from "../../../app/firstRunFeed";
import type { FeedNavigation } from "./types";
import { useScreenReader } from "../../a11y";

/** The single promo card in the list header (X3); `kind` comes from pickPromo. */
export function PromoSlot({
  kind,
  navigation,
  onDismissApproval,
  galleryOffer,
  onDismissHero,
  onSignInReddit,
}: {
  kind: PromoId;
  navigation: Pick<FeedNavigation, "navigate">;
  onDismissApproval: () => void;
  galleryOffer: Pick<GalleryOffer, "accept" | "dismiss">;
  onDismissHero: () => void;
  onSignInReddit: () => void;
}) {
  // VoiceOver users reach the post menu as the card's "More actions".
  const screenReader = useScreenReader();
  switch (kind) {
    case "approval":
      return (
        <Banner
          tone="success"
          icon="checkmark-circle-outline"
          title="AI Lens access approved"
          message="Finish setup to start labeling AI in your feed."
          primaryAction={{
            label: "Finish setup",
            onPress: () => navigation.navigate("AiLens"),
          }}
          onDismiss={onDismissApproval}
          dismissLabel="Dismiss approval reminder"
          testID="promo-approval"
        />
      );
    case "gallery":
      return (
        <Banner
          tone="promo"
          icon="images-outline"
          message="Mostly images here"
          primaryAction={{
            label: "View as gallery",
            onPress: galleryOffer.accept,
          }}
          onDismiss={galleryOffer.dismiss}
          testID="gallery-offer"
        />
      );
    case "addReddit":
      // Signed-out Reddit sits out of the merged feed; this is the way in.
      return (
        <Banner
          tone="promo"
          icon={ADD_REDDIT_PROMO.icon}
          title={ADD_REDDIT_PROMO.title}
          message={ADD_REDDIT_PROMO.message}
          primaryAction={{
            label: ADD_REDDIT_PROMO.primaryLabel,
            onPress: () => {
              markHintSeen(HINT_ADD_REDDIT);
              onSignInReddit();
            },
          }}
          secondaryAction={{
            label: ADD_REDDIT_PROMO.secondaryLabel,
            onPress: () => markHintSeen(HINT_ADD_REDDIT),
          }}
          testID={ADD_REDDIT_PROMO.testID}
        />
      );
    case "finishSetup":
      // Onboarding was force-skipped (it kept crashing): offer it again.
      return (
        <Banner
          tone="promo"
          icon={FINISH_SETUP_PROMO.icon}
          title={FINISH_SETUP_PROMO.title}
          message={FINISH_SETUP_PROMO.message}
          primaryAction={{
            label: FINISH_SETUP_PROMO.primaryLabel,
            onPress: () => {
              resetFirstRun();
              navigation.navigate("Onboarding");
            },
          }}
          secondaryAction={{
            label: FINISH_SETUP_PROMO.secondaryLabel,
            onPress: () => markHintSeen(HINT_FINISH_SETUP),
          }}
          testID={FINISH_SETUP_PROMO.testID}
        />
      );
    case "aiHero":
      // AI Lens is the flagship: pitched until set up or waved off. Credits
      // the detector (Open Pangram, by Pangram Labs) and that it runs on-device.
      return (
        <Banner
          tone="promo"
          icon="scan-outline"
          title="Know what's AI — before you tap"
          message="AI Lens labels AI-written posts on-device with Open Pangram by Pangram Labs."
          primaryAction={{
            label: "Set up",
            onPress: () => {
              onDismissHero();
              navigation.navigate("AiLens");
            },
          }}
          secondaryAction={{ label: "Not now", onPress: onDismissHero }}
          testID="promo-ai-lens"
        />
      );
    case "tip":
      return (
        <Banner
          tone="info"
          icon="bulb-outline"
          message={
            screenReader
              ? "On any post, swipe up or down to More actions for Read Later, follow series, mute and more."
              : "Long-press any post for Read Later, follow series, mute and more."
          }
          onDismiss={() => markHintSeen("feed.longPress")}
          dismissLabel="Dismiss tip"
          testID="promo-tip"
        />
      );
  }
}

import { useSyncExternalStore } from "react";

import {
  getFirstRun,
  subscribeFirstRun,
  type FirstRunState,
} from "../../../app/firstRun";

/**
 * The live first-run state (shared store): gates the starter home and the
 * promo slot's onboarding-aware cards (add Reddit, finish setup, the AI Lens
 * hero and the long-press tip).
 */
export function useFirstRun(): FirstRunState {
  return useSyncExternalStore(subscribeFirstRun, getFirstRun, getFirstRun);
}

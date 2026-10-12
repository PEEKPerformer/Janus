import type {
  FirstRunChoices,
  FirstRunState,
  OnboardingCaps,
  OnboardingStepId,
} from "../../../app/firstRun";

/** What the shell hands every step. */
export interface StepProps {
  state: FirstRunState;
  caps: OnboardingCaps;
  /** Save `choices` (if any) and advance to the step after this one. */
  next: (choices?: Partial<FirstRunChoices>) => void;
  /** Jump to a specific step (e.g. the Reddit-only interstitial's "Add Lemmy too"). */
  goTo: (step: OnboardingStepId, choices?: Partial<FirstRunChoices>) => void;
  /** End the flow: "done" (Privacy) or "skipped" (any Skip). */
  finish: (status: "done" | "skipped", opts?: { analytics?: boolean }) => void;
  /** Count a step the user passed on ("Not now", "Skip"), for the completion event. */
  noteSkipped: (step: OnboardingStepId) => void;
  /** Signed-in follows that failed in Picks — one toast after the flow ends. */
  noteFollowFailures: (n: number) => void;
}

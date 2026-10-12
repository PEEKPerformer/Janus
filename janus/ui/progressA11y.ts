/**
 * VoiceOver for long-running progress (Plane Mode packing, the AI Lens model
 * download). A bar is just a coloured View, so VoiceOver can't see it; and a
 * screen reader user needs to hear that a minutes-long job started, how far it
 * got and how it ended, without hunting for the bar.
 *
 * API:
 *   progressBarA11y(label, frac, text?)   // spread onto the bar's track View:
 *       // accessible, role "progressbar", label, value {min 0, max 100, now, text}
 *   useProgressAnnouncements(name, frac)
 *       // frac: 0..1 while running, null/undefined when idle.
 *       // Announces "<name> started", then "<name> 25 percent" / 50 / 75 as
 *       // the job crosses each quarter. Completion and stop are the caller's
 *       // (it knows which happened): announce("Pack ready") etc.
 *
 * Example:
 *   useProgressAnnouncements("Packing", running ? done / total : null);
 *   <View {...progressBarA11y("Packing progress", frac, `${done} of ${total}`)} />
 */
import { useEffect, useRef } from "react";
import type { AccessibilityRole } from "react-native";
import { announce } from "./a11y";

/** The 0–100 integer VoiceOver reads for a 0..1 fraction (clamped). */
export function percentOf(frac: number): number {
  if (!Number.isFinite(frac)) return 0;
  return Math.max(0, Math.min(100, Math.round(frac * 100)));
}

export function progressBarA11y(
  label: string,
  frac: number,
  text?: string,
): {
  accessible: true;
  accessibilityRole: AccessibilityRole;
  accessibilityLabel: string;
  accessibilityValue: { min: number; max: number; now: number; text: string };
} {
  const now = percentOf(frac);
  return {
    accessible: true,
    accessibilityRole: "progressbar",
    accessibilityLabel: label,
    accessibilityValue: {
      min: 0,
      max: 100,
      now,
      text: text ? `${now} percent, ${text}` : `${now} percent`,
    },
  };
}

/** Which quarter (0–3) a fraction has reached; 4 = done. */
export function quarterOf(frac: number): number {
  return Math.min(4, Math.floor(percentOf(frac) / 25));
}

export function useProgressAnnouncements(
  name: string,
  frac: number | null | undefined,
): void {
  const running = frac != null;
  const lastQuarter = useRef<number | null>(null);
  useEffect(() => {
    if (!running) {
      lastQuarter.current = null;
      return;
    }
    if (lastQuarter.current == null) {
      lastQuarter.current = quarterOf(frac);
      announce(`${name} started`);
      return;
    }
    const q = quarterOf(frac);
    if (q > lastQuarter.current) {
      lastQuarter.current = q;
      // 100% is the caller's completion announcement, not a progress step.
      if (q < 4) announce(`${name} ${q * 25} percent`);
    }
  }, [name, running, frac]);
}

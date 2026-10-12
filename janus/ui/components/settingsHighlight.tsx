/**
 * Settings search → "take me to that row". The root page's search opens a
 * sub-page with `highlight: <entry label>`; the page's layout provides this
 * context, and the row whose title matches the label scrolls itself into view
 * and briefly tints (≈1.8 s).
 *
 * Rows opt in with {@link useSettingsHighlight}(title): ListRow (so ToggleRow,
 * PickerRow, NavRow, ActionRow), SettingRowShell rows (SegmentedRow,
 * StepperRow, the accent picker) and SectionHeader. Outside a provider the hook
 * is inert, so the primitives cost nothing elsewhere.
 */
import React, { createContext, useCallback, useContext, useRef } from "react";
import type { View } from "react-native";

export interface SettingsHighlightValue {
  /** Normalized label to find (see {@link normalizeHighlight}). */
  target?: string;
  /** The tint is showing (it fades after a moment; the scroll happens once). */
  active: boolean;
  /** The matching row reports its node once laid out; the page scrolls to it. */
  reveal?: (node: View) => void;
}

const Ctx = createContext<SettingsHighlightValue>({ active: false });

export const SettingsHighlightProvider = Ctx.Provider;

/** Case-, whitespace- and trailing-ellipsis-insensitive key for matching. */
export function normalizeHighlight(label: string): string {
  return label
    .trim()
    .replace(/(…|\.\.\.)$/, "")
    .trim()
    .toLowerCase();
}

/**
 * For a row titled `title`: whether it's the highlighted one, plus a ref and
 * an onLayout to spread onto its outer View so the page can scroll to it.
 */
export function useSettingsHighlight(title: string | undefined): {
  highlighted: boolean;
  ref: React.RefObject<View | null>;
  onLayout?: () => void;
} {
  const { target, active, reveal } = useContext(Ctx);
  const ref = useRef<View | null>(null);
  const matches = !!target && !!title && normalizeHighlight(title) === target;
  const onLayout = useCallback(() => {
    if (ref.current) reveal?.(ref.current);
  }, [reveal]);
  return {
    highlighted: matches && active,
    ref,
    onLayout: matches && reveal ? onLayout : undefined,
  };
}

/**
 * Settings search → "take me to that row". The root page's search opens a
 * sub-page with `highlight: <entry label>`; the page's layout provides this
 * context, and the row whose title matches the label scrolls itself into view
 * and briefly tints (≈1.8 s).
 *
 * Rows opt in with {@link useSettingsHighlight}(title): ListRow (so ToggleRow,
 * PickerRow, NavRow, ActionRow), SettingRowShell rows (SegmentedRow,
 * StepperRow, the accent picker) and SectionHeader. Outside a provider the hook
 * is inert, so the primitives cost nothing elsewhere. A page is a provider of
 * {@link useSettingsReveal}'s value: SettingsPageLayout, and the Plane Mode
 * and AI Lens screens, which lay themselves out.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { View } from "react-native";

import { focusOn } from "../a11y";
import { useReduceMotion } from "../motion";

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

/** How long a settings-search hit stays tinted after the page opens. */
const HIGHLIGHT_MS = 1800;

/**
 * The provider value for a page a search hit opened at `label`: the matching
 * row tints for a moment, scrolls into view once, and takes VoiceOver's focus.
 * `content` is the view the rows are laid out in; `scrollTo` gets the offset
 * within it.
 */
export function useSettingsReveal(
  label: string | undefined,
  content: React.RefObject<View | null>,
  scrollTo: (y: number, animated: boolean) => void,
): SettingsHighlightValue {
  const reduceMotion = useReduceMotion();
  const revealed = useRef(false);
  const cancelFocus = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelFocus.current?.(), []);
  const scroll = useRef(scrollTo);
  scroll.current = scrollTo;
  const [active, setActive] = useState(!!label);
  useEffect(() => {
    if (!label) return;
    const id = setTimeout(() => setActive(false), HIGHLIGHT_MS);
    return () => clearTimeout(id);
  }, [label]);
  return useMemo<SettingsHighlightValue>(
    () => ({
      target: label ? normalizeHighlight(label) : undefined,
      active,
      reveal: (node) => {
        if (revealed.current || !content.current) return;
        revealed.current = true;
        // VoiceOver: land on the found row once the scroll settles (A35),
        // after the push transition has moved focus to the new page.
        cancelFocus.current = focusOn(node, reduceMotion ? 450 : 750);
        try {
          node.measureLayout(content.current, (_x, y) => {
            // Leave a little context above the row.
            scroll.current(Math.max(0, y - 96), !reduceMotion);
          });
        } catch {
          /* measurement unavailable (tests) — the tint still shows */
        }
      },
    }),
    [label, active, reduceMotion, content],
  );
}

/**
 * Window-size classes and readable widths (iPad multitasking, Stage Manager,
 * rotation).
 *
 * API:
 *   layoutFor(w, isPad) → { cls, width, feedW, sidebarW }   (pure)
 *     compact   phone (any orientation), or a pad window < 700pt
 *               (Slide Over, narrow Split View). One column, overlay drawer.
 *     medium    700–1023pt: feed column (clamp(42% w, 340, 420)) + post pane;
 *               the drawer stays an overlay.
 *     expanded  ≥1024pt: persistent sidebar (264, or 300 from 1180pt) + feed
 *               column (clamp(32% w, 340, 420)) + post pane (≥400pt).
 *   useLayout()          the layout for the current window (re-renders on resize)
 *   useLayoutClass()     just its `cls`
 *   isPadDevice()        Platform.isPad on iOS (false elsewhere / in jest unless
 *                        spied: `jest.spyOn(Platform, "isPad", "get")`)
 *   READABLE_WIDTH       680 — the widest a column of running text should get
 *   readableInset(w)     horizontal padding that centers a READABLE_WIDTH
 *                        column in a container `w` wide (0 when it already fits)
 *   useReadableInsets(containerW?)  → { paddingHorizontal } for a list's
 *                        `contentContainerStyle` (FlashList v2 supports it) or
 *                        a screen's body. Measures the enclosing pane
 *                        (PaneWidthContext) when given no width, else the window.
 *   PaneWidthContext / usePaneWidth()  the width of the pane a view renders in
 *                        (the split feed column, the detail pane); the window
 *                        width outside any pane. Size image renditions and
 *                        readable columns from this, not the window.
 *
 * A phone is ALWAYS compact, whatever its width: an iPhone in landscape
 * (874pt) must not get split view (I1).
 */
import React, { createContext, useContext, useMemo } from "react";
import { Platform, useWindowDimensions } from "react-native";

export type LayoutClass = "compact" | "medium" | "expanded";

export interface PaneLayout {
  cls: LayoutClass;
  /** The window width this was computed for. */
  width: number;
  /** Width of the feed column beside the post pane (the window when compact). */
  feedW: number;
  /** Width of the persistent sidebar (expanded only; 0 otherwise). */
  sidebarW: number;
}

/** Below this a pad window is compact (Slide Over, ⅓ Split View). */
export const MEDIUM_MIN_WIDTH = 700;
/** From this width the sidebar becomes persistent. */
export const EXPANDED_MIN_WIDTH = 1024;
/** From this width the sidebar gets its roomy width. */
export const WIDE_SIDEBAR_MIN_WIDTH = 1180;
export const READABLE_WIDTH = 680;

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

export function layoutFor(w: number, isPad: boolean): PaneLayout {
  if (!isPad || !(w >= MEDIUM_MIN_WIDTH)) {
    return { cls: "compact", width: w, feedW: w, sidebarW: 0 };
  }
  if (w < EXPANDED_MIN_WIDTH) {
    return {
      cls: "medium",
      width: w,
      feedW: clamp(Math.round(w * 0.42), 340, 420),
      sidebarW: 0,
    };
  }
  return {
    cls: "expanded",
    width: w,
    feedW: clamp(Math.round(w * 0.32), 340, 420),
    sidebarW: w >= WIDE_SIDEBAR_MIN_WIDTH ? 300 : 264,
  };
}

export function isPadDevice(): boolean {
  return Platform.OS === "ios" && Platform.isPad === true;
}

export function useLayout(): PaneLayout {
  const { width } = useWindowDimensions();
  const pad = isPadDevice();
  return useMemo(() => layoutFor(width, pad), [width, pad]);
}

export function useLayoutClass(): LayoutClass {
  return useLayout().cls;
}

/** Padding that centers a `max`-wide column in a container `w` wide. */
export function readableInset(w: number, max: number = READABLE_WIDTH): number {
  if (!(w > max)) return 0;
  return Math.floor((w - max) / 2);
}

/**
 * The width of the pane a view renders in. Provided by the split layout (feed
 * column, detail pane); `undefined` means "the whole window".
 */
export const PaneWidthContext = createContext<number | undefined>(undefined);

export function usePaneWidth(): number {
  const pane = useContext(PaneWidthContext);
  const { width } = useWindowDimensions();
  return pane ?? width;
}

/**
 * `{ paddingHorizontal }` that keeps content within {@link READABLE_WIDTH},
 * centered in `containerW` (default: the enclosing pane, else the window).
 * Spread it into a list's `contentContainerStyle` or a body View's style; add
 * your own base padding on the children.
 */
export function useReadableInsets(containerW?: number): {
  paddingHorizontal: number;
} {
  const pane = usePaneWidth();
  const inset = readableInset(containerW ?? pane);
  return useMemo(() => ({ paddingHorizontal: inset }), [inset]);
}

/** Provide a pane's width to everything rendered inside it. */
export function PaneWidth({
  width,
  children,
}: {
  width: number | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  return React.createElement(
    PaneWidthContext.Provider,
    { value: width },
    children,
  );
}

/**
 * Janus design system. A small, deliberate set of tokens (color, spacing,
 * radius, type, icon size, hit target) with light + dark palettes resolved from
 * the OS color scheme. Per-source accents (Reddit orange, Lemmy green, a gold for
 * Hacker News, whose own orange is a shade off Reddit's) and their
 * darker *Active variants (for white-on-tint contrast) sit alongside the neutral
 * Janus indigo. `depthRails` is a dedicated low-chroma ramp for comment nesting
 * so structural rails never borrow the vote/source semantic colors.
 *
 * Colour rules of thumb (see /tmp/janus-ui-audit/PRIMITIVES.md):
 *  - A filled accent surface that carries text/icons uses `accentActive` as the
 *    fill and `onAccent` for its content — never a literal "#fff".
 *  - Accent-coloured *text* or glyphs on bg/card use `accentText` (guaranteed
 *    4.5:1 on bg, card and bgElevated even for a custom yellow/white accent).
 *  - Content over photos/video uses `onMedia`, over a `mediaScrim` backdrop.
 *  - Modal/sheet backdrops use `scrim` (`overlay` is its legacy alias).
 *  - `onAccent` / `accentText` are DERIVED in {@link applyOverrides}; never set
 *    them by hand in a palette.
 */
import React, { createContext, useContext, useMemo } from "react";
import { useColorScheme } from "react-native";

export interface Palette {
  bg: string;
  bgElevated: string;
  card: string;
  cardPressed: string;
  border: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  accent: string;
  accentActive: string;
  upvote: string;
  downvote: string;
  reddit: string;
  redditActive: string;
  lemmy: string;
  lemmyActive: string;
  hn: string;
  hnActive: string;
  danger: string;
  /** Positive outcome (approved, saved, synced). ≥4.5:1 on bg/card. */
  success: string;
  /** Caution (offline, rate-limited, pending). ≥4.5:1 on bg/card. */
  warning: string;
  /** Text/icon colour on an `accentActive` fill. Derived (WCAG 4.5:1). */
  onAccent: string;
  /** Accent for text/glyphs on bg, card and bgElevated. Derived (4.5:1). */
  accentText: string;
  /**
   * Vote/source colours for TEXT and glyphs (scores, vote arrows, source
   * names) on bg/card/bgElevated/cardPressed. Derived (4.5:1): light mode's
   * raw upvote #ff4500 is only 3.4:1 on white. Fills keep the raw tokens.
   */
  upvoteText: string;
  downvoteText: string;
  redditText: string;
  lemmyText: string;
  hnText: string;
  /** Text/icons drawn over images or video (always light). */
  onMedia: string;
  /** Translucent dark backdrop behind `onMedia` content (badges, buttons). */
  mediaScrim: string;
  /** Modal / sheet / drawer backdrop. */
  scrim: string;
  /** @deprecated legacy alias of `scrim` — kept so existing callers compile. */
  overlay: string;
  skeleton: string;
  /** Neutral, low-chroma ramp for comment nesting rails (cycled by depth). */
  depthRails: string[];
}

const rawDark: Palette = {
  bg: "#0b0b0f",
  bgElevated: "#1c1c26",
  card: "#181822",
  cardPressed: "#232330",
  border: "#30303c",
  text: "#f4f4f6",
  textSecondary: "#b3b3c0",
  textTertiary: "#9a9aa8",
  accent: "#8b7cff",
  accentActive: "#5a48d6",
  upvote: "#ff6a3d",
  downvote: "#6a8bff",
  reddit: "#ff4500",
  redditActive: "#cc3700",
  lemmy: "#00bc8c",
  lemmyActive: "#00795c",
  hn: "#d9b52a",
  hnActive: "#806600",
  danger: "#ff6b6b",
  success: "#5bb98c",
  warning: "#f0a830",
  // Placeholders: recomputed by derive() below — never hand-tuned.
  onAccent: "#ffffff",
  accentText: "#8b7cff",
  upvoteText: "#ff6a3d",
  downvoteText: "#6a8bff",
  redditText: "#ff4500",
  lemmyText: "#00bc8c",
  hnText: "#d9b52a",
  onMedia: "#ffffff",
  mediaScrim: "rgba(0,0,0,0.6)",
  scrim: "rgba(0,0,0,0.6)",
  overlay: "rgba(0,0,0,0.6)",
  skeleton: "#232330",
  depthRails: ["#3a3a48", "#46465a", "#52526a", "#5d5d78"],
};

const rawLight: Palette = {
  bg: "#f6f6f8",
  bgElevated: "#ffffff",
  card: "#ffffff",
  cardPressed: "#ececf1",
  border: "#dcdce4",
  text: "#16161a",
  textSecondary: "#51515e",
  textTertiary: "#6c6c78",
  accent: "#6c5ce7",
  accentActive: "#5a48d6",
  upvote: "#ff4500",
  downvote: "#3d6aff",
  reddit: "#ff4500",
  redditActive: "#cc3700",
  lemmy: "#00a37a",
  lemmyActive: "#00795c",
  hn: "#a67c00",
  hnActive: "#806600",
  danger: "#d62f2f",
  success: "#1f7a4d",
  warning: "#a15c00",
  // Placeholders: recomputed by derive() below — never hand-tuned.
  onAccent: "#ffffff",
  accentText: "#6c5ce7",
  upvoteText: "#ff4500",
  downvoteText: "#3d6aff",
  redditText: "#ff4500",
  lemmyText: "#00a37a",
  hnText: "#a67c00",
  onMedia: "#ffffff",
  mediaScrim: "rgba(0,0,0,0.6)",
  scrim: "rgba(0,0,0,0.4)",
  overlay: "rgba(0,0,0,0.4)",
  skeleton: "#e7e7ee",
  depthRails: ["#cfcfdc", "#c2c2d2", "#b5b5c8", "#a8a8be"],
};

export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;
/** Corner radii. `sheet` is the top corners of bottom sheets. */
export const radius = { sm: 6, md: 10, lg: 16, sheet: 20, pill: 999 } as const;
/** Icon glyph sizes. Toolbar/header actions use `lg`, inline row icons `md`. */
export const iconSize = { xs: 14, sm: 16, md: 20, lg: 24 } as const;
/** Minimum touch target (pt) — every tappable frame is at least this tall/wide. */
export const hit = 44;
/** Minimum (not fixed!) height of a screen header bar. */
export const headerHeight = 44;

const baseType = {
  /** Big page titles (Settings root, empty-screen heroes). */
  largeTitle: {
    fontSize: 28,
    fontWeight: "700" as const,
    lineHeight: 34,
    letterSpacing: -0.4,
  },
  title: {
    fontSize: 17,
    fontWeight: "700" as const,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  /** Emphasised body — row titles, card headings (replaces body + "700"). */
  headline: { fontSize: 15, fontWeight: "600" as const, lineHeight: 21 },
  body: { fontSize: 15, fontWeight: "400" as const, lineHeight: 21 },
  /** Buttons, chips, emphasised meta (replaces meta + "600"). */
  label: { fontSize: 13, fontWeight: "600" as const, lineHeight: 17 },
  meta: { fontSize: 13, fontWeight: "500" as const, lineHeight: 17 },
  small: { fontSize: 12, fontWeight: "500" as const, lineHeight: 16 },
  /** Section headers: uppercase, tracked. */
  caption: {
    fontSize: 12,
    fontWeight: "700" as const,
    lineHeight: 16,
    letterSpacing: 0.5,
    textTransform: "uppercase" as const,
  },
  /** Badges and tags — the smallest text allowed in the app. */
  micro: { fontSize: 10, fontWeight: "700" as const, lineHeight: 12 },
};
export const type = baseType;

export type TypeScale = typeof baseType;
export type TypeVariant = keyof TypeScale;

/**
 * Per-variant cap passed as `maxFontSizeMultiplier` (iOS Dynamic Type is applied
 * on top of the in-app font scale, so chrome must cap or it clips). Content
 * text (`undefined`) is uncapped. Chrome titles 1.3, chips/labels 1.5,
 * section-header captions 2.0, badges/micro 1.2. {@link JText} applies these automatically.
 */
export const maxFontScale: Record<TypeVariant, number | undefined> = {
  largeTitle: 1.3,
  title: undefined,
  headline: undefined,
  body: undefined,
  label: 1.5,
  meta: undefined,
  small: undefined,
  // Section headers wrap freely (they sit in scrolling lists), so they may
  // grow as far as the user's text size: 2.0 rather than the chip cap.
  caption: 2.0,
  micro: 1.2,
};
/** Cap for text inside fixed chrome (header titles, tab labels). */
export const CHROME_MAX_FONT_SCALE = 1.3;

/**
 * A type style for a SINGLE-LINE `<TextInput>`: the variant minus its
 * `lineHeight`. On iOS (Fabric), a field styled with a lineHeight drops every
 * keystroke after the first in a fast burst typed into it for the first time
 * ("linux" from a hardware keyboard lands as "l"; later bursts are fine). The
 * lineHeight gives the text an NSParagraphStyle the field's initial typing
 * attributes lack, and RN re-syncs typing attributes from the first character;
 * that one-time change resets UIKit's pending key input. Controlled or not
 * makes no difference; dropping the lineHeight does. Single-line fields don't
 * need it (UITextField centres its one line), so size them with padding /
 * minHeight instead.
 *
 *   <TextInput style={[singleLineInputType(t.type.body), styles.input]} />
 */
export function singleLineInputType<T extends { lineHeight?: number }>(
  style: T,
): Omit<T, "lineHeight"> {
  const out: Partial<T> = { ...style };
  delete out.lineHeight;
  return out as Omit<T, "lineHeight">;
}

/** Multiply every text style's fontSize + lineHeight by the user's font scale. */
function scaleType(scale: number): TypeScale {
  if (scale === 1) return baseType;
  const out = {} as Record<TypeVariant, unknown>;
  for (const k of Object.keys(baseType) as TypeVariant[]) {
    const v = baseType[k];
    out[k] = {
      ...v,
      fontSize: Math.round(v.fontSize * scale),
      lineHeight: Math.round(v.lineHeight * scale),
    };
  }
  return out as TypeScale;
}

export interface Theme {
  scheme: "light" | "dark";
  colors: Palette;
  spacing: typeof spacing;
  radius: typeof radius;
  type: TypeScale;
  iconSize: typeof iconSize;
  /** Minimum touch target (44). */
  hit: number;
  /** Minimum header bar height (44) — use as `minHeight`, never `height`. */
  headerHeight: number;
  maxFontScale: typeof maxFontScale;
}

/** Normalize a user-entered accent to "#rrggbb", or undefined if invalid. */
export function clampHex(h?: string): string | undefined {
  if (!h) return undefined;
  const m = /^#?([0-9a-fA-F]{6})$/.exec(h.trim());
  return m ? `#${m[1].toLowerCase()}` : undefined;
}

/** Darken a #rrggbb color by a fraction (0..1) — used for the *Active accent. */
export function darken(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) =>
    Math.max(0, Math.min(255, Math.round(((n >> shift) & 255) * (1 - amount))));
  const v = (ch(16) << 16) + (ch(8) << 8) + ch(0);
  return `#${v.toString(16).padStart(6, "0")}`;
}

/** Lighten a #rrggbb color toward white by a fraction (0..1). */
export function lighten(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => {
    const c = (n >> shift) & 255;
    return Math.max(0, Math.min(255, Math.round(c + (255 - c) * amount)));
  };
  const v = (ch(16) << 16) + (ch(8) << 8) + ch(0);
  return `#${v.toString(16).padStart(6, "0")}`;
}

/** "#rrggbb" + alpha (0..1) → "rgba(r,g,b,a)" — for tints over a surface. */
export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** WCAG 2.x relative luminance of a #rrggbb colour (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const n = parseInt(hex.slice(1, 7), 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * lin((n >> 16) & 255) +
    0.7152 * lin((n >> 8) & 255) +
    0.0722 * lin(n & 255)
  );
}

/** WCAG contrast ratio between two #rrggbb colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA for normal-size text. */
export const MIN_TEXT_CONTRAST = 4.5;
const LIGHT_INK = "#ffffff";
const DARK_INK = "#111111";

/**
 * The legible ink (white or near-black) for content on a solid `fill`: white
 * when it clears 4.5:1, otherwise whichever of the two contrasts more. Use for
 * any filled surface whose colour isn't a fixed token (source tints, chips).
 */
export function readableOn(fill: string): string {
  const w = contrastRatio(LIGHT_INK, fill);
  if (w >= MIN_TEXT_CONTRAST) return LIGHT_INK;
  return contrastRatio(DARK_INK, fill) > w ? DARK_INK : LIGHT_INK;
}

/**
 * Step `color` away from the surfaces (lighter on dark surfaces, darker on light
 * ones) until it reaches 4.5:1 against every one of them. Returns the colour
 * unchanged when it already passes.
 */
export function ensureContrast(color: string, surfaces: string[]): string {
  const passes = (c: string) =>
    surfaces.every((s) => contrastRatio(c, s) >= MIN_TEXT_CONTRAST);
  if (passes(color)) return color;
  const meanLum =
    surfaces.reduce((acc, s) => acc + relativeLuminance(s), 0) /
    Math.max(1, surfaces.length);
  const step = meanLum < 0.5 ? lighten : darken;
  for (let i = 1; i <= 20; i++) {
    const c = step(color, i * 0.05);
    if (passes(c)) return c;
  }
  return meanLum < 0.5 ? LIGHT_INK : "#000000";
}

/** Recompute the accent-derived tokens for the palette's current colours. */
function derive(p: Palette): Palette {
  const surfaces = [p.bg, p.card, p.bgElevated];
  const textSurfaces = [...surfaces, p.cardPressed];
  return {
    ...p,
    onAccent: readableOn(p.accentActive),
    accentText: ensureContrast(p.accent, surfaces),
    upvoteText: ensureContrast(p.upvote, textSurfaces),
    downvoteText: ensureContrast(p.downvote, textSurfaces),
    redditText: ensureContrast(p.reddit, textSurfaces),
    lemmyText: ensureContrast(p.lemmy, textSurfaces),
    hnText: ensureContrast(p.hn, textSurfaces),
    scrim: p.overlay,
  };
}

/**
 * A server-supplied or arbitrary colour (flair, tags, AI chips) made legible
 * as text on the theme's content surfaces. Use for any colour you don't own.
 */
export function readableText(color: string, p: Palette): string {
  const hex = clampHex(color);
  if (!hex) return p.text;
  return ensureContrast(hex, [p.bg, p.card, p.bgElevated]);
}

const dark = derive(rawDark);
const light = derive(rawLight);

/**
 * Layer the user's custom accent + OLED-black choices onto a base palette, then
 * derive `onAccent` / `accentText` so text on/in the accent always clears WCAG
 * 4.5:1 — a yellow `#f9ca24` accent gets dark ink on its fills and a darkened
 * accent for text in light mode.
 */
export function applyOverrides(
  base: Palette,
  scheme: "light" | "dark",
  accent?: string,
  oledBlack?: boolean,
): Palette {
  let out = base;
  const a = clampHex(accent);
  if (a) {
    out = {
      ...out,
      accent: a,
      accentActive: darken(a, scheme === "dark" ? 0.18 : 0.12),
    };
  }
  if (oledBlack && scheme === "dark") {
    out = {
      ...out,
      bg: "#000000",
      card: "#0a0a0e",
      cardPressed: "#16161e",
      bgElevated: "#101016",
      skeleton: "#15151c",
    };
  }
  return derive(out);
}

function buildTheme(
  scheme: "light" | "dark",
  fontScale: number,
  accent?: string,
  oledBlack?: boolean,
): Theme {
  const base = scheme === "light" ? light : dark;
  return {
    scheme,
    colors: applyOverrides(base, scheme, accent, oledBlack),
    spacing,
    radius,
    type: scaleType(fontScale),
    iconSize,
    hit,
    headerHeight,
    maxFontScale,
  };
}

export type Appearance = "system" | "light" | "dark";

const ThemeContext = createContext<Theme | null>(null);

/**
 * Wraps the app so the user's appearance ("system" follows the OS, else forced)
 * and font scale flow to every {@link useTheme} caller. Components rendered
 * outside a provider (most unit tests) transparently fall back to the OS scheme
 * at scale 1, so existing tests keep working untouched.
 */
export function ThemeProvider({
  appearance,
  fontScale,
  accent,
  oledBlack,
  children,
}: {
  appearance: Appearance;
  fontScale: number;
  /** Custom accent hex ("" / invalid → the default Janus indigo). */
  accent?: string;
  /** True-black backgrounds in dark mode (OLED). */
  oledBlack?: boolean;
  children: React.ReactNode;
}) {
  const system = useColorScheme() === "light" ? "light" : "dark";
  const scheme = appearance === "system" ? system : appearance;
  const theme = useMemo(
    () => buildTheme(scheme, fontScale, accent, oledBlack),
    [scheme, fontScale, accent, oledBlack],
  );
  return (
    <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
  );
}

const fallbackThemes = {
  light: buildTheme("light", 1),
  dark: buildTheme("dark", 1),
};

export function useTheme(): Theme {
  const ctx = useContext(ThemeContext);
  // Hook order must be stable, so always read the system scheme; only use it
  // when no provider is present (tests, isolated component renders).
  const system = useColorScheme() === "light" ? "light" : "dark";
  if (ctx) return ctx;
  return fallbackThemes[system];
}

export const palettes = { dark, light };

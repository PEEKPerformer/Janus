/**
 * Intentionally FIXED colours: values that must not follow the light/dark/OLED
 * palette. This is the only file in janus/ui (besides theme.tsx) that the
 * `no-restricted-syntax` colour guard in eslint.config.js allows to hold
 * literal hex/rgba values — add a named constant here rather than writing a
 * literal in a style.
 *
 * Everything else comes from `useTheme().colors` (see theme.tsx): content over
 * media uses `onMedia` on a `mediaScrim`, modal backdrops use `scrim`.
 */

/** Letterbox / backdrop behind photos and video (lightbox, reel, inline player). */
export const MEDIA_BLACK = "#000000";

/**
 * iOS shadow ink. Shadows are black in every scheme; their strength is set by
 * `shadowOpacity`, not by the colour.
 */
export const SHADOW_COLOR = "#000000";

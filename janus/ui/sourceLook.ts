import type { SourceKind } from "../core/ids";
import type { IoniconName } from "./components/IconButton";
import type { Palette } from "./theme";

/**
 * How each source is marked, in one place: with three of them, a
 * `source === "reddit" ? … : …` quietly takes the third for Lemmy. (What
 * they're called is core/ids' `sourceName` and `originName`.)
 */

export function sourceIcon(source: SourceKind): IoniconName {
  return source === "reddit"
    ? "logo-reddit"
    : source === "lemmy"
      ? "planet"
      : "logo-hackernews";
}

/** The source's own colour, for dots, rails and borders. */
export function sourceTint(c: Palette, source: SourceKind): string {
  return source === "reddit" ? c.reddit : source === "lemmy" ? c.lemmy : c.hn;
}

/** The same, dark enough to carry white text (`readableOn`) as a fill. */
export function sourceFill(c: Palette, source: SourceKind): string {
  return source === "reddit"
    ? c.redditActive
    : source === "lemmy"
      ? c.lemmyActive
      : c.hnActive;
}

/** The same, for text and glyphs on the app's surfaces (4.5:1). */
export function sourceInk(c: Palette, source: SourceKind): string {
  return source === "reddit"
    ? c.redditText
    : source === "lemmy"
      ? c.lemmyText
      : c.hnText;
}

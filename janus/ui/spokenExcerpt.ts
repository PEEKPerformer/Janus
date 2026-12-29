import { flattenForPreview, inlineToPlain } from "./markdownText";
import { sourceName, type SourceKind } from "../core/ids";

/**
 * Plain-text excerpt of user content for VoiceOver labels: read by the same
 * parser that draws it (so "**bold**" isn't "star star bold", and a spoiler
 * is just "spoiler"), whitespace collapsed, truncated on a word boundary.
 *
 *   spokenExcerpt("**Hi** there\n\n> quoted", 40) // "Hi there quoted"
 */
export function spokenExcerpt(
  text: string | null | undefined,
  max = 140,
): string {
  if (!text) return "";
  const plain = inlineToPlain(flattenForPreview(text))
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** "Reddit", "Hacker News", or the Lemmy instance (else "Lemmy"). */
export function spokenSource(source: string, instance?: string): string {
  if (source === "lemmy" && instance) return instance;
  return sourceName(source as SourceKind);
}

/** "r/pics, Reddit"; a Hacker News post's community is already its name. */
export function spokenHome(community: string, source: string): string {
  const from = spokenSource(source);
  return community === from ? from : `${community}, ${from}`;
}

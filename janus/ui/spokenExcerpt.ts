/**
 * Plain-text excerpt of user content for VoiceOver labels: strips the common
 * markdown punctuation (so "**bold**" isn't read as "star star bold"),
 * collapses whitespace and truncates on a word boundary.
 *
 *   spokenExcerpt("**Hi** there\n\n> quoted", 40) // "Hi there quoted"
 */
export function spokenExcerpt(
  text: string | null | undefined,
  max = 140,
): string {
  if (!text) return "";
  const plain = text
    // images/links: keep the visible text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/[*_~`>#|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** "Reddit" or the Lemmy instance (falls back to "Lemmy"). */
export function spokenSource(source: string, instance?: string): string {
  if (source === "reddit") return "Reddit";
  return instance || "Lemmy";
}

/**
 * What the composer writes (markdown) → what Hacker News reads. The site has
 * three rules: blank lines make paragraphs, asterisks make italics, and two
 * spaces make code; addresses link themselves. Everything else shows as it
 * was typed, so markdown's other marks come off here, and lists and quotes
 * get the blank lines that keep them apart. The other way is ./html.ts.
 */
export function toHnText(markdown: string): string {
  const out: string[] = [];
  /** What the last line was, to tell where a new paragraph has to start. */
  let last: "blank" | "text" | "quote" | "item" | "code" = "blank";
  const blank = () => {
    if (last !== "blank") out.push("");
    last = "blank";
  };
  let fence: string | null = null;
  /** Spaces that make a line code, of which the site wants two. */
  let cut = 0;
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) {
        fence = null;
        last = "code";
        blank();
      } else out.push(raw ? `  ${raw}` : "");
      continue;
    }
    if (mark) {
      blank();
      fence = mark;
      continue;
    }
    if (!raw.trim()) {
      blank();
      continue;
    }
    // After a blank line, four spaces are code in markdown and two are on
    // the site, for anyone who types it that way.
    const indent = /^\s*/.exec(raw)![0].replace(/\t/g, "    ").length;
    if (
      indent >= 2 &&
      (last === "blank" || last === "code") &&
      !/^\s*([-*+]|\d+[.)])\s/.test(raw)
    ) {
      cut ||= indent >= 4 ? 4 : 2;
      const deeper = " ".repeat(Math.max(0, indent - cut));
      out.push(`  ${deeper}${raw.trim()}`);
      last = "code";
      continue;
    }
    cut = 0;
    const line = raw.trim();
    const item = /^(?:([-*+])|(\d+[.)]))\s+(.*)$/.exec(line);
    if (item) {
      blank();
      out.push(`${item[2] ?? "-"} ${inline(item[3])}`);
      last = "item";
      continue;
    }
    const quote = /^>(?!!)\s?(.*)$/.exec(line);
    if (quote) {
      if (!quote[1].trim()) {
        blank();
        continue;
      }
      const words = inline(quote[1].replace(/^(>\s?)+/, ""));
      // Lines of one quote run together on the site, mark and all.
      if (last === "quote") out[out.length - 1] += ` ${words}`;
      else {
        blank();
        out.push(`> ${words}`);
      }
      last = "quote";
      continue;
    }
    if (last === "quote" || last === "code") blank();
    out.push(inline(line.replace(/^#{1,6}\s+/, "")));
    last = "text";
  }
  return out.join("\n").replace(/^\n+|\s+$/g, "");
}

/** Links, emphasis and escapes within a line. */
function inline(text: string): string {
  // Kept from the rules after them: code, addresses, escaped characters.
  const kept: string[] = [];
  const keep = (s: string) => `\u0000${kept.push(s) - 1}\u0000`;
  const marks = text
    // The site has no code within a line, and would still see an asterisk.
    .replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (code: string) =>
      keep(code.replace(/(?<!\\)\*/g, "\\*")),
    )
    .replace(
      /!?\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>]*)>|([^\s)]+(?:\([^\s)]*\)[^\s)]*)*))(?:\s+["'(][^)]*)?\s*\)/g,
      (_m, label: string, angled?: string, plain?: string) => {
        const url = angled ?? plain ?? "";
        const words = label.trim();
        // The label is only the address again, maybe cut short.
        return !words || /^(https?:\/\/|www\.)\S*$/i.test(words)
          ? keep(url)
          : `${words} (${keep(url)})`;
      },
    )
    .replace(/<?\bhttps?:\/\/[^\s<>]+>?/gi, keep)
    .replace(/\\([!-/:-@[-`{-~])/g, (_m, c: string) =>
      keep(c === "*" ? "\\*" : c),
    )
    // Underscores are left alone: there, they're only ever part of a name.
    .replace(/(\*{2,3})(?=\S)([\s\S]*?\S)\1/g, "*$2*")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/>!\s*([\s\S]*?)\s*!</g, "$1");
  // One kept piece can hold another (code in a link's words).
  let out = marks;
  while (/\u0000\d+\u0000/.test(out))
    out = out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)]);
  return out;
}

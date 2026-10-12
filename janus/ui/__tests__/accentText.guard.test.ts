/**
 * Guard for the accent contrast rule: accent-coloured TEXT and glyphs use
 * `colors.accentText` (≥4.5:1 on bg/card even for a Gold or white custom
 * accent). Raw `colors.accent` is only for fills, borders and decor. A
 * `color` / `tintColor` prop or style set straight from `colors.accent` is the
 * bug the QA pass found on the Post screen (byline, links, "Read more").
 */
import fs from "fs";
import path from "path";

const UI = path.resolve(__dirname, "..");
const RAW_ACCENT_INK =
  /\b(color|tintColor)\s*[=:]\s*\{?[^,}\n]*colors\.accent\b(?!Text|Active|Soft|Muted)/;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

it("never colours text or glyphs with the raw accent", () => {
  const hits: string[] = [];
  for (const file of sources(UI)) {
    fs.readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (RAW_ACCENT_INK.test(line))
          hits.push(`${path.relative(UI, file)}:${i + 1}: ${line.trim()}`);
      });
  }
  expect(hits).toEqual([]);
});

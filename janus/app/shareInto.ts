import * as Sharing from "expo-sharing";

import { looksLikeBackup } from "./backup";
import { parseShareUrl } from "./deepLinks";

/**
 * Share into Janus. The expo-sharing share extension saves what was shared
 * (into the app group) and opens `janus://expo-sharing`; DeepLinkHandler
 * then reads the payload and acts on {@link planShare}'s decision:
 *
 *  - a Reddit/Lemmy post, community or user link → open it in Janus;
 *  - any other web link → Compose, prefilled as a Link post: the first line
 *    shared with it is the title, and the rest goes under the link;
 *  - plain text → Compose with it as the body. A lone URL in it counts as a
 *    link, and "Look at this https://…" becomes a Link post titled "Look at
 *    this", but a longer text with a link in it stays a text.
 *  - a Janus backup, as text or as a file → the restore sheet
 *    (ui/backupFlow.ts), which also says so when a file isn't one.
 *
 * Images and other files aren't accepted. The extension's activation rule only
 * offers Janus for one web link or text, so iOS decides whether a backup's
 * file counts; Settings can always pick it instead.
 */

/** The fields of expo-sharing's SharePayload this needs. */
export interface SharedItem {
  value: string;
  shareType: string;
}

export type ShareAction =
  | { kind: "open"; url: string }
  | { kind: "compose"; url?: string; title?: string; text?: string }
  | { kind: "backup"; text: string }
  | { kind: "file"; uri: string };

const URL_IN_TEXT = /https?:\/\/[^\s<>"]+/i;
/** The longest title Reddit takes. More than this wasn't meant as one. */
const TITLE_MAX = 300;

/** A link, with what was shared alongside it. */
function linkAction(url: string, said = ""): ShareAction {
  if (parseShareUrl(url)) return { kind: "open", url };
  const [first, ...more] = said.split("\n");
  const title = first.trim();
  const isTitle = title.length > 0 && title.length <= TITLE_MAX;
  const text = (isTitle ? more.join("\n") : said).trim();
  return {
    kind: "compose",
    url,
    ...(isTitle && { title }),
    ...(text && { text }),
  };
}

/**
 * A URL found in prose, without the punctuation that only follows it: "see
 * https://x.com/a." or "(https://x.com/a)". A bracket the address opened
 * itself is part of it, as in Wikipedia's "/wiki/Janus_(god)".
 */
function trimUrl(found: string): string {
  let url = found;
  for (;;) {
    const last = url[url.length - 1];
    const closes =
      last === ")" && url.split(")").length > url.split("(").length;
    if (!closes && !/[.,;:!?'"]/.test(last)) return url;
    url = url.slice(0, -1);
  }
}

/** Pure: what to do with what was shared. Null = nothing usable. */
export function planShare(items: readonly SharedItem[]): ShareAction | null {
  const url = items.find(
    (i) => i.shareType === "url" && /^https?:\/\//i.test(i.value.trim()),
  );
  const text = items
    .filter((i) => i.shareType === "text")
    .map((i) => i.value.trim())
    .filter(Boolean)
    .join("\n\n");

  // Before the links: a backup is full of them.
  if (looksLikeBackup(text)) return { kind: "backup", text };
  if (url) {
    // Safari and most apps share the page title alongside the link, and some
    // repeat the link in it.
    const link = url.value.trim();
    const said = text.replace(link, "").trim();
    return linkAction(link, URL_IN_TEXT.test(said) ? undefined : said);
  }
  if (!text) {
    const file = items.find((i) => i.shareType === "file" && i.value);
    return file ? { kind: "file", uri: file.value } : null;
  }
  const m = URL_IN_TEXT.exec(text);
  if (m) {
    const link = trimUrl(m[0]);
    const rest = text
      .replace(m[0], "")
      .replace(/\s+/g, " ")
      // The bracket the link was in: "Two faces (https://…)".
      .replace(/[([\s]+$/, "")
      .trim();
    // Paragraphs with a link among them are what someone wrote, not a title.
    if (rest.length <= TITLE_MAX || parseShareUrl(link))
      return linkAction(link, rest);
  }
  return { kind: "compose", text };
}

interface SharingModule {
  getSharedPayloads(): SharedItem[];
  clearSharedPayloads(): void;
}

/**
 * Take (read and clear) the pending shared payload. Clearing first means a
 * relaunch or a second `janus://expo-sharing` never replays it.
 */
export function takeSharedItems(
  sharing: SharingModule = Sharing,
): SharedItem[] {
  try {
    const items = sharing.getSharedPayloads() ?? [];
    if (items.length > 0) sharing.clearSharedPayloads();
    return items;
  } catch {
    return [];
  }
}

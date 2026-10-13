import * as Sharing from "expo-sharing";

import { parseShareUrl } from "./deepLinks";

/**
 * Share into Janus. The expo-sharing share extension saves what was shared
 * (into the app group) and opens `janus://expo-sharing`; DeepLinkHandler
 * then reads the payload and acts on {@link planShare}'s decision:
 *
 *  - a Reddit/Lemmy post, community or user link → open it in Janus;
 *  - any other web link → Compose, prefilled as a Link post;
 *  - plain text → Compose with it as the body (a lone URL in the text counts
 *    as a link; "Look at this https://…" becomes a Link post titled
 *    "Look at this").
 *
 * Images and files aren't accepted (the extension's activation rule only
 * offers Janus for one web link or text).
 */

/** The fields of expo-sharing's SharePayload this needs. */
export interface SharedItem {
  value: string;
  shareType: string;
}

export type ShareAction =
  | { kind: "open"; url: string }
  | { kind: "compose"; url?: string; title?: string; text?: string };

const URL_IN_TEXT = /https?:\/\/[^\s<>"]+/i;

function linkAction(url: string, title?: string): ShareAction {
  if (parseShareUrl(url)) return { kind: "open", url };
  return { kind: "compose", url, ...(title ? { title } : null) };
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

  if (url) {
    // Safari and most apps share the page title alongside the link.
    const title = text && !URL_IN_TEXT.test(text) ? text : undefined;
    return linkAction(url.value.trim(), title?.split("\n")[0]);
  }
  if (!text) return null;
  const m = URL_IN_TEXT.exec(text);
  if (m) {
    // Trailing punctuation from prose ("…see https://x.com/a.") isn't the URL.
    const found = m[0].replace(/[).,;:!?'"]+$/, "");
    const rest = text.replace(m[0], "").replace(/\s+/g, " ").trim();
    return linkAction(found, rest || undefined);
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

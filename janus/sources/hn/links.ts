import { HN_INSTANCE, HN_SECTIONS, type HnSectionId } from "./ids";

/** What a news.ycombinator.com address points at. */
export type HnLink =
  /**
   * A post or a comment: both are "item" on the site, and only it knows
   * which. `commentId` is the `#123` of a link into a thread.
   */
  | { kind: "item"; id: number; commentId?: number }
  | { kind: "user"; name: string }
  | { kind: "section"; id: HnSectionId };

const HN_URL = new RegExp(
  `^https?://(?:www\\.)?${HN_INSTANCE.replace(/\./g, "\\.")}(?=[/?#]|$)(?:/([^?#]*))?(?:\\?([^#]*))?(?:#(\\d+))?`,
  "i",
);

/**
 * Read an address on the site. Null for one that isn't, and for its pages
 * Janus has nothing for (a day's archive, the login), which belong in the
 * browser.
 */
export function parseHnUrl(url: string): HnLink | null {
  const m = HN_URL.exec(url.trim());
  if (!m) return null;
  const path = (m[1] ?? "").replace(/\/+$/, "").toLowerCase();
  const id = /(?:^|&)id=([^&]+)/.exec(m[2] ?? "")?.[1];
  switch (path) {
    case "item": {
      if (!id || !/^\d+$/.test(id)) return null;
      const commentId = m[3] && m[3] !== id ? Number(m[3]) : undefined;
      return {
        kind: "item",
        id: Number(id),
        ...(commentId ? { commentId } : null),
      };
    }
    case "user":
    case "threads":
    case "submitted":
      return id && /^[\w-]+$/.test(id) ? { kind: "user", name: id } : null;
    case "":
      return { kind: "section", id: "top" };
    default: {
      const section = HN_SECTIONS.find((s) => s.path === path);
      return section ? { kind: "section", id: section.id } : null;
    }
  }
}

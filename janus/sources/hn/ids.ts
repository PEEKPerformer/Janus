import {
  buildId,
  parseId,
  type EntityKind,
  type JanusId,
} from "../../core/ids";
import type { HnExt } from "../../core/model";

/** Hacker News has one host, so its ids all carry this one. */
export const HN_INSTANCE = "news.ycombinator.com";
export const HN_ORIGIN = `https://${HN_INSTANCE}`;
/** Where you sign in, and create an account. */
export const HN_LOGIN_URL = `${HN_ORIGIN}/login?goto=news`;
/** The site's name, as cards and headers say it. */
export const HN_NAME = "Hacker News";

export function hnId(kind: EntityKind, nativeId: string | number): JanusId {
  return buildId({
    source: "hn",
    instance: HN_INSTANCE,
    kind,
    nativeId: String(nativeId),
  });
}

/** The site's number for a post or a comment, or 0 when the id has none. */
export function hnNumber(id: JanusId): number {
  const n = Number(parseId(id).nativeId);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** A post's or a comment's page; the site calls both an item. */
export const hnItemUrl = (nativeId: string | number): string =>
  `${HN_ORIGIN}/item?id=${nativeId}`;
export const hnUserUrl = (name: string): string =>
  `${HN_ORIGIN}/user?id=${name}`;

export type HnSectionId = "top" | "new" | "best" | "ask" | "show" | "jobs";

export interface HnSection {
  id: HnSectionId;
  /** For a list of the site's own sections, under its name: "Top", "Ask". */
  label: string;
  /** On its own (a header, a pin): "Hacker News", "Ask HN". */
  handle: string;
  about: string;
  /** Its path on the site. */
  path: string;
}

/**
 * The site's lists stand in for communities: each is a feed you can open,
 * pin and pack. The front page goes by the site's name, and is where every
 * post says it lives, since one is on several lists at once.
 */
export const HN_SECTIONS: readonly HnSection[] = [
  {
    id: "top",
    label: "Top",
    handle: HN_NAME,
    about: "The front page.",
    path: "news",
  },
  {
    id: "new",
    label: "New",
    handle: "HN New",
    about: "Every submission, newest first.",
    path: "newest",
  },
  {
    id: "best",
    label: "Best",
    handle: "HN Best",
    about: "The highest-voted stories of the last few days.",
    path: "best",
  },
  {
    id: "ask",
    label: "Ask",
    handle: "Ask HN",
    about: "Questions and text posts for the community.",
    path: "ask",
  },
  {
    id: "show",
    label: "Show",
    handle: "Show HN",
    about: "Things people made and want you to try.",
    path: "show",
  },
  {
    id: "jobs",
    label: "Jobs",
    handle: "HN Jobs",
    about: "Openings at Y Combinator startups.",
    path: "jobs",
  },
];

/**
 * Where every post says it lives: the front page, by the site's name. `name`
 * is the section's own, as the full community has it, since a custom feed
 * finds its list by that.
 */
export const HN_HOME = {
  id: hnId("community", "top"),
  name: "top",
  handle: HN_NAME,
};

export function hnSection(id: string): HnSection | undefined {
  return HN_SECTIONS.find((s) => s.id === id);
}

/**
 * Whether a post belongs in a section, for a feed made of stored posts (a
 * pack read offline). They all name the front page as their community, so
 * the rest is told by what kind of post it is; New and Best take anything.
 */
export function inHnSection(
  communityId: string,
  story: HnExt["story"],
): boolean {
  const section = communityId.startsWith("hn:")
    ? hnSection(parseId(communityId as JanusId).nativeId)
    : undefined;
  if (!section) return false;
  if (section.id === "jobs") return story === "job";
  if (section.id === "ask" || section.id === "show")
    return story === section.id;
  return true;
}

/** A job ad: the site takes no votes on it, and no comments. */
export const isJobAd = (post: {
  ext?: { source: string; story?: HnExt["story"] };
}): boolean => post.ext?.source === "hn" && post.ext.story === "job";

export const hnSectionUrl = (id: string): string =>
  `${HN_ORIGIN}/${hnSection(id)?.path ?? ""}`;

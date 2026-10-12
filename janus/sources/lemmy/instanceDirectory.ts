/**
 * Curated Lemmy instance directory: what onboarding's "Pick a home" step and
 * the instance picker offer. Each entry carries a bundled stats snapshot so
 * rows render offline; live numbers come from `/api/v3/site` (see
 * `validateLemmyInstance`'s `stats` and the onboarding `useInstanceStats`).
 *
 * Snapshot: `/api/v3/site` with LEMMY_USER_AGENT on {@link DIRECTORY_AS_OF};
 * every host answered 200 on Lemmy 0.19. Left out on purpose: lemm.ee (shut
 * down, 301s to join-lemmy.org), aussie.zone (bot challenge for non-browser
 * UAs), piefed.social (PieFed, Lemmy-API compatibility unverified).
 *
 * Pure data + helpers, no I/O, so it unit-tests in node.
 */

export type InstanceCategory =
  | "recommended"
  | "general"
  | "regional"
  | "topics";

export interface InstanceSnapshot {
  /** Monthly active users (`counts.users_active_month`). */
  mau: number;
  /** Local communities (`counts.communities`). */
  communities: number;
  /** ISO date the numbers were taken. */
  asOf: string;
}

export interface DirectoryEntry {
  host: string;
  /** The instance's own site name. */
  name: string;
  /** One line on who it's for. */
  blurb: string;
  category: InstanceCategory;
  /** False where the instance disables downvotes. */
  downvotes: boolean;
  snapshot: InstanceSnapshot;
}

/** Date of the bundled snapshot ("as of Oct 2026"). */
export const DIRECTORY_AS_OF = "2026-10-12";

/**
 * The preselected home for fresh installs (user decision, 2026-10-12).
 * Existing installs keep whatever home they had — see AccountManager.init.
 */
export const RECOMMENDED_LEMMY_INSTANCE = "hexbear.net";

/**
 * The compile-time default every pre-directory build used. Installs that
 * existed before the home became persisted migrate to it, so their All feed
 * fans out over exactly the instances it did before.
 */
export const LEGACY_DEFAULT_LEMMY_INSTANCE = "lemmy.ml";

const snap = (mau: number, communities: number): InstanceSnapshot => ({
  mau,
  communities,
  asOf: DIRECTORY_AS_OF,
});

export const LEMMY_DIRECTORY: readonly DirectoryEntry[] = [
  {
    host: "hexbear.net",
    name: "Hexbear",
    blurb:
      "Leftist community hub with busy news, memes and chat. Downvotes off.",
    category: "recommended",
    downvotes: false,
    snapshot: snap(1305, 141),
  },
  {
    host: "lemmy.world",
    name: "Lemmy.World",
    blurb:
      "The largest general instance, with the widest choice of communities.",
    category: "general",
    downvotes: true,
    snapshot: snap(12628, 13643),
  },
  {
    host: "lemmy.zip",
    name: "Lemmy.zip",
    blurb: "General-purpose and openly federated, leaning tech and gaming.",
    category: "general",
    downvotes: true,
    snapshot: snap(2196, 328),
  },
  {
    host: "sh.itjust.works",
    name: "sh.itjust.works",
    blurb: "Bilingual (English/French) general instance, and a fast one.",
    category: "general",
    downvotes: true,
    snapshot: snap(2186, 1096),
  },
  {
    host: "lemmy.ml",
    name: "Lemmy",
    blurb: "Run by Lemmy's developers; privacy and open-source focused.",
    category: "general",
    downvotes: true,
    snapshot: snap(1783, 4783),
  },
  {
    host: "discuss.tchncs.de",
    name: "tchncs",
    blurb: "General instance run by a long-standing German host.",
    category: "general",
    downvotes: true,
    snapshot: snap(656, 329),
  },
  {
    host: "sopuli.xyz",
    name: "Sopuli",
    blurb: "General-purpose instance run from Finland; everyone welcome.",
    category: "general",
    downvotes: true,
    snapshot: snap(552, 498),
  },
  {
    host: "lemmy.today",
    name: "Lemmy Today",
    blurb: "Fast general-purpose instance in Oregon, USA.",
    category: "general",
    downvotes: true,
    snapshot: snap(426, 71),
  },
  {
    host: "reddthat.com",
    name: "Reddthat",
    blurb:
      "General instance that prioritises thoughtful discussion. Downvotes off.",
    category: "general",
    downvotes: false,
    snapshot: snap(267, 278),
  },
  {
    host: "feddit.org",
    name: "feddit.org",
    blurb: "German- and English-speaking, grown out of the German Fediverse.",
    category: "regional",
    downvotes: true,
    snapshot: snap(1445, 457),
  },
  {
    host: "lemmy.ca",
    name: "Lemmy.ca",
    blurb: "Canadian-run and geared to Canadians; all are welcome.",
    category: "regional",
    downvotes: true,
    snapshot: snap(1239, 1019),
  },
  {
    host: "feddit.uk",
    name: "Feddit UK",
    blurb: "A UK-centric gateway into the Fediverse.",
    category: "regional",
    downvotes: true,
    snapshot: snap(344, 359),
  },
  {
    host: "programming.dev",
    name: "programming.dev",
    blurb: "Programming languages, tools and careers.",
    category: "topics",
    downvotes: true,
    snapshot: snap(780, 455),
  },
  {
    host: "lemmy.dbzer0.com",
    name: "Divisions by zero",
    blurb: "Piracy, open culture and generative art.",
    category: "topics",
    downvotes: true,
    snapshot: snap(1220, 355),
  },
  {
    host: "lemmy.blahaj.zone",
    name: "Blåhaj Lemmy",
    blurb:
      "General instance for gender-diverse folk and allies. Downvotes off.",
    category: "topics",
    downvotes: false,
    snapshot: snap(913, 390),
  },
  {
    host: "lemmygrad.ml",
    name: "Lemmygrad",
    blurb: "Marxist communities for news, memes and theory.",
    category: "topics",
    downvotes: true,
    snapshot: snap(591, 715),
  },
  {
    host: "infosec.pub",
    name: "Infosec.Pub",
    blurb: "Information security and privacy.",
    category: "topics",
    downvotes: true,
    snapshot: snap(282, 161),
  },
  {
    host: "slrpnk.net",
    name: "SLRPNK",
    blurb: "Solarpunk: climate, sustainability and hopeful futures.",
    category: "topics",
    downvotes: true,
    snapshot: snap(365, 152),
  },
  {
    host: "beehaw.org",
    name: "Beehaw",
    blurb: "Small, safe and friendly, with limited federation. Downvotes off.",
    category: "topics",
    downvotes: false,
    snapshot: snap(236, 39),
  },
];

export const CATEGORY_ORDER: readonly InstanceCategory[] = [
  "recommended",
  "general",
  "regional",
  "topics",
];

export const CATEGORY_TITLES: Record<InstanceCategory, string> = {
  recommended: "Recommended",
  general: "General",
  regional: "Regional",
  topics: "Topics",
};

/** The directory entry for `host` (case-insensitive), if curated. */
export function directoryEntry(host: string): DirectoryEntry | undefined {
  const h = host.trim().toLowerCase();
  return LEMMY_DIRECTORY.find((e) => e.host === h);
}

/** Entries grouped by category, in display order, empty groups dropped. */
export function directorySections(
  entries: readonly DirectoryEntry[] = LEMMY_DIRECTORY,
): { category: InstanceCategory; title: string; entries: DirectoryEntry[] }[] {
  return CATEGORY_ORDER.map((category) => ({
    category,
    title: CATEGORY_TITLES[category],
    entries: entries.filter((e) => e.category === category),
  })).filter((s) => s.entries.length > 0);
}

/** Filter the directory by host or site name (case-insensitive substring). */
export function searchDirectory(query: string): DirectoryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...LEMMY_DIRECTORY];
  return LEMMY_DIRECTORY.filter(
    (e) => e.host.includes(q) || e.name.toLowerCase().includes(q),
  );
}

/** "12.6k", "2.2k", "913": compact count for rows. */
export function compactCount(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

/** "12.6 thousand": the spoken form of {@link compactCount} for VoiceOver. */
export function spokenCount(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")} million`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")} thousand`;
  return String(n);
}

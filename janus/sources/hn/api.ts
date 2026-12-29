/**
 * The two public Hacker News APIs, and what each is asked for.
 *
 *  - Firebase, the official one, has the rankings: a list's ids (up to 500)
 *    in one request, and a post's comments in the site's order. But it hands
 *    out everything else one item at a time.
 *  - Algolia's, which runs the site's search, has the contents in bulk: 30
 *    stories, or a whole thread, in one request. It hears of new items a
 *    little later, and doesn't know the rankings.
 *
 * So a feed page is two requests (one, after the first page) and a thread is
 * two. Firebase item by item is the fallback for whatever Algolia hasn't got.
 */
import type { RequestPriority } from "../../core/requestBudget";
import type { HnSectionId } from "./ids";

const FIREBASE = "https://hacker-news.firebaseio.com/v0";
const ALGOLIA = "https://hn.algolia.com/api/v1";

/** What Algolia calls a post; without it `story_1` matches 1's comments too. */
const POST_TAGS = "(story,poll)";

export interface FetchJsonInit {
  signal?: AbortSignal;
  /** Request-budget tier (default: ambient, else interactive). */
  priority?: RequestPriority;
}
export type FetchJson = (url: string, init?: FetchJsonInit) => Promise<unknown>;

/** A story, job, poll or comment, one at a time. */
export interface FirebaseItem {
  id: number;
  type?: string;
  by?: string;
  time?: number;
  title?: string;
  url?: string;
  text?: string;
  score?: number;
  descendants?: number;
  parent?: number;
  /** Its comments (or replies), in the order the site ranks them. */
  kids?: number[];
  deleted?: boolean;
  dead?: boolean;
}

/** A search result: a story, or a comment with the story it's on. */
export interface AlgoliaHit {
  objectID: string;
  author?: string | null;
  created_at_i?: number;
  title?: string | null;
  url?: string | null;
  story_text?: string | null;
  points?: number | null;
  num_comments?: number | null;
  _tags?: string[];
  comment_text?: string | null;
  parent_id?: number | null;
  story_id?: number | null;
  story_title?: string | null;
}

export interface AlgoliaPage {
  hits: AlgoliaHit[];
  page: number;
  nbPages: number;
}

/** A post or a comment with everything under it. */
export interface AlgoliaItem {
  id: number;
  type?: string;
  author?: string | null;
  created_at_i?: number;
  title?: string | null;
  url?: string | null;
  text?: string | null;
  points?: number | null;
  parent_id?: number | null;
  story_id?: number | null;
  children?: AlgoliaItem[];
}

export interface FirebaseUser {
  id: string;
  /** Seconds. */
  created?: number;
  karma?: number;
  about?: string;
}

const LISTS: Record<HnSectionId, string> = {
  top: "topstories",
  new: "newstories",
  best: "beststories",
  ask: "askstories",
  show: "showstories",
  jobs: "jobstories",
};

const obj = (x: unknown): Record<string, unknown> | null =>
  x && typeof x === "object" && !Array.isArray(x)
    ? (x as Record<string, unknown>)
    : null;

function hitsOf(raw: unknown): AlgoliaPage {
  const page = obj(raw);
  return {
    hits: Array.isArray(page?.hits) ? (page.hits as AlgoliaHit[]) : [],
    page: Number(page?.page) || 0,
    nbPages: Number(page?.nbPages) || 0,
  };
}

export interface HnSearch {
  query?: string;
  /** Algolia tags: a comma is "and", parentheses make it "or". */
  tags: string;
  by: "relevance" | "date";
  page?: number;
  limit?: number;
  /** Only what was posted after this (seconds). */
  since?: number;
  /** Match the link alone, letter for letter. */
  urlOnly?: boolean;
  /** Only what has comments. */
  discussed?: boolean;
}

export class HnApi {
  constructor(private readonly fetchJson: FetchJson) {}

  /** A list's ids in rank order. */
  async list(section: HnSectionId, init?: FetchJsonInit): Promise<number[]> {
    const raw = await this.fetchJson(
      `${FIREBASE}/${LISTS[section]}.json`,
      init,
    );
    return Array.isArray(raw)
      ? raw.filter((id): id is number => typeof id === "number")
      : [];
  }

  /** One item, or null when there is no such thing. */
  async item(id: number, init?: FetchJsonInit): Promise<FirebaseItem | null> {
    const raw = await this.fetchJson(`${FIREBASE}/item/${id}.json`, init);
    return obj(raw) ? (raw as FirebaseItem) : null;
  }

  /** Names are case-sensitive on the site, and here. */
  async user(name: string, init?: FetchJsonInit): Promise<FirebaseUser | null> {
    const raw = await this.fetchJson(
      `${FIREBASE}/user/${encodeURIComponent(name)}.json`,
      init,
    );
    return obj(raw) ? (raw as unknown as FirebaseUser) : null;
  }

  /** An item with its whole tree. Throws NotFoundError while it's too new. */
  async tree(id: number, init?: FetchJsonInit): Promise<AlgoliaItem> {
    return (await this.fetchJson(
      `${ALGOLIA}/items/${id}`,
      init,
    )) as AlgoliaItem;
  }

  async search(q: HnSearch, init?: FetchJsonInit): Promise<AlgoliaPage> {
    const params: [string, string][] = [["tags", q.tags]];
    if (q.query) params.push(["query", q.query]);
    const over = [
      ...(q.since ? [`created_at_i>${q.since}`] : []),
      ...(q.discussed ? ["num_comments>0"] : []),
    ];
    if (over.length) params.push(["numericFilters", over.join(",")]);
    if (q.urlOnly)
      params.push(
        ["restrictSearchableAttributes", "url"],
        ["typoTolerance", "false"],
      );
    if (q.page) params.push(["page", String(q.page)]);
    params.push(["hitsPerPage", String(q.limit ?? 30)]);
    const qs = params
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("&");
    const path = q.by === "date" ? "search_by_date" : "search";
    return hitsOf(await this.fetchJson(`${ALGOLIA}/${path}?${qs}`, init));
  }

  /** The posts with these ids, in no order; some may be missing. */
  async posts(ids: number[], init?: FetchJsonInit): Promise<AlgoliaHit[]> {
    if (!ids.length) return [];
    const { hits } = await this.search(
      {
        tags: `${POST_TAGS},(${ids.map((id) => `story_${id}`).join(",")})`,
        by: "relevance",
        limit: ids.length,
      },
      init,
    );
    return hits;
  }

  /**
   * The newest job ads. They can't be asked for by id (Algolia doesn't tag
   * them with one), but the site lists them newest first too.
   */
  async jobs(limit: number, init?: FetchJsonInit): Promise<AlgoliaHit[]> {
    const { hits } = await this.search(
      { tags: "job", by: "date", limit },
      init,
    );
    return hits;
  }
}

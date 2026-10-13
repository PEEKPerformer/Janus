/**
 * Aggregate feed — merges N source listings into one stream behind the same
 * useFeed() contract the single-source screens use. Each source keeps its OWN
 * ranking (globally re-sorting "hot" across federated sites is meaningless);
 * instead we round-robin interleave so every source is fairly represented, and
 * each card already carries its origin (post.source/post.instance) for display.
 *
 * Pagination threads EVERY source's cursor through one composite cursor object,
 * keyed by a caller-chosen string. A source with no further pages is marked
 * exhausted (null) and skipped on subsequent loads, so it never restarts from
 * the top and duplicates posts. Sources failing individually don't sink the
 * feed — we show whatever succeeded and report each failure on the page
 * (`partialFailures`); only when EVERY attempted source fails on the same page
 * do we throw — an {@link AggregateFeedError} naming each source and reason.
 *
 * `createUnifiedFeed` is the original two-source (Reddit + one Lemmy) wrapper,
 * kept for its exact `{r, l}` cursor contract; new callers use
 * `createAggregateFeed` with as many sources as they like.
 */
import type { AdapterMap } from "./AdapterContext";
import type { SourceAdapter, FeedQuery } from "../core/adapter";
import type { Post } from "../core/model";
import type { Page, PageRequest, PageCursor } from "../core/pagination";
import type { TimeWindow } from "../core/capabilities";
import { AggregateFeedError, type SourceFailure } from "./feedFailures";

/**
 * An aggregate page: the merged items, any sources that failed on it, and the
 * keys of the sources fetched successfully on it (`okKeys`) — so a source that
 * failed on an earlier page and recovered here can be cleared from the
 * partial-failure banner.
 */
export type AggregatePage = Page<Post> & {
  partialFailures?: SourceFailure[];
  okKeys?: string[];
  /**
   * The cursor to PERSIST with this page when it differs from `nextCursor`:
   * a page 1 on which a source failed marks that source exhausted for this
   * session (no re-hitting a 403 every page), but a cached copy painted on a
   * later launch must not silently leave the source out — and the failure
   * banner isn't cached — so the persisted cursor marks it "retry" (absent →
   * fetched from its start by the next load-more).
   */
  cacheCursor?: PageCursor;
};

/** Sorts common to both Reddit and Lemmy, used when the feed scope is merged. */
export const UNIFIED_FEED_SORTS = [
  { id: "hot", label: "Hot" },
  { id: "new", label: "New" },
  { id: "top", label: "Top", needsTimeWindow: true },
  { id: "controversial", label: "Controversial", needsTimeWindow: true },
] as const;

/** Round-robin merge of two lists: a[0], b[0], a[1], b[1], … keeping order. */
export function interleave<T>(a: T[], b: T[]): T[] {
  return interleaveN([a, b]);
}

/** Round-robin merge of N lists, preserving each input's internal order. */
export function interleaveN<T>(lists: T[][]): T[] {
  const out: T[] = [];
  const max = lists.reduce((m, l) => Math.max(m, l.length), 0);
  for (let i = 0; i < max; i++) {
    for (const list of lists) {
      if (i < list.length) out.push(list[i]);
    }
  }
  return out;
}

/**
 * Weighted round-robin: each cycle takes `weights[i]` items from list i (in
 * order) before moving on, so a 3:1 weight surfaces ~3 of the first source per
 * 1 of the second. Falls back to 1 for any missing/non-positive weight; when all
 * weights are 1 this is identical to {@link interleaveN}. Leftovers from longer
 * lists are appended once the others run dry.
 */
export function weightedInterleaveN<T>(lists: T[][], weights: number[]): T[] {
  const idx = lists.map(() => 0);
  const out: T[] = [];
  let remaining = lists.reduce((s, l) => s + l.length, 0);
  while (remaining > 0) {
    let progressed = false;
    for (let i = 0; i < lists.length; i++) {
      const w = Math.max(1, Math.floor(weights[i] ?? 1));
      for (let k = 0; k < w && idx[i] < lists[i].length; k++) {
        out.push(lists[i][idx[i]++]);
        remaining--;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return out;
}

/** One source in an aggregate feed: an adapter, its query, and a cursor key. */
export interface FeedSourceSpec {
  /** Stable key for this source's slot in the composite cursor. */
  key: string;
  adapter: SourceAdapter;
  query: FeedQuery;
}

type CompositeCursor = Record<string, PageCursor | null>;

function parseComposite(cursor: PageCursor | undefined): CompositeCursor {
  if (typeof cursor !== "string") return {};
  try {
    const parsed = JSON.parse(cursor);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Merge N source listings into one paginated stream. The composite cursor is a
 * JSON object keyed by each spec's `key`; `null` marks an exhausted source.
 */
export function createAggregateFeed(
  specs: FeedSourceSpec[],
  /** Per-spec interleave weight (aligned to `specs`). Omit for an even 1:1. */
  weights?: number[],
): (page: PageRequest) => Promise<AggregatePage> {
  return async function fetchPage(page: PageRequest): Promise<AggregatePage> {
    const first = page.cursor === undefined;
    const cc = parseComposite(page.cursor);
    const limit = page.limit ?? 25;

    // A source is fetched on the first page, or while its cursor isn't null.
    const active = specs.map((s) => first || cc[s.key] !== null);

    const settled = await Promise.allSettled(
      specs.map((s, i) =>
        active[i]
          ? s.adapter.getFeed(s.query, {
              cursor: first ? undefined : (cc[s.key] ?? undefined),
              limit,
              signal: page.signal,
            })
          : Promise.resolve(null),
      ),
    );

    const pages = settled.map((r) =>
      r.status === "fulfilled" ? r.value : null,
    );

    // Every failing source, each with its own reason — never just the first.
    const failures: SourceFailure[] = [];
    settled.forEach((r, i) => {
      if (!active[i] || r.status !== "rejected") return;
      const s = specs[i];
      failures.push({
        key: s.key,
        source: s.adapter.source,
        instance: s.adapter.instance,
        guest: !!s.adapter.account?.isGuest,
        error:
          r.reason instanceof Error
            ? r.reason
            : new Error(String(r.reason ?? "Feed failed to load.")),
      });
    });

    // If every source we attempted failed, propagate so useFeed shows an error
    // (first page) or a retry footer (load-more) instead of a silent blank. A
    // lone source throws its own error (keeps its per-code copy); several
    // throw an aggregate that names each one.
    const attempted = active.filter(Boolean).length;
    if (attempted > 0 && failures.length === attempted) {
      if (failures.length === 1) throw failures[0].error;
      throw new AggregateFeedError(failures);
    }

    const lists = pages.map((p) => p?.items ?? []);
    const items = weights
      ? weightedInterleaveN(lists, weights)
      : interleaveN(lists);

    // A source is exhausted (null) when skipped, out of pages, or when it
    // failed on the FIRST page (a guest's Reddit 403 shouldn't be re-hit every
    // page; pull-to-refresh retries). A load-more failure keeps the source's
    // previous cursor so the next page retries it.
    const next: CompositeCursor = {};
    let anyOpen = false;
    specs.forEach((s, i) => {
      const failedHere = active[i] && settled[i].status === "rejected";
      const c = failedHere
        ? first
          ? null
          : (cc[s.key] ?? null)
        : (pages[i]?.nextCursor ?? null);
      next[s.key] = c;
      if (c !== null) anyOpen = true;
    });

    const out: AggregatePage = {
      items,
      nextCursor: anyOpen ? JSON.stringify(next) : undefined,
      okKeys: specs
        .filter((_, i) => active[i] && settled[i].status === "fulfilled")
        .map((s) => s.key),
    };
    if (failures.length) {
      out.partialFailures = failures;
      if (first) {
        const retry: CompositeCursor = { ...next };
        for (const f of failures) delete retry[f.key];
        out.cacheCursor = JSON.stringify(retry);
      }
    }
    return out;
  };
}

/**
 * Two-source (Reddit + one focused Lemmy) merge with the legacy `{r, l}` cursor
 * shape. Subscribed home = Reddit frontpage + Lemmy "Subscribed"; otherwise the
 * broad public listings.
 */
export function createUnifiedFeed(
  adapters: AdapterMap,
  opts: { sort?: string; timeWindow?: TimeWindow; subscribed?: boolean },
): (page: PageRequest) => Promise<AggregatePage> {
  return createAggregateFeed([
    {
      key: "r",
      adapter: adapters.reddit,
      query: {
        listingType: opts.subscribed ? "home" : "popular",
        sort: opts.sort,
        timeWindow: opts.timeWindow,
      },
    },
    {
      key: "l",
      adapter: adapters.lemmy,
      query: {
        listingType: opts.subscribed ? "Subscribed" : "All",
        sort: opts.sort,
        timeWindow: opts.timeWindow,
      },
    },
  ]);
}

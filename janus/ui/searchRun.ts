import { NetworkError } from "../core/errors";
import type { SourceAdapter } from "../core/adapter";
import type { Page, PageCursor, PageRequest } from "../core/pagination";
import {
  AggregateFeedError,
  sourceFailure,
  type SourceFailure,
} from "./feedFailures";
import { AUTO_CHAIN_GAP_MS, MAX_AUTO_CHAIN } from "./hooks";
import { interleaveN } from "./unifiedFeed";

/**
 * One search across several sources, as it unfolds. Nobody waits for the
 * slowest: once a source has found something the others get a moment to join
 * it, then what's in is shown and the rest is added as it lands. Each source
 * pages on its own cursor.
 *
 * The networks alternate, however many Lemmy instances were asked, and a
 * post several instances federate shows once (from the first asked, so put
 * signed-in ones first).
 */

/** How long the first answer waits for the others before it's shown. */
export const SEARCH_GRACE_MS = 1200;
/**
 * A source among several is given up on after this. Generous, because nothing
 * waits for it: Reddit can be trying its second or third way in.
 */
export const SEARCH_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 25;

export interface SearchView<T> {
  items: T[];
  /** Sources still being asked, by adapter. */
  waiting: SourceAdapter[];
  /** Sources that failed while another answered. */
  failures: SourceFailure[];
  /** Every source failed. */
  error?: Error;
  loadingMore: boolean;
  loadMoreError?: Error;
  atEnd: boolean;
}

interface Slot<T> {
  adapter: SourceAdapter;
  status: "waiting" | "ok" | "failed";
  first: T[];
  next?: PageCursor;
  failure?: SourceFailure;
}

type Row = { id: string; dedupKey?: string };

function unique<T extends Row>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = r.dedupKey || r.id;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export class SearchRun<T extends Row> {
  private slots: Slot<T>[];
  private items: T[] = [];
  private shown = false;
  private settled = false;
  private held = false;
  private loadingMore = false;
  private loadMoreError?: Error;
  private lastPageAt = -Infinity;
  private chain = 0;
  private stopped = false;
  private grace?: ReturnType<typeof setTimeout>;
  private aborts = new Set<AbortController>();

  constructor(
    sources: SourceAdapter[],
    private ask: (a: SourceAdapter, page: PageRequest) => Promise<Page<T>>,
    private on: {
      change: (view: SearchView<T>) => void;
      /** Every source has answered or failed (once per run). */
      settled?: (view: SearchView<T>) => void;
    },
  ) {
    this.slots = sources.map((adapter) => ({
      adapter,
      status: "waiting",
      first: [],
    }));
  }

  start(): void {
    this.slots.forEach((s) => void this.askFirst(s));
  }

  /** Finished, with something to show for it: worth coming back to. */
  get done(): boolean {
    const { error, waiting } = this.view();
    return !error && waiting.length === 0 && !this.loadingMore;
  }

  /** Ask the sources that failed again; what's shown stays. */
  retryFailed(): void {
    for (const s of this.slots) {
      if (s.status !== "failed") continue;
      s.status = "waiting";
      s.failure = undefined;
      void this.askFirst(s);
    }
    this.emit();
  }

  /**
   * The reader is into the list: from here on, only add to its end. (Before
   * there is one, it's the previous search's they're scrolling.)
   */
  hold(): void {
    if (this.shown) this.held = true;
  }

  /**
   * The next page from each source that has one. The list asks for it by
   * itself near its end; when pages keep adding little (your filters hide most
   * of them) it would ask again at once, forever, so after a few in a row it
   * waits for a scroll, or for `byHand`. After a page nobody answered it waits
   * for `byHand` alone (the footer has a Retry): asking a server in trouble
   * again at once only adds to it.
   */
  async loadMore(byHand = false): Promise<void> {
    const open = this.slots.filter(
      (s) => s.status === "ok" && s.next !== undefined,
    );
    if (!this.shown || this.loadingMore || open.length === 0) return;
    if (this.loadMoreError && !byHand) return;
    this.chain =
      !byHand && Date.now() - this.lastPageAt < AUTO_CHAIN_GAP_MS
        ? this.chain + 1
        : 0;
    if (this.chain >= MAX_AUTO_CHAIN) return;
    this.held = true;
    this.loadingMore = true;
    this.loadMoreError = undefined;
    this.emit();
    const settled = await Promise.allSettled(
      open.map((s) => this.request(s, s.next)),
    );
    if (this.stopped) return;
    const failures: SourceFailure[] = [];
    const rows = open.map((s, i) => {
      const r = settled[i];
      if (r.status === "rejected") {
        // Its cursor stays: the next page asks it again.
        failures.push(sourceFailure(s.adapter, r.reason));
        return { adapter: s.adapter, items: [] as T[] };
      }
      s.next = r.value.nextCursor;
      return { adapter: s.adapter, items: r.value.items };
    });
    this.loadingMore = false;
    this.lastPageAt = Date.now();
    if (failures.length < open.length)
      this.items = unique([...this.items, ...this.merge(rows)]);
    else
      this.loadMoreError =
        failures.length === 1
          ? failures[0].error
          : new AggregateFeedError(failures);
    this.emit();
  }

  stop(): void {
    this.stopped = true;
    if (this.grace) clearTimeout(this.grace);
    for (const c of this.aborts) c.abort();
  }

  private async askFirst(s: Slot<T>): Promise<void> {
    try {
      const page = await this.request(s, undefined);
      if (this.stopped) return;
      s.status = "ok";
      s.first = page.items;
      s.next = page.nextCursor;
    } catch (e) {
      if (this.stopped) return;
      s.status = "failed";
      s.failure = sourceFailure(s.adapter, e);
    }
    const waiting = this.slots.some((x) => x.status === "waiting");
    if (this.shown || !waiting) this.show(s);
    else if (s.first.length > 0 && !this.grace)
      this.grace = setTimeout(() => this.show(), SEARCH_GRACE_MS);
    if (!waiting && !this.settled) {
      this.settled = true;
      this.on.settled?.(this.view());
    }
  }

  /** Put what's in on screen; `late` is the answer that just came. */
  private show(late?: Slot<T>): void {
    if (this.grace) clearTimeout(this.grace);
    const rows = (slots: Slot<T>[]) =>
      this.merge(slots.map((s) => ({ adapter: s.adapter, items: s.first })));
    this.items =
      this.shown && this.held && late
        ? unique([...this.items, ...rows([late])])
        : rows(this.slots);
    this.shown = true;
    this.emit();
  }

  private merge(lists: { adapter: SourceAdapter; items: T[] }[]): T[] {
    const of = (source: SourceAdapter["source"]) =>
      unique(
        interleaveN(
          lists.filter((l) => l.adapter.source === source).map((l) => l.items),
        ),
      );
    return unique(interleaveN([of("reddit"), of("lemmy"), of("hn")]));
  }

  private request(s: Slot<T>, cursor?: PageCursor): Promise<Page<T>> {
    const ctl = new AbortController();
    this.aborts.add(ctl);
    const asked = Promise.resolve().then(() =>
      this.ask(s.adapter, { cursor, limit: PAGE_SIZE, signal: ctl.signal }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A lone source keeps its own patience: there's nothing else to show.
    const race =
      this.slots.length === 1
        ? asked
        : Promise.race([
            asked,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                reject(new NetworkError("Took too long to answer"));
                ctl.abort();
              }, SEARCH_TIMEOUT_MS);
            }),
          ]);
    return race.finally(() => {
      if (timer) clearTimeout(timer);
      this.aborts.delete(ctl);
    });
  }

  view(): SearchView<T> {
    const failures = this.slots.flatMap((s) => (s.failure ? [s.failure] : []));
    const all = failures.length === this.slots.length && failures.length > 0;
    return {
      items: this.items,
      waiting: this.slots
        .filter((s) => s.status === "waiting")
        .map((s) => s.adapter),
      failures: all ? [] : failures,
      error: !all
        ? undefined
        : failures.length === 1
          ? failures[0].error
          : new AggregateFeedError(failures),
      loadingMore: this.loadingMore,
      loadMoreError: this.loadMoreError,
      atEnd: !this.slots.some(
        (s) =>
          s.status === "waiting" || (s.status === "ok" && s.next !== undefined),
      ),
    };
  }

  private emit(): void {
    if (this.shown && !this.stopped) this.on.change(this.view());
  }
}

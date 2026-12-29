/**
 * HnAdapter — Hacker News behind the SourceAdapter contract. Signed in, it
 * votes and replies through the site's own pages (./site.ts). An account has
 * nothing more here, so the rest of what one can do elsewhere either answers
 * "nothing" (an inbox, follows) or throws CapabilityError (a save, a post);
 * the UI asks the capabilities first and never offers those.
 *
 * Where the data comes from, and why from two places, is in ./api.ts.
 */
import { priorityView, type RequestPriority } from "../../core/requestBudget";
import type {
  AccountRef,
  FeedQuery,
  LoginChallenge,
  LoginInput,
  ResolvedRemote,
  SearchKind,
  SecretBundle,
  SourceAdapter,
  UserContentKind,
  VoteResult,
} from "../../core/adapter";
import type {
  Comment,
  Community,
  Conversation,
  DirectMessage,
  LoadMoreRef,
  Notification,
  Post,
  User,
} from "../../core/model";
import { emptyPage, type Page, type PageRequest } from "../../core/pagination";
import type { TimeWindow } from "../../core/capabilities";
import { parseId, type JanusId } from "../../core/ids";
import { hangContinuation } from "../../core/comment-tree";
import {
  CapabilityError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  RateLimitError,
} from "../../core/errors";
import { Vote } from "../../core/vote";
import {
  HnApi,
  type AlgoliaHit,
  type AlgoliaItem,
  type AlgoliaPage,
  type FetchJson,
  type FetchJsonInit,
  type FirebaseItem,
} from "./api";
import { HN_CAPABILITIES } from "./capabilities";
import {
  HN_INSTANCE,
  HN_LOGIN_URL,
  HN_SECTIONS,
  hnId,
  hnNumber,
  hnSection,
  type HnSectionId,
} from "./ids";
import { parseHnUrl } from "./links";
import { HnSite, nameInCookie, type FetchSite } from "./site";
import { toHnText } from "./text";
import {
  commentOfHit,
  flattenTree,
  storyOfHit,
  storyOfItem,
  toComment,
  toCommunity,
  toPost,
  toUser,
  type Reply,
} from "./mappers";

const PAGE = 30;
const MAX_PAGE = 50;

/**
 * How long the merged feed waits for its Hacker News share. The feed shows
 * once every source has answered, and this one is the garnish.
 */
const MERGED_WAIT_MS = 6000;

/** How long a thread waits for its page on the site to say what you voted. */
const VOTES_WAIT_MS = 3000;

/** Rankings kept, so page two continues the list that page one came from. */
const MAX_RANKINGS = 8;

/** Most items read one at a time to stand in for one bulk answer. */
const MAX_SINGLE_READS = 60;
/** Top-level comments read when a thread has to come item by item. */
const MAX_SINGLE_ROOTS = 30;
/** Comments so new that only the official API has them yet. */
const MAX_FRESH = 20;
/** Comments read above a linked one, for what it answers. */
const MAX_ABOVE = 10;
/** Threads opened per tap on "more comments". */
const MAX_MORE = 15;

/** The site's list for a merged-feed sort. It has none for controversial. */
const MERGED: Record<string, HnSectionId> = { new: "new", top: "best" };

const WINDOW_SECONDS: Record<Exclude<TimeWindow, "all">, number> = {
  hour: 3600,
  day: 86_400,
  week: 7 * 86_400,
  month: 30 * 86_400,
  year: 365 * 86_400,
};

const accountOf = (username: string): AccountRef => ({
  id: hnId("user", username),
  source: "hn",
  instance: HN_INSTANCE,
  username,
  isGuest: false,
});

const GUEST: AccountRef = {
  ...accountOf("Guest"),
  id: hnId("user", "__guest__"),
  isGuest: true,
};

/** Nobody can sign in where there's no site to ask (some tests). */
const NO_SITE: FetchSite = () =>
  Promise.reject(new CapabilityError("signing in"));

function since(window: TimeWindow | undefined): number | undefined {
  if (!window || window === "all") return undefined;
  return Math.floor(Date.now() / 1000) - WINDOW_SECONDS[window];
}

/**
 * Whether asking somewhere else is no use: the reader left, or the pause
 * after a 429 covers both APIs (they share one budget).
 */
const isFinal = (e: unknown): boolean =>
  e instanceof RateLimitError ||
  (e instanceof Error && e.name === "AbortError");

/** The error to show when nothing at all came back. */
const asError = (e: unknown): Error =>
  e instanceof Error ? e : new NetworkError("Couldn't reach Hacker News.");

/** `work`, given up on after `ms` as though the site hadn't answered. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new NetworkError("Hacker News took too long to answer.")),
      ms,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** The next page's number as a cursor, while there is one. */
const nextPage = (p: AlgoliaPage) =>
  p.page + 1 < p.nbPages ? p.page + 1 : undefined;

const pageNumber = (page?: PageRequest): number => Number(page?.cursor) || 0;

const pageSize = (page?: PageRequest): number =>
  Math.min(MAX_PAGE, Math.max(1, page?.limit ?? PAGE));

export class HnAdapter implements SourceAdapter {
  readonly source = "hn" as const;
  readonly instance = HN_INSTANCE;
  account: AccountRef = GUEST;
  readonly capabilities = HN_CAPABILITIES;

  private readonly fetchJson: FetchJson;
  private readonly api: HnApi;
  private readonly site: HnSite;
  /** A caller nobody is waiting for: it needn't know what you voted. */
  private readonly inBackground: boolean = false;
  /** Lists by "<section>-<n>", oldest first: see {@link ranking}. */
  private readonly rankings = new Map<string, number[]>();
  private rankingSeq = 0;
  /** Who posted each thread that was read, to mark their later replies. */
  private readonly posters = new Map<number, string>();

  private readonly onWrite: (op: "vote" | "reply", code?: string) => void;

  constructor(deps: {
    fetchJson: FetchJson;
    fetchSite?: FetchSite;
    /** Hears how each write went; `code` is the error's class. */
    onWrite?: (op: "vote" | "reply", code?: string) => void;
  }) {
    this.onWrite = deps.onWrite ?? (() => {});
    this.fetchJson = deps.fetchJson;
    this.api = new HnApi(deps.fetchJson);
    this.site = new HnSite(deps.fetchSite ?? NO_SITE);
  }

  /**
   * This adapter with every request tagged `priority` (a budget tier). A live
   * view sharing all state, for background callers.
   */
  withPriority(priority: RequestPriority): this {
    const api = new HnApi((url, init) =>
      this.fetchJson(url, { ...init, priority: init?.priority ?? priority }),
    );
    return priorityView(
      priorityView(this, "api", api),
      "inBackground",
      priority === "background",
    );
  }

  /** `item` with your vote on it, as far as it's known. */
  private mine<T extends Post | Comment>(item: T): T {
    const userVote = this.site.voteOn(hnNumber(item.id));
    return userVote ? { ...item, userVote } : item;
  }

  /**
   * Learn what you voted on in a thread. It's one more request, to a site
   * that can be slow, so the thread goes on without it after a while; a vote
   * looks again for itself.
   */
  private async learnVotes(id: number, init: FetchJsonInit): Promise<void> {
    if (!this.site.reader || this.inBackground) return;
    await within(
      VOTES_WAIT_MS,
      this.site.learnVotes(id, { priority: "visible", ...init }),
    ).catch(() => {});
  }

  // --- Feeds ------------------------------------------------------------------

  async getFeed(query: FeedQuery, page: PageRequest): Promise<Page<Post>> {
    if (query.communityId) {
      const section = hnSection(parseId(query.communityId).nativeId);
      if (!section) throw new NotFoundError("Hacker News has no such list.");
      return this.ranked(section.id, page);
    }
    return within(
      MERGED_WAIT_MS,
      query.sort === "top" && query.timeWindow
        ? this.popular(query.timeWindow, page)
        : this.ranked(MERGED[query.sort ?? ""] ?? "top", page),
    );
  }

  /** A page of one of the site's lists, in its order. */
  private async ranked(
    section: HnSectionId,
    page: PageRequest,
  ): Promise<Page<Post>> {
    const init = { signal: page.signal };
    const { key, ids, from } = await this.ranking(section, page.cursor, init);
    const to = from + pageSize(page);
    return {
      items: await this.postsOf(section, ids.slice(from, to), init),
      nextCursor: to < ids.length ? `${key}:${to}` : undefined,
    };
  }

  /**
   * The list a page is cut from. A cursor names the copy it was made from, as
   * well as where to go on: the front page reshuffles by the minute, and
   * cutting page two out of a newer copy would repeat some stories and drop
   * others. A copy that's gone (the app was closed) is read again.
   */
  private async ranking(
    section: HnSectionId,
    cursor: PageRequest["cursor"],
    init: FetchJsonInit,
  ): Promise<{ key: string; ids: number[]; from: number }> {
    const [name, at] = String(cursor ?? "").split(":");
    const from = Number(at) || 0;
    const kept = this.rankings.get(name);
    if (kept) return { key: name, ids: kept, from };
    const ids = await this.api.list(section, init);
    const key = `${section}-${++this.rankingSeq}`;
    this.rankings.set(key, ids);
    if (this.rankings.size > MAX_RANKINGS)
      this.rankings.delete(this.rankings.keys().next().value as string);
    return { key, ids, from };
  }

  /** These posts, in this order. What has no bulk answer is read singly. */
  private async postsOf(
    section: HnSectionId,
    ids: number[],
    init: FetchJsonInit,
  ): Promise<Post[]> {
    if (!ids.length) return [];
    const found = new Map<number, Post>();
    let failure: unknown;
    let hits: AlgoliaHit[] = [];
    try {
      hits = await (section === "jobs"
        ? this.api.jobs(ids.length * 2, init)
        : this.api.posts(ids, init));
    } catch (e) {
      if (isFinal(e)) throw e;
      failure = e;
    }
    for (const story of hits.map(storyOfHit))
      if (story) found.set(story.id, toPost(story));
    // Too new for the search index, or a job ad among the stories.
    const missing = ids.filter((id) => !found.has(id));
    await Promise.all(
      missing.map(async (id) => {
        try {
          const story = storyOfItem(await this.api.item(id, init));
          if (story && !story.dead) found.set(id, toPost(story));
        } catch (e) {
          failure ??= e;
        }
      }),
    );
    if (!found.size && failure) throw asError(failure);
    return ids.flatMap((id) => {
      const post = found.get(id);
      return post ? [this.mine(post)] : [];
    });
  }

  /** The most upvoted stories of a stretch of time, which the site lacks. */
  private async popular(
    window: TimeWindow,
    page: PageRequest,
  ): Promise<Page<Post>> {
    const res = await this.api.search(
      {
        tags: "story",
        by: "relevance",
        since: since(window),
        page: pageNumber(page),
        limit: pageSize(page),
      },
      { signal: page.signal },
    );
    return {
      items: postsOfHits(res.hits).map((p) => this.mine(p)),
      nextCursor: nextPage(res),
    };
  }

  async getPost(id: JanusId): Promise<Post> {
    const n = hnNumber(id);
    let item: FirebaseItem | null = null;
    try {
      item = n ? await this.api.item(n) : null;
    } catch (e) {
      if (isFinal(e)) throw e;
      const [post] = postsOfHits(await this.api.posts([n]));
      if (post) return this.mine(post);
      throw e;
    }
    const story = storyOfItem(item);
    if (!story) throw new NotFoundError("That post is gone from Hacker News.");
    return this.mine(toPost(story));
  }

  /**
   * Stories somebody commented on that link to this address, or to one much
   * like it. A short address (a project's page) is part of many longer ones,
   * and the exact match isn't ranked first.
   */
  async findByUrl(address: string): Promise<Post[]> {
    const { hits } = await this.api.search({
      tags: "story",
      by: "relevance",
      query: address,
      urlOnly: true,
      discussed: true,
      limit: 50,
    });
    return postsOfHits(hits);
  }

  // --- Comments ---------------------------------------------------------------

  /**
   * The whole thread, always: there are no pages to it. Its top level is in
   * the site's ranked order; replies come oldest first, as Algolia has them.
   */
  async getComments(
    postId: JanusId,
    opts: { parentId?: JanusId; sort?: string } & PageRequest,
  ): Promise<Page<Comment>> {
    const init = { signal: opts.signal };
    const root = hnNumber(postId);
    const shown = opts.parentId ? hnNumber(opts.parentId) : root;
    const [items] = await Promise.all([
      opts.parentId
        ? this.conversation(postId, shown, init)
        : this.thread(postId, root, opts.sort, init),
      this.learnVotes(shown, init),
    ]);
    return { items: items.map((c) => this.mine(c)) };
  }

  private async thread(
    postId: JanusId,
    root: number,
    sort: string | undefined,
    init: FetchJsonInit,
  ): Promise<Comment[]> {
    const [bulk, official] = await Promise.allSettled([
      this.api.tree(root, init),
      this.api.item(root, init),
    ]);
    const item = official.status === "fulfilled" ? official.value : null;
    const kids = item?.kids ?? [];
    if (bulk.status === "rejected") {
      if (isFinal(bulk.reason) || !item) throw asError(bulk.reason);
      this.notePoster(root, item.by);
      return this.readSingly(postId, kids, 0, undefined, init);
    }
    const tree = bulk.value;
    this.notePoster(root, tree.author ?? item?.by);
    const children = [
      ...(tree.children ?? []),
      ...(await this.readFresh(tree, kids, init)),
    ];
    const replies = flattenTree(
      byRank(children, kids),
      0,
      undefined,
      sort === "new" ? newestFirst : sort === "old" ? oldestFirst : undefined,
    );
    const op = this.posters.get(root);
    return replies.map((r) => toComment(r, postId, op));
  }

  /**
   * One comment with its replies, under what it answers. Only asked for when
   * the thread came without it, so what's above it is read singly.
   */
  private async conversation(
    postId: JanusId,
    id: number,
    init: FetchJsonInit,
  ): Promise<Comment[]> {
    const post = hnNumber(postId);
    const above: FirebaseItem[] = [];
    const item = await this.api.item(id, init);
    if (!nodeOf(item) && !item?.kids?.length)
      throw new NotFoundError("That comment is gone from Hacker News.");
    for (
      let up = item?.parent;
      up && up !== post && above.length < MAX_ABOVE;
      up = above[0].parent
    ) {
      const next = await this.api.item(up, init).catch(() => null);
      if (!next) break;
      above.unshift(next);
    }
    const parentOf = (i: FirebaseItem | null) =>
      i?.parent && i.parent !== post ? i.parent : undefined;
    const op = this.posters.get(post);
    const out = above.map((i, depth) =>
      toComment(replyOf(i, parentOf(i), depth), postId, op),
    );
    try {
      const tree = await this.api.tree(id, init);
      const under = flattenTree([tree], above.length, parentOf(item));
      out.push(...under.map((r) => toComment(r, postId, op)));
    } catch (e) {
      if (isFinal(e)) throw e;
      out.push(
        ...(await this.readSingly(
          postId,
          [id],
          above.length,
          parentOf(item),
          init,
        )),
      );
    }
    return out;
  }

  private notePoster(post: number, author?: string | null): void {
    if (author) this.posters.set(post, author);
  }

  /** Top-level comments posted since the search index last looked. */
  private async readFresh(
    tree: AlgoliaItem,
    kids: number[],
    init: FetchJsonInit,
  ): Promise<AlgoliaItem[]> {
    // Ids only go up, so anything below the newest indexed one that's still
    // missing was deleted, not delayed.
    let newest = tree.id;
    for (const r of flattenTree(tree.children ?? []))
      newest = Math.max(newest, r.id);
    const fresh = kids.filter((id) => id > newest).slice(0, MAX_FRESH);
    const items = await Promise.all(
      fresh.map((id) => this.api.item(id, init).catch(() => null)),
    );
    return items.flatMap((item) => nodeOf(item) ?? []);
  }

  /**
   * Comments read one by one, level by level, for a thread Algolia can't
   * give. It stops after {@link MAX_SINGLE_READS}; what's left waits behind
   * "more" rows.
   */
  private async readSingly(
    postId: JanusId,
    ids: number[],
    depth: number,
    parent: number | undefined,
    init: FetchJsonInit,
  ): Promise<Comment[]> {
    const op = this.posters.get(hnNumber(postId));
    const out: Comment[] = [];
    const rest = ids.slice(MAX_SINGLE_ROOTS);
    let level = ids.slice(0, MAX_SINGLE_ROOTS).map((id) => ({ id, parent }));
    let left = MAX_SINGLE_READS;
    let failure: unknown;
    for (let d = depth; level.length; d++) {
      left -= level.length;
      const items = await Promise.all(
        level.map(({ id }) =>
          this.api.item(id, init).catch((e: unknown) => {
            failure ??= e;
            return null;
          }),
        ),
      );
      const next: typeof level = [];
      items.forEach((item, i) => {
        const kids = item?.kids ?? [];
        if (!item || (!nodeOf(item) && !kids.length)) return;
        const comment = toComment(
          replyOf(item, level[i].parent, d),
          postId,
          op,
        );
        if (kids.length && kids.length <= left - next.length)
          next.push(...kids.map((id) => ({ id, parent: item.id })));
        else if (kids.length)
          comment.loadMore = { kind: "hn", ids: kids, depth: d + 1 };
        out.push(comment);
      });
      level = next;
    }
    if (!out.length && failure) throw asError(failure);
    if (rest.length)
      hangContinuation(
        out,
        { kind: "hn", ids: rest, depth },
        parent ? { parentId: hnId("comment", parent) } : {},
      );
    return out;
  }

  async loadMoreComments(
    postId: JanusId,
    more: LoadMoreRef,
  ): Promise<Comment[]> {
    if (more.kind !== "hn") return [];
    const post = hnNumber(postId);
    const op = this.posters.get(post);
    const now = more.ids.slice(0, MAX_MORE);
    let failure: unknown;
    const threads = await Promise.all(
      now.map(async (id) => {
        try {
          const tree = await this.api.tree(id);
          const parent =
            tree.parent_id && tree.parent_id !== post
              ? tree.parent_id
              : undefined;
          return flattenTree([tree], more.depth, parent).map((r) =>
            toComment(r, postId, op),
          );
        } catch (e) {
          if (isFinal(e)) throw e;
          failure ??= e;
          const parent = (await this.api.item(id).catch(() => null))?.parent;
          return this.readSingly(
            postId,
            [id],
            more.depth,
            parent === post ? undefined : parent,
            {},
          ).catch(() => []);
        }
      }),
    );
    const out = threads.flat();
    if (!out.length && failure) throw asError(failure);
    const rest = more.ids.slice(MAX_MORE);
    if (rest.length)
      hangContinuation(out, { kind: "hn", ids: rest, depth: more.depth });
    return out.map((c) => this.mine(c));
  }

  // --- Sections, standing in for communities -----------------------------------

  async getCommunity(id: JanusId): Promise<Community> {
    const section = hnSection(parseId(id).nativeId);
    if (!section) throw new NotFoundError("Hacker News has no such list.");
    return toCommunity(section);
  }

  async searchCommunities(q: string): Promise<Page<Community>> {
    const needle = q.trim().toLowerCase();
    if (!needle) return emptyPage();
    return {
      items: HN_SECTIONS.filter((s) =>
        `hacker news|${s.handle}|hn ${s.label}|${s.label} hn`
          .toLowerCase()
          .split("|")
          .some((name) => name.startsWith(needle)),
      ).map(toCommunity),
    };
  }

  async getSubscriptions(): Promise<Community[]> {
    return [];
  }
  async getTrendingCommunities(): Promise<Community[]> {
    return [];
  }

  // --- People -------------------------------------------------------------------

  async getUser(id: JanusId): Promise<User> {
    const user = await this.api.user(parseId(id).nativeId);
    if (!user) throw new NotFoundError("Nobody by that name on Hacker News.");
    return toUser(user);
  }

  async getUserContent(
    id: JanusId,
    kind: UserContentKind,
    page: PageRequest,
  ): Promise<Page<Post | Comment>> {
    if (kind === "saved") return emptyPage();
    const tags = {
      overview: "(story,poll,comment)",
      posts: "(story,poll)",
      comments: "comment",
    }[kind];
    return this.found(
      { tags: `${tags},author_${parseId(id).nativeId}`, by: "date" },
      page,
    );
  }

  // --- Search -------------------------------------------------------------------

  async search(
    q: string,
    kind: SearchKind,
    opts: {
      sort?: string;
      timeWindow?: TimeWindow;
      communityId?: JanusId;
    } & PageRequest,
  ): Promise<Page<Post | Comment | Community | User>> {
    const query = q.trim();
    if (!query) return emptyPage();
    if (kind === "communities") return this.searchCommunities(query);
    if (kind === "users") {
      // There's no searching for people, only knowing their exact name.
      if (!/^[\w-]{2,15}$/.test(query)) return emptyPage();
      const user = await this.api.user(query, { signal: opts.signal });
      return { items: user ? [toUser(user)] : [] };
    }
    const section = opts.communityId && parseId(opts.communityId).nativeId;
    const posts =
      section === "ask"
        ? "ask_hn"
        : section === "show"
          ? "show_hn"
          : section === "jobs"
            ? "job"
            : "(story,poll)";
    return this.found(
      {
        query,
        tags: kind === "comments" ? "comment" : posts,
        by: opts.sort === "new" ? "date" : "relevance",
        since: since(opts.timeWindow),
      },
      opts,
    );
  }

  /** One page of search results, posts and comments as they come. */
  private async found(
    q: Parameters<HnApi["search"]>[0],
    page: PageRequest,
  ): Promise<Page<Post | Comment>> {
    const res = await this.api.search(
      { ...q, page: pageNumber(page), limit: pageSize(page) },
      { signal: page.signal },
    );
    const items = res.hits.flatMap((hit): (Post | Comment)[] => {
      const story = storyOfHit(hit);
      const found = story ? toPost(story) : commentOfHit(hit);
      return found ? [this.mine(found)] : [];
    });
    return { items, nextCursor: nextPage(res) };
  }

  // --- Links --------------------------------------------------------------------

  async resolveRemoteUrl(url: string): Promise<ResolvedRemote> {
    const link = parseHnUrl(url);
    if (!link) throw new NotFoundError("That isn't a Hacker News page.");
    if (link.kind === "user")
      return { kind: "user", id: hnId("user", link.name) };
    if (link.kind === "section")
      return { kind: "community", id: hnId("community", link.id) };
    if (link.commentId)
      return {
        kind: "comment",
        id: hnId("comment", link.commentId),
        postId: hnId("post", link.id),
      };
    const item = await this.api.item(link.id);
    if (!item) throw new NotFoundError("That's gone from Hacker News.");
    if (item.type !== "comment")
      return { kind: "post", id: hnId("post", item.id) };
    return {
      kind: "comment",
      id: hnId("comment", item.id),
      postId: hnId("post", await this.storyOf(item)),
    };
  }

  /** The post a comment is on, which only Algolia says outright. */
  private async storyOf(comment: FirebaseItem): Promise<number> {
    try {
      const { story_id } = await this.api.tree(comment.id);
      if (story_id) return story_id;
    } catch (e) {
      if (isFinal(e)) throw e;
    }
    let at: FirebaseItem | null = comment;
    for (let hops = 0; at?.parent && hops < 50; hops++)
      at = await this.api.item(at.parent);
    if (!at || at.type === "comment")
      throw new NotFoundError("Couldn't find the post that comment is on.");
    return at.id;
  }

  // --- Your account -------------------------------------------------------------

  async beginLogin(): Promise<LoginChallenge> {
    return {
      mode: "webview",
      url: HN_LOGIN_URL,
      successCookieName: "user",
    };
  }

  async completeLogin(
    input: LoginInput,
  ): Promise<{ account: AccountRef; secret: SecretBundle }> {
    if (input.mode !== "webview") throw new CapabilityError("a password");
    const cookie = input.capturedCookie;
    const account = await this.signIn(cookie);
    return { account, secret: { source: "hn", cookie } };
  }

  async restore(secret: SecretBundle): Promise<AccountRef> {
    return this.signIn(cookieOf(secret));
  }

  /** Ask whose session `cookie` is, and go on as them. */
  private async signIn(cookie: string): Promise<AccountRef> {
    const before = this.account;
    const { name, upvoted } = await this.site.whoIs(cookie);
    // Signed in or out by hand while this was asked: that stands.
    if (this.account !== before) return this.account;
    this.site.signIn(cookie, name);
    this.site.noteUpvoted(upvoted);
    if (before.isGuest || before.username !== name)
      this.account = accountOf(name);
    return this.account;
  }

  restoreOffline(secret: SecretBundle, account: AccountRef): AccountRef {
    const cookie = cookieOf(secret);
    if (!nameInCookie(cookie)) throw new NotAuthenticatedError();
    this.site.signIn(cookie, account.username);
    this.account = accountOf(account.username);
    return this.account;
  }

  async logout(): Promise<void> {
    this.site.signOut();
    this.account = GUEST;
  }

  /** Nobody can downvote a post, and few a comment: it takes 500 karma. */
  async getDownvotesEnabled(): Promise<boolean> {
    return false;
  }

  async vote(target: JanusId, vote: Vote): Promise<VoteResult> {
    if (vote === Vote.Down) throw new CapabilityError("downvoting");
    await this.told("vote", this.site.vote(hnNumber(target), vote));
    return { userVote: vote };
  }

  private async told<T>(op: "vote" | "reply", work: Promise<T>): Promise<T> {
    try {
      const done = await work;
      this.onWrite(op);
      return done;
    } catch (e) {
      this.onWrite(op, e instanceof Error ? e.name : "Error");
      throw e;
    }
  }

  async submitComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment> {
    const parent = hnNumber(input.parentId);
    const made = await this.told(
      "reply",
      this.site.reply(parent, toHnText(input.markdown)),
    );
    return toComment(
      {
        id: made.id,
        author: made.by,
        html: made.html,
        at: Math.floor(Date.now() / 1000),
        parent: input.parentId === input.postId ? undefined : parent,
        depth: 0,
        below: 0,
      },
      input.postId,
      this.posters.get(hnNumber(input.postId)),
    );
  }

  // --- What an account here hasn't got ------------------------------------------

  async getUnreadCount(): Promise<number> {
    return 0;
  }
  async getInbox(): Promise<Page<Notification>> {
    return emptyPage();
  }
  async getConversations(): Promise<Page<Conversation>> {
    return emptyPage();
  }
  async getMessageThread(): Promise<Page<DirectMessage>> {
    return emptyPage();
  }
  async markRead(): Promise<void> {}
  async markAllRead(): Promise<void> {}
  async save(): Promise<void> {
    throw new CapabilityError("saving");
  }
  async submitPost(): Promise<Post> {
    throw new CapabilityError("posting");
  }
  async editContent(): Promise<Post | Comment> {
    throw new CapabilityError("editing");
  }
  async deleteContent(): Promise<void> {
    throw new CapabilityError("deleting");
  }
  async uploadImage(): Promise<{ url: string }> {
    throw new CapabilityError("uploading");
  }
  async setSubscription(): Promise<Community> {
    throw new CapabilityError("following");
  }
  async blockUser(): Promise<void> {
    throw new CapabilityError("blocking");
  }
  async sendMessage(): Promise<void> {
    throw new CapabilityError("messages");
  }
}

function cookieOf(secret: SecretBundle): string {
  if (secret.source !== "hn") throw new NotAuthenticatedError();
  return secret.cookie;
}

const newestFirst = (a: AlgoliaItem, b: AlgoliaItem) => b.id - a.id;
const oldestFirst = (a: AlgoliaItem, b: AlgoliaItem) => a.id - b.id;

/** `children` in the order of `kids`; one the site doesn't rank goes last. */
function byRank(children: AlgoliaItem[], kids: number[]): AlgoliaItem[] {
  const rank = new Map(kids.map((id, i) => [id, i]));
  const of = (item: AlgoliaItem) => rank.get(item.id) ?? kids.length;
  return [...children].sort((a, b) => of(a) - of(b));
}

/** A comment from the official API, by itself. */
function replyOf(
  item: FirebaseItem,
  parent: number | undefined,
  depth: number,
): Reply {
  return {
    id: item.id,
    author: item.text ? item.by : null,
    html: item.dead ? null : item.text,
    at: item.time,
    parent,
    depth,
    below: item.kids?.length ?? 0,
  };
}

/** A comment from the official API as Algolia would have it, less replies. */
function nodeOf(item: FirebaseItem | null): AlgoliaItem | null {
  if (!item?.text || item.deleted || item.dead) return null;
  return {
    id: item.id,
    type: item.type,
    author: item.by,
    text: item.text,
    created_at_i: item.time,
    parent_id: item.parent,
    children: [],
  };
}

function postsOfHits(hits: AlgoliaHit[]): Post[] {
  return hits.flatMap((hit) => {
    const story = storyOfHit(hit);
    return story ? [toPost(story)] : [];
  });
}

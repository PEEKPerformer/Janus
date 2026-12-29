/**
 * news.ycombinator.com itself, for what the two public APIs can't do: say who
 * you are, vote, and reply. There is no API for these, so it's the site's own
 * pages, asked for as a browser would: a vote is the link behind the arrow,
 * and a reply the form under the post. (After Hackers for iOS, which has done
 * it this way for years.)
 *
 * Guests never get here. The two APIs still do all the reading; signed in, a
 * thread also asks for its page, which knows your votes.
 *
 * The session is one cookie, kept in the Keychain and sent by hand with the
 * shared cookie jar left out of it: the jar is emptied whenever a Reddit
 * account is added or switched.
 */
import type { RequestPriority } from "../../core/requestBudget";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  ParseError,
} from "../../core/errors";
import { Vote } from "../../core/vote";
import {
  asksToSignIn,
  commentsOn,
  gist,
  postsOn,
  readerOf,
  refusalOn,
  replyForm,
  votesOn,
  wantsProof,
  type PageComment,
  type VoteLink,
} from "./page";

export interface SiteRequest {
  /** The `user` cookie's value. */
  cookie: string;
  /** Sent as a form; absent, it's a GET. */
  form?: Record<string, string>;
  signal?: AbortSignal;
  priority?: RequestPriority;
}
export interface SiteAnswer {
  /** Where it ended up, past any redirect. */
  url: string;
  body: string;
}
/** Ask the site for `path` ("item?id=1"). Throws a typed error on a failure. */
export type FetchSite = (
  path: string,
  init: SiteRequest,
) => Promise<SiteAnswer>;

/** Votes remembered; a long thread has a few hundred. */
const MAX_VOTES = 4000;
const LEARN_AGAIN_MS = 2 * 60_000;

/** The page's name: "item" for ".../item?id=1#2". */
const pageName = (url: string): string =>
  /^https?:\/\/[^/]+\/([^/?#]*)/i.exec(url)?.[1] ?? "";

/** No, with the site's own words when it had any. */
const refused = (detail: string): ForbiddenError =>
  new ForbiddenError(detail, { title: "Hacker News said no", detail });

export const signedOut = () =>
  new NotAuthenticatedError("Hacker News has signed you out.");

/** The name in the cookie, which reads "<name>&<token>". */
export function nameInCookie(cookie: string): string | undefined {
  const name = /^([^&%]+)(?:&|%26)./i.exec(cookie)?.[1];
  return name && /^[\w-]{2,15}$/.test(name) ? name : undefined;
}

export class HnSite {
  private cookie: string | null = null;
  private name: string | null = null;
  /** What's known of your votes, the oldest first. */
  private readonly votes = new Map<number, VoteLink>();
  /**
   * When each vote was cast here, against when a page was asked for (both
   * count up): one asked for before the vote still shows it without.
   */
  private readonly cast = new Map<number, number>();
  private clock = 0;
  /** When each page was last read for its votes alone. */
  private readonly learned = new Map<number, number>();
  /**
   * A vote's answer is an empty page, and so might be one that didn't take.
   * The first vote of a session is looked up afterwards; once an empty page
   * has meant yes, it's believed.
   */
  private emptyMeansYes = false;

  constructor(private readonly fetchSite: FetchSite) {}

  /** Whose session this is, or null for none. */
  get reader(): string | null {
    return this.name;
  }

  /**
   * Go on as whoever `cookie` belongs to. No request. For the one already
   * signed in it's only a newer cookie: what's known of their votes is kept.
   */
  signIn(cookie: string, name: string): void {
    if (this.name !== name) this.signOut();
    this.cookie = cookie;
    this.name = name;
  }

  /**
   * Forget the session, here only. The site's own "logout" ends the token
   * everywhere, and every browser of yours shares the one.
   */
  signOut(): void {
    this.cookie = null;
    this.name = null;
    this.votes.clear();
    this.cast.clear();
    this.learned.clear();
    this.emptyMeansYes = false;
  }

  /**
   * Whose session `cookie` is, as the site has it, and what they upvoted
   * lately: that list is theirs alone to see, and so answers both. Throws
   * NotAuthenticatedError when the site says it's nobody's.
   */
  async whoIs(cookie: string): Promise<{ name: string; upvoted: number[] }> {
    const name = nameInCookie(cookie);
    if (!name) throw signedOut();
    const { body } = await this.fetchSite(`upvoted?id=${name}`, { cookie });
    const reader = readerOf(body);
    if (reader === null || asksToSignIn(body)) throw signedOut();
    if (!reader)
      throw new ParseError("Hacker News didn't say who's signed in.");
    return { name: reader, upvoted: postsOn(body) };
  }

  /** What `id` is known to have from you; undefined when it isn't known. */
  voteOn(id: number): Vote | undefined {
    return this.votes.get(id)?.vote;
  }

  noteUpvoted(ids: number[]): void {
    for (const id of ids)
      if (!this.votes.has(id)) this.note(id, { vote: Vote.Up, undo: false });
  }

  private note(id: number, link: VoteLink): void {
    this.votes.delete(id);
    this.votes.set(id, link);
    if (this.votes.size > MAX_VOTES)
      this.votes.delete(this.votes.keys().next().value as number);
  }

  private async get(
    path: string,
    init: Omit<SiteRequest, "cookie"> = {},
  ): Promise<SiteAnswer> {
    const { cookie } = this;
    if (!cookie) throw signedOut();
    const answer = await this.fetchSite(path, { ...init, cookie });
    // Signed out, or in as someone else, while this was on its way.
    if (this.cookie !== cookie) throw signedOut();
    if (wantsProof(answer.body))
      throw refused(
        "Hacker News wants to check that you're a person. Do it once on its website, then try again.",
      );
    if (asksToSignIn(answer.body)) throw signedOut();
    return answer;
  }

  /** An item's page: your votes on it and what's under it are remembered. */
  async readItem(
    id: number,
    init?: Omit<SiteRequest, "cookie" | "form">,
  ): Promise<string> {
    const asked = ++this.clock;
    const { body } = await this.get(`item?id=${id}`, init);
    if (readerOf(body) === null) throw signedOut();
    for (const [n, link] of votesOn(body))
      if ((this.cast.get(n) ?? 0) < asked) this.note(n, link);
    return body;
  }

  /**
   * Read `id`'s page for your votes in it. Not again for a while: a thread
   * that's being followed live is asked for twice a minute, and the votes
   * you cast here are known anyway.
   */
  async learnVotes(
    id: number,
    init?: Omit<SiteRequest, "cookie" | "form">,
  ): Promise<void> {
    const now = Date.now();
    if (now - (this.learned.get(id) ?? -Infinity) < LEARN_AGAIN_MS) return;
    await this.readItem(id, init);
    this.learned.set(id, now);
  }

  /** Upvote `id`, or take the upvote back. */
  async vote(id: number, want: Vote.Up | Vote.None): Promise<void> {
    const up = want === Vote.Up;
    const known = this.votes.get(id);
    // Taking one back is allowed for an hour, so ask how it stands now.
    const usable = up && known?.auth && known.vote === Vote.None;
    let link = usable ? known : await this.look(id);
    for (let again = !!usable; ; again = false) {
      if (link.vote === want) return;
      if (!link.auth || (!up && !link.undo))
        throw refused(
          up
            ? "Hacker News doesn't take your vote on this one."
            : "It's too late to take that vote back. Hacker News allows it for an hour.",
        );
      const { body } = await this.get(
        `vote?id=${id}&how=${up ? "up" : "un"}&auth=${link.auth}` +
          `&goto=${encodeURIComponent(`item?id=${id}`)}&js=t`,
      );
      if (!body.trim() && this.emptyMeansYes) {
        this.note(id, { ...link, vote: want, undo: up });
        this.cast.set(id, ++this.clock);
        return;
      }
      const said = refusalOn(body);
      this.cast.set(id, ++this.clock);
      link = await this.look(id);
      if (link.vote === want) {
        this.emptyMeansYes ||= !body.trim();
        return;
      }
      // What signed the vote may have gone stale since the page was read.
      if (!again) throw refused(said ?? "Hacker News didn't take that vote.");
    }
  }

  private async look(id: number): Promise<VoteLink> {
    await this.readItem(id);
    return this.votes.get(id) ?? { vote: Vote.None, undo: false };
  }

  /** Answer the post or comment `parent`; resolves with the new comment. */
  async reply(parent: number, text: string): Promise<PageComment> {
    const form = replyForm(await this.readItem(parent), parent);
    if (!form)
      throw refused(
        "Hacker News doesn't take replies here. It closes them after two weeks.",
      );
    let answer = await this.send({ ...form, text });
    // "Please confirm that this is your comment": the same form, once more.
    const again =
      pageName(answer.url) === "x" && replyForm(answer.body, parent);
    if (again) answer = await this.send({ ...again, text });
    // Taken, it goes on to the page the form named; a refusal stays put.
    if (pageName(answer.url) !== "item") {
      const said = refusalOn(answer.body);
      if (said) throw refused(said);
      // Neither one nor the other. A ParseError after a write reads as "it
      // may have posted" (app/outbox's serverFailedAfterSend).
      throw new ParseError("Hacker News answered the reply in some other way.");
    }
    return this.findMine(answer.body, parent, text);
  }

  private async send(form: Record<string, string>): Promise<SiteAnswer> {
    try {
      return await this.get("comment", { form });
    } catch (e) {
      // The page before it came through, so the connection was fine: this
      // most likely arrived and only the answer was lost. In these words, so
      // that nothing sends it twice (app/outbox's sendMayHaveLanded).
      if (e instanceof NetworkError && e.status === undefined)
        throw new NetworkError("Hacker News timed out.");
      throw e;
    }
  }

  /**
   * The comment that was just posted, on the page the site went on to. That
   * one can lack it (a long thread's is cut into pages, and a redirect isn't
   * sure to keep the cookie, without which a comment only its author can see
   * isn't there), so your own list is the second place to look.
   */
  private async findMine(
    page: string,
    parent: number,
    text: string,
  ): Promise<PageComment> {
    const want = gist(text);
    const pick = (html: string) =>
      commentsOn(html)
        .filter(
          (c) =>
            c.id > parent && c.by === this.name && gist(c.html, true) === want,
        )
        .sort((a, b) => b.id - a.id)[0];
    const found =
      pick(page) ??
      pick(
        (await this.get(`threads?id=${this.name}`).catch(() => null))?.body ??
          "",
      );
    if (found) return found;
    throw new ParseError("Hacker News took the reply, but isn't showing it.");
  }
}

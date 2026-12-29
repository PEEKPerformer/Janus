/**
 * What news.ycombinator.com's own pages say to somebody signed in: who they
 * are, what they voted on, and the form a reply goes in. Pure, over the HTML.
 *
 * Read by pattern rather than parsed. The site's markup is plain and rarely
 * changes, and what people write is escaped in it, so nothing they type can
 * look like one of its links or forms.
 */
import { decode } from "html-entities";
import { Vote } from "../../core/vote";

/** What the site lets the reader do about one post or comment. */
export interface VoteLink {
  /** What they've cast. */
  vote: Vote;
  /** Signs the vote; absent where they can't cast one (their own, say). */
  auth?: string;
  /** The site still offers to take the vote back, which it does for an hour. */
  undo: boolean;
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(
    tag,
  );
  return m ? decode(m[1] ?? m[2]) : undefined;
};

const param = (url: string, name: string): string | undefined =>
  new RegExp(`[?&]${name}=([^&#]*)`).exec(url)?.[1] || undefined;

/**
 * Whose page this is: a name, null when it was drawn for a guest, undefined
 * when it hasn't got the site's header and so doesn't say.
 */
export function readerOf(html: string): string | null | undefined {
  // Only the header, above everything people wrote.
  const end = html.indexOf('id="bigbox"');
  const head = end < 0 ? html : html.slice(0, end);
  if (!/class=["']pagetop["']/.test(head)) return undefined;
  for (const [tag] of head.matchAll(/<a\b[^>]*>/gi)) {
    if (attr(tag, "id") === "me")
      return param(attr(tag, "href") ?? "", "id") ?? undefined;
  }
  return /<a\b[^>]*\shref=["']login\b/i.test(head) ? null : undefined;
}

/** Every vote the page shows or offers, by item number. */
export function votesOn(html: string): Map<number, VoteLink> {
  const out = new Map<number, VoteLink>();
  const at = (id: number): VoteLink => {
    let link = out.get(id);
    if (!link) out.set(id, (link = { vote: Vote.None, undo: false }));
    return link;
  };
  for (const [, open, text] of html.matchAll(
    /(<a\b[^>]*\sid=["'](?:up|down|un)_\d+["'][^>]*>)([^<]*)/gi,
  )) {
    const [, which, n] = /^(up|down|un)_(\d+)$/.exec(attr(open, "id") ?? "")!;
    const link = at(Number(n));
    link.auth ??= param(attr(open, "href") ?? "", "auth");
    if (which === "un") {
      link.undo = true;
      link.vote = /undown/i.test(text) ? Vote.Down : Vote.Up;
    } else if (
      which === "up" &&
      link.vote === Vote.None &&
      /(?:^|\s)nosee(?:\s|$)/.test(attr(open, "class") ?? "")
    ) {
      // The arrow goes once you've voted; "unvote" goes an hour later.
      link.vote = Vote.Up;
    }
  }
  return out;
}

/** The numbers of the posts in a list, in order. */
export function postsOn(html: string): number[] {
  return [
    ...html.matchAll(
      /<tr\b[^>]*class=["']athing submission["'][^>]*\sid=["'](\d+)["']/gi,
    ),
  ].map((m) => Number(m[1]));
}

/**
 * The form for answering `parent`, as the fields to send, without the text.
 * Null when there is none: the site closes an item to replies after two
 * weeks, or won't take them from this account.
 */
export function replyForm(
  html: string,
  parent: number,
): Record<string, string> | null {
  for (const [form] of html.matchAll(/<form\b[\s\S]*?<\/form>/gi)) {
    if (attr(/^<form\b[^>]*>/i.exec(form)![0], "action") !== "comment")
      continue;
    const fields: Record<string, string> = {};
    for (const [tag] of form.matchAll(/<input\b[^>]*>/gi)) {
      const name = attr(tag, "name");
      if (name && attr(tag, "type") === "hidden")
        fields[name] = attr(tag, "value") ?? "";
    }
    if (fields.parent === String(parent) && fields.hmac) return fields;
  }
  return null;
}

/** A comment as a page shows it. */
export interface PageComment {
  id: number;
  by: string;
  html: string;
}

/** The comments on a page, in order. */
export function commentsOn(html: string): PageComment[] {
  const out: PageComment[] = [];
  // Each row runs to the next one.
  const rows = html.split(/(?=<tr\b[^>]*class=["']athing(?: comtr)?["'])/i);
  for (const row of rows) {
    const id = Number(/^<tr\b[^>]*\sid=["'](\d+)["']/i.exec(row)?.[1]);
    const by = /<a\b[^>]*\shref=["']user\?id=([^"'&]+)["'][^>]*>/i.exec(
      row,
    )?.[1];
    const body = /<div class=["']commtext\b[^>]*>([\s\S]*?)<\/div>/i.exec(
      row,
    )?.[1];
    if (id && by && body !== undefined) out.push({ id, by, html: body });
  }
  return out;
}

/**
 * The letters and digits of what was typed, or of the HTML the site made of
 * it: enough to tell that one is the other, whatever became of the marks,
 * spaces and quotes. The site shows a long address cut short, so an address
 * counts by where it goes.
 */
export function gist(text: string, html = false): string {
  const plain = html
    ? decode(
        text
          .replace(
            /<a\b[^>]*\shref=(?:"([^"]*)"|'([^']*)')[^>]*>[\s\S]*?<\/a>/gi,
            (_m, a?: string, b?: string) => ` ${a ?? b} `,
          )
          .replace(/<[^>]+>/g, " "),
      )
    : text;
  return plain.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * What the site said instead of doing it. A refusal is a bare sentence with
 * no page around it ("You're posting too fast. Please slow down. Thanks.").
 * Undefined for a real page, or nothing at all.
 */
export function refusalOn(html: string): string | undefined {
  if (/class=["']pagetop["']/.test(html)) return undefined;
  const text = decode(
    html
      .replace(/<(head|script|style|form)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
  return text && text.length <= 300 ? text : undefined;
}

/** The site asks for the password again: whoever this was is signed out. */
export const asksToSignIn = (html: string): boolean =>
  /<input\b[^>]*\sname=["']acct["']/i.test(html) ||
  /you have to be logged in/i.test(refusalOn(html) ?? "");

/** The site wants to see a person first, which only its own page can do. */
export const wantsProof = (html: string): boolean =>
  /class=["']g-recaptcha["']/i.test(html) && !readerOf(html);

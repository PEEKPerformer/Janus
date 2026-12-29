/**
 * A stand-in for news.ycombinator.com, signed in: the pages, links and forms
 * sources/hn/site.ts goes by, in the site's own markup, over whatever posts
 * and comments it's given. Demo mode votes and replies through it, and the
 * tests hold the real client to it.
 */
import type { FetchSite, SiteAnswer } from "../hn/site";

const ORIGIN = "https://news.ycombinator.com";

/** A post (it has a title) or a comment (it has a parent). */
export interface SiteItem {
  id: number;
  by: string;
  title?: string;
  parent?: number;
  /** The site's HTML. */
  html?: string;
  /** Closed to replies. */
  old?: boolean;
  /** Only its author sees it. */
  dead?: boolean;
}

export interface FakeHnSite {
  /** The site as the app asks it; throws for a cookie it never gave out. */
  fetchSite: FetchSite;
  answer: (
    path: string,
    req?: { cookie?: string; form?: Record<string, string> },
  ) => SiteAnswer;
  /** The cookie that signs `name` in. */
  cookieFor: (name: string) => string;
  /** What each reader upvoted. */
  votes: Map<string, Set<number>>;
  items: SiteItem[];
  /** Every request, as "GET item?id=1" or "POST comment". */
  log: string[];
  /** Say this to the next vote or reply instead of doing it. */
  refuse: string | null;
  /** Ask "Please confirm" before the next reply. */
  confirm: boolean;
  /** Votes can still be taken back. */
  undo: boolean;
}

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");

/** What the site makes of a reply's text: its three rules, near enough. */
function render(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((para) =>
      /^ {2}/.test(para)
        ? `<pre><code>${esc(para)}</code></pre>`
        : esc(para)
            .replace(/https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\))?/g, (url) => {
              const shown = url.length > 60 ? `${url.slice(0, 57)}...` : url;
              return `<a href="${url}" rel="nofollow">${shown}</a>`;
            })
            .replace(/(^|[^\\*])\*(?=\S)([^*]*[^\s*])\*/g, "$1<i>$2</i>")
            .replace(/\\\*/g, "*"),
    )
    .join("<p>");
}

export function createFakeHnSite(
  items: SiteItem[],
  opts: { onReply?: (item: SiteItem) => void } = {},
): FakeHnSite {
  const sign = (name: string, id: number, what: string) => {
    let h = 2166136261;
    for (const c of `${name}|${id}|${what}`)
      h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    return h.toString(16).padStart(8, "0").repeat(5);
  };
  const readerIn = (cookie?: string): string | null => {
    const name = /^([\w-]+)&/.exec(cookie ?? "")?.[1];
    return name && cookie === site.cookieFor(name) ? name : null;
  };
  const votesOf = (name: string): Set<number> => {
    let set = site.votes.get(name);
    if (!set) site.votes.set(name, (set = new Set()));
    return set;
  };

  const page = (reader: string | null, goto: string, body: string) =>
    `<html lang="en" op="item"><head><title>Hacker News</title></head><body><center><table id="hnmain"><tr><td bgcolor="#ff6600"><table><tr><td><span class="pagetop"><b class="hnname"><a href="news">Hacker News</a></b><a href="newest">new</a> | <a href="submit" rel="nofollow">submit</a></span></td><td><span class="pagetop">${
      reader
        ? `<a id='me' href="user?id=${reader}">${reader}</a> (<span id='karma'>120</span>) | <a id='logout' href="logout?auth=${sign(reader, 0, "logout")}&amp;goto=news">logout</a>`
        : `<a href="login?goto=${encodeURIComponent(goto)}">login</a>`
    }</span></td></tr></table></td></tr><tr id="bigbox"><td>${body}</td></tr></table></center></body></html>`;

  /** The arrow, gone once you've voted; your own things show a star. */
  const arrow = (it: SiteItem, reader: string | null, goto: string) => {
    if (reader === it.by) return `<font color="#ff6600">*</font>`;
    const mine = !!reader && votesOf(reader).has(it.id);
    const auth = reader ? `&amp;auth=${sign(reader, it.id, "vote")}` : "";
    return `<center><a id='up_${it.id}'${reader ? ` class='clicky${mine ? " nosee" : ""}'` : ""} href='vote?id=${it.id}&amp;how=up${auth}&amp;goto=${encodeURIComponent(goto)}'><div class='votearrow' title='upvote'></div></a></center>`;
  };
  const unvote = (it: SiteItem, reader: string | null, goto: string) =>
    `<span id="unv_${it.id}">${
      reader && site.undo && votesOf(reader).has(it.id)
        ? ` | <a id='un_${it.id}' class='clicky' href='vote?id=${it.id}&amp;how=un&amp;auth=${sign(reader, it.id, "vote")}&amp;goto=${encodeURIComponent(goto)}'>unvote</a>`
        : ""
    }</span>`;
  const form = (it: SiteItem, reader: string | null, text = "") =>
    `<form action="comment" method="post"><input type="hidden" name="parent" value="${it.id}"><input type="hidden" name="goto" value="item?id=${it.id}"><input type="hidden" name="hmac" value="${sign(reader ?? "", it.id, "reply")}"><textarea name="text" rows="8" cols="80" wrap="virtual">${esc(text)}</textarea><br><br><input type="submit" value="${it.title ? "add comment" : "reply"}"></form>`;
  const row = (
    it: SiteItem,
    depth: number,
    reader: string | null,
    goto: string,
    fat = false,
  ) =>
    it.title
      ? `<tr class="athing submission" id="${it.id}"><td class="votelinks">${arrow(it, reader, goto)}</td><td class="title"><span class="titleline"><a href="item?id=${it.id}">${esc(it.title)}</a></span></td></tr><tr><td class="subtext"><a href="user?id=${it.by}">${it.by}</a> ${unvote(it, reader, goto)}</td></tr>`
      : `<tr class="athing${fat ? "" : " comtr"}" id="${it.id}"><td><table><tr><td class="ind" indent="${depth}"></td><td class="votelinks">${arrow(it, reader, goto)}</td><td class="default"><span class="comhead"><a href="user?id=${it.by}">${it.by}</a> ${unvote(it, reader, goto)}</span><br><div class="comment"><div class="commtext c00">${it.html ?? ""}</div><div class="reply"></div></div></td></tr></table></td></tr>`;
  const under = (
    parent: number,
    depth: number,
    reader: string | null,
    goto: string,
  ): string =>
    site.items
      .filter((i) => i.parent === parent && (!i.dead || i.by === reader))
      .map(
        (i) =>
          row(i, depth, reader, goto) + under(i.id, depth + 1, reader, goto),
      )
      .join("");
  const itemPage = (id: number, reader: string | null): string => {
    const it = site.items.find((i) => i.id === id);
    if (!it) return "No such item.";
    const goto = `item?id=${id}`;
    return page(
      reader,
      goto,
      `<table class="fatitem">${row(it, 0, reader, goto, true)}<tr><td>${it.old ? "" : form(it, reader)}</td></tr></table><table class="comment-tree">${under(id, 0, reader, goto)}</table>`,
    );
  };
  const signInPage = (note = "") =>
    `<html><body>${note}<b>Login</b><br><br><form method="post"><input type="text" name="acct"><input type="password" name="pw"><input type="submit" value="login"></form></body></html>`;

  const site: FakeHnSite = {
    votes: new Map(),
    items,
    log: [],
    refuse: null,
    confirm: false,
    undo: true,
    cookieFor: (name) => `${name}&${sign(name, 1, "session")}`,
    answer(path, { cookie, form: sent } = {}) {
      site.log.push(`${sent ? "POST" : "GET"} ${path}`);
      const [name, query = ""] = path.split("#")[0].split("?");
      const q = Object.fromEntries(
        query
          .split("&")
          .filter(Boolean)
          .map((p) => p.split("=").map(decodeURIComponent)),
      ) as Record<string, string>;
      const reader = readerIn(cookie);
      const stay = (body: string): SiteAnswer => ({
        url: `${ORIGIN}/${path}`,
        body,
      });
      const refusal = site.refuse;
      if (name === "item") return stay(itemPage(Number(q.id), reader));
      if (name === "upvoted")
        return stay(
          page(
            reader,
            path,
            reader === q.id
              ? site.items
                  .filter((i) => i.title && votesOf(reader).has(i.id))
                  .map((i) => row(i, 0, reader, path))
                  .join("")
              : "Can't display that.",
          ),
        );
      if (name === "threads")
        return stay(
          page(
            reader,
            path,
            site.items
              .filter((i) => !i.title && i.by === q.id)
              .filter((i) => !i.dead || i.by === reader)
              .sort((a, b) => b.id - a.id)
              .map((i) => row(i, 0, reader, path))
              .join(""),
          ),
        );
      if (name === "vote") {
        if (!reader) return stay(signInPage("You have to be logged in."));
        const it = site.items.find((i) => i.id === Number(q.id));
        if (refusal || !it || q.auth !== sign(reader, it.id, "vote")) {
          site.refuse = null;
          return stay(refusal ?? "Can't make that vote.");
        }
        // One that's too late to take back is ignored without a word.
        if (q.how === "up") votesOf(reader).add(it.id);
        else if (site.undo) votesOf(reader).delete(it.id);
        return stay("");
      }
      if (name === "comment" && sent) {
        const parent = site.items.find((i) => i.id === Number(sent.parent));
        if (!reader) return stay(signInPage("You have to be logged in."));
        if (refusal || !parent) {
          site.refuse = null;
          return stay(refusal ?? "No such item.");
        }
        if (site.confirm || sent.hmac !== sign(reader, parent.id, "reply")) {
          site.confirm = false;
          return {
            url: `${ORIGIN}/x?fnid=abc&fnop=commconfirm`,
            body: `<html><body>Please confirm that this is your comment by submitting it one more time.${form(parent, reader, sent.text)}</body></html>`,
          };
        }
        const made: SiteItem = {
          id: Math.max(...site.items.map((i) => i.id)) + 1,
          by: reader,
          parent: parent.id,
          html: render(sent.text),
        };
        site.items.push(made);
        opts.onReply?.(made);
        // The redirect may be followed without the cookie: as a guest.
        return {
          url: `${ORIGIN}/${sent.goto}`,
          body: itemPage(parent.id, null),
        };
      }
      return stay(signInPage());
    },
    fetchSite: async (path, { cookie, form: sent }) =>
      site.answer(path, { cookie, form: sent }),
  };
  return site;
}

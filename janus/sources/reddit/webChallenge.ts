import { decode } from "html-entities";

/**
 * Reddit's JavaScript gate on full web pages. Since Oct 2026 the first GET of
 * a www.reddit.com page from something that isn't a running browser gets an
 * 8 KB stub instead: a hidden GET form (`solution`, `js_challenge=1`,
 * `jsc_token`, `jsc_orig_r`) and an inline script that fills `solution` and
 * submits. The "work" is `(async e => e + e)("<16 hex>")`: the seed twice.
 * The form also carries every query param of the page it guards. After it's
 * answered, Reddit sets its usual cookies (loid, csrf_token, token_v2, …) and
 * serves the real page. The shared iOS cookie jar keeps them, so later pages
 * come straight through.
 *
 * `challengeAnswer` reads the stub and returns the URL a browser would
 * submit, or undefined when the page isn't the stub or its shape changed. A
 * changed shape means no web pages until this is updated, never a wrong
 * answer sent in a loop. Pure.
 */

const SEED_RE =
  /\(\s*async\s*\(?\s*(\w+)\s*\)?\s*=>\s*\1\s*\+\s*\1\s*\)\s*\(\s*"([0-9a-f]{8,64})"\s*\)/i;

const input = (html: string, name: string): string | undefined => {
  const tag = new RegExp(`<input[^>]*name="${name}"[^>]*>`, "i").exec(
    html,
  )?.[0];
  if (!tag) return undefined;
  const v = /value="([^"]*)"/i.exec(tag)?.[1];
  return v === undefined ? "" : decode(v);
};

/** Whether `html` is Reddit's JS-challenge stub rather than a page. */
export function isChallengePage(html: string): boolean {
  return /name="js_challenge"/.test(html) && /name="jsc_token"/.test(html);
}

/** The URL that answers the challenge on `html` (fetched from `pageUrl`). */
export function challengeAnswer(
  html: string,
  pageUrl: string,
): string | undefined {
  if (!isChallengePage(html)) return undefined;
  const seed = SEED_RE.exec(html)?.[2];
  const token = input(html, "jsc_token");
  if (!seed || !token) return undefined;
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return undefined;
  }
  const action = /<form[^>]*action="([^"]*)"/i.exec(html)?.[1] ?? page.pathname;
  const target = new URL(decode(action) || page.pathname, page.origin);
  // The script copies the guarded page's own query onto the form first.
  page.searchParams.forEach((v, k) => target.searchParams.set(k, v));
  target.searchParams.set("solution", seed + seed);
  target.searchParams.set("js_challenge", "1");
  target.searchParams.set("jsc_token", token);
  target.searchParams.set("jsc_orig_r", input(html, "jsc_orig_r") ?? "");
  return target.toString();
}

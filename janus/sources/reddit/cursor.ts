import type { PageCursor } from "../../core/pagination";

/**
 * One cursor grammar for every way Janus reads Reddit.
 *
 * The UI treats a cursor as opaque, but a list can now continue on a
 * different route than the one that started it (JSON hosts, web pages,
 * Reddit's app GraphQL). So each cursor says which routes can continue it:
 *  - A plain fullname (`t3_abc`, `t1_xyz`) is route-neutral. JSON's
 *    `after=` is that fullname, and the app API's feed and profile cursors
 *    are base64 of the same fullname, so a feed can switch backend
 *    mid-scroll in either direction.
 *  - `j:` is JSON-only (search), `p:` and `w:` are web pages (as before).
 *  - `g:` is an app API cursor that isn't a fullname (search offsets,
 *    identity lists, the inbox). `gqo:` and `gqs:` are the profile overview
 *    and saved lists, which merge two app API streams.
 *  - Anything else untagged is a cursor an older build made: JSON's.
 *
 * Pure. No global atob/btoa: jest-expo's environment and Hermes differ.
 */

export type CursorTag = "" | "j" | "p" | "w" | "g" | "gqo" | "gqs";
export type CursorRoute = "neutral" | "json" | "page" | "gql" | "unknown";

export interface ParsedCursor {
  /** The cursor as the UI handed it back. */
  raw: string;
  tag: CursorTag;
  route: CursorRoute;
  /** The cursor without its tag. */
  value: string;
}

export const FULLNAME = /^t[1-6]_[0-9a-z]+$/i;

const ROUTE_OF: Record<Exclude<CursorTag, "">, CursorRoute> = {
  j: "json",
  p: "page",
  w: "page",
  g: "gql",
  gqo: "gql",
  gqs: "gql",
};

// "gql:" is an early spelling of "g:", read the same way.
const TAGGED = /^(gqo|gqs|gql|g|j|p|w):/;

/**
 * `undefined` for no cursor. A number (an archive cursor, which never
 * reaches a route) parses as "unknown".
 */
export function parseCursor(
  c: PageCursor | undefined,
): ParsedCursor | undefined {
  if (c === undefined || c === null || c === "") return undefined;
  const raw = String(c);
  const m = typeof c === "string" ? TAGGED.exec(raw) : null;
  if (m) {
    const tag = (m[1] === "gql" ? "g" : m[1]) as Exclude<CursorTag, "">;
    return { raw, tag, route: ROUTE_OF[tag], value: raw.slice(m[0].length) };
  }
  return {
    raw,
    tag: "",
    route: typeof c === "string" && FULLNAME.test(raw) ? "neutral" : "unknown",
    value: raw,
  };
}

export function tagCursor(tag: Exclude<CursorTag, "">, value: string): string {
  return `${tag}:${value}`;
}

/** JSON's `after=`: a neutral, legacy or `j:` cursor's value; else undefined. */
export function jsonAfter(c: ParsedCursor | undefined): string | undefined {
  if (!c) return undefined;
  return c.route === "neutral" || c.route === "unknown" || c.tag === "j"
    ? c.value
    : undefined;
}

/**
 * The app API's `after`/`afterCursor`: base64 of a neutral fullname (a raw
 * fullname makes Reddit's backend fail rather than refuse), a `g:` cursor's
 * value as is; else undefined.
 */
export function gqlAfter(c: ParsedCursor | undefined): string | undefined {
  if (!c) return undefined;
  if (c.route === "neutral") return b64encode(c.value);
  return c.tag === "g" ? c.value : undefined;
}

/**
 * What the app API route hands the UI as the next cursor: undefined at the
 * end of the list (no endCursor, `hasNextPage` false, or no items left after
 * skipping empty pages); the fullname when the endCursor is base64 of one,
 * so JSON can continue it; else `g:` + the endCursor.
 */
export function gqlNextCursor(
  endCursor: string | null | undefined,
  opts: { hasNextPage?: boolean | null; itemCount?: number } = {},
): string | undefined {
  if (!endCursor || opts.hasNextPage === false || opts.itemCount === 0)
    return undefined;
  const decoded = b64decode(endCursor);
  return decoded && FULLNAME.test(decoded)
    ? decoded
    : tagCursor("g", endCursor);
}

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64, padded like btoa. ASCII in (cursors are ASCII). */
export function b64encode(ascii: string): string {
  let out = "";
  for (let i = 0; i < ascii.length; i += 3) {
    const a = ascii.charCodeAt(i);
    const b = i + 1 < ascii.length ? ascii.charCodeAt(i + 1) : NaN;
    const c = i + 2 < ascii.length ? ascii.charCodeAt(i + 2) : NaN;
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    out += Number.isNaN(b) ? "=" : ALPHABET[(n >> 6) & 63];
    out += Number.isNaN(c) ? "=" : ALPHABET[n & 63];
  }
  return out;
}

/**
 * Standard base64 back to ASCII. Missing padding is fine (Reddit leaves it
 * off when the length allows). Undefined for anything that isn't base64 or
 * doesn't decode to ASCII.
 */
export function b64decode(b64: string): string | undefined {
  const s = b64.replace(/=+$/, "");
  if (s.length % 4 === 1 || !/^[A-Za-z0-9+/]*$/.test(s)) return undefined;
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const ch of s) {
    acc = (acc << 6) | ALPHABET.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const code = (acc >> bits) & 0xff;
      if (code > 0x7f) return undefined;
      out += String.fromCharCode(code);
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

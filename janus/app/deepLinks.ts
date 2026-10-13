/**
 * Parse an incoming share URL (Reddit or Lemmy) into a navigable target. Pure
 * and source-aware so the shell can route a link tapped in another app — or the
 * app's own "open in Janus" — to the right screen across both networks.
 */

export type DeepLinkTarget =
  | { kind: "community"; source: "reddit"; name: string }
  | {
      kind: "community";
      source: "lemmy";
      instance: string;
      name: string;
      handle: string;
    }
  | { kind: "post"; source: "reddit"; postId: string; community?: string }
  | { kind: "post"; source: "lemmy"; instance: string; postId: string }
  | { kind: "user"; source: "reddit"; name: string }
  | { kind: "user"; source: "lemmy"; instance: string; name: string };

const REDDIT_HOSTS = /(^|\.)reddit\.com$/i;

function splitUrl(raw: string): { host: string; segments: string[] } | null {
  const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(raw.trim());
  if (!m) return null;
  const host = m[1].toLowerCase();
  const path = m[2] ?? "";
  const segments = path.split("/").filter(Boolean);
  return { host, segments };
}

export function parseShareUrl(raw: string): DeepLinkTarget | null {
  const parsed = splitUrl(raw);
  if (!parsed) return null;
  const { host, segments } = parsed;

  if (REDDIT_HOSTS.test(host)) {
    // /r/{sub}/comments/{id}/...  ·  /r/{sub}  ·  /u|user/{name}
    if (segments[0] === "r" && segments[1]) {
      const sub = segments[1];
      if (segments[2] === "comments" && segments[3]) {
        return {
          kind: "post",
          source: "reddit",
          postId: segments[3],
          community: sub,
        };
      }
      return { kind: "community", source: "reddit", name: sub };
    }
    if ((segments[0] === "u" || segments[0] === "user") && segments[1]) {
      return { kind: "user", source: "reddit", name: segments[1] };
    }
    return null;
  }

  // Otherwise treat the host as a Lemmy instance.
  if (segments[0] === "c" && segments[1]) {
    // community may be bare ("tech") or qualified ("tech@other.world").
    const [name, qualified] = segments[1].split("@");
    const instance = qualified || host;
    const handle = qualified ? `${name}@${qualified}` : name;
    return { kind: "community", source: "lemmy", instance, name, handle };
  }
  if (segments[0] === "post" && segments[1]) {
    return {
      kind: "post",
      source: "lemmy",
      instance: host,
      postId: segments[1],
    };
  }
  if (segments[0] === "u" && segments[1]) {
    const [name, qualified] = segments[1].split("@");
    return {
      kind: "user",
      source: "lemmy",
      instance: qualified || host,
      name,
    };
  }
  return null;
}

// --- janus:// app links -------------------------------------------------------

/**
 * Where a `janus://` URL points. These come from home-screen quick actions
 * (plugins/SceneDelegate.swift turns a tap into one), notification taps, the
 * share extension's hand-off (`janus://expo-sharing`) and Shortcuts' "Open
 * URL" action — so `xcrun simctl openurl <udid> janus://inbox` exercises
 * the same route a quick action takes.
 */
export type AppLinkTarget =
  | { kind: "compose"; url?: string; text?: string; title?: string }
  | { kind: "inbox" }
  | { kind: "messages" }
  | { kind: "search"; query?: string }
  | { kind: "plane"; pack: boolean }
  | { kind: "notificationSettings" }
  /** The share extension saved a payload; read it via expo-sharing. */
  | { kind: "shared" }
  /** A Reddit/Lemmy web link to open in Janus. */
  | { kind: "web"; url: string }
  /** A tapped inbox notification. */
  | {
      kind: "notification";
      accountId?: string;
      notificationId?: string;
      postId?: string;
      commentId?: string;
      /** DM correspondent (opens the conversation). */
      correspondentId?: string;
      handle?: string;
    };

function parseQuery(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const k = eq < 0 ? part : part.slice(0, eq);
    const v = eq < 0 ? "" : part.slice(eq + 1);
    try {
      out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "));
    } catch {
      /* malformed escape: skip the pair */
    }
  }
  return out;
}

export function buildQuery(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`)
    .join("&");
}

/** Base64 → string (Hermes and node both ship atob), for the LiveContainer wrapper. */
function decodeBase64(b64: string): string | null {
  const decode = (globalThis as { atob?: (s: string) => string }).atob;
  if (!decode) return null;
  try {
    return decode(b64.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return null;
  }
}

/**
 * LiveContainer launches a guest through `livecontainer://open-url?url=<base64
 * of the real URL>` (secondary installs use livecontainer2://…). It unwraps
 * that itself before the guest sees it, but accept the wrapper defensively.
 */
export function unwrapLiveContainerUrl(raw: string): string {
  const m = /^livecontainer\d*:\/\/open-url\?(.*)$/i.exec(raw.trim());
  if (!m) return raw;
  const inner = parseQuery(m[1]).url;
  const decoded = inner ? decodeBase64(inner) : null;
  return decoded ?? raw;
}

/** Parse a `janus://` URL. Null for anything else (http links, OAuth, …). */
export function parseAppUrl(raw: string): AppLinkTarget | null {
  const url = unwrapLiveContainerUrl(raw);
  const m = /^janus:\/\/([^?#]*)(?:\?([^#]*))?/i.exec(url.trim());
  if (!m) return null;
  const path = m[1].split("/").filter(Boolean);
  const q = parseQuery(m[2] ?? "");
  const [head, sub] = [path[0]?.toLowerCase(), path[1]?.toLowerCase()];
  switch (head) {
    case "compose":
      return {
        kind: "compose",
        ...(q.url ? { url: q.url } : null),
        ...(q.text ? { text: q.text } : null),
        ...(q.title ? { title: q.title } : null),
      };
    case "inbox":
      if (sub === "open")
        return {
          kind: "notification",
          accountId: q.account || undefined,
          notificationId: q.id || undefined,
          postId: q.post || undefined,
          commentId: q.comment || undefined,
          correspondentId: q.dm || undefined,
          handle: q.handle || undefined,
        };
      return { kind: "inbox" };
    case "messages":
      return { kind: "messages" };
    case "search":
      return { kind: "search", ...(q.q ? { query: q.q } : null) };
    case "plane":
      return { kind: "plane", pack: q.pack === "1" || sub === "pack" };
    case "settings":
      return sub === "notifications" ? { kind: "notificationSettings" } : null;
    case "expo-sharing":
      return { kind: "shared" };
    case "open":
      return q.url && /^https?:\/\//i.test(q.url)
        ? { kind: "web", url: q.url }
        : null;
    case "shortcut": {
      // Quick actions without a url in their userInfo (see SceneDelegate).
      const type = (path[1] ?? "").split(".").pop()?.toLowerCase();
      if (type === "compose") return { kind: "compose" };
      if (type === "inbox") return { kind: "inbox" };
      if (type === "search") return { kind: "search" };
      if (type === "plane") return { kind: "plane", pack: true };
      return null;
    }
    default:
      return null;
  }
}

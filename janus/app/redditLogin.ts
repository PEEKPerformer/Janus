import { isRedditUrl } from "./redditBrowser";

/**
 * What the Reddit sign-in WebView runs and hears (ui/components/
 * RedditLoginModal.tsx). No React here, so it's testable in node.
 *
 * Two jobs:
 *  - Say who signed in. The page has the session, reddit.com's own origin
 *    and a real browser's network stack, so it can ask when Reddit turns the
 *    app's own request away.
 *  - Carry "Sign in with Apple / Google". Both open a popup and wait for it
 *    to postMessage back to `window.opener`. A WKWebView has no popups, so
 *    the page gets a stand-in window, the popup's URL opens in a second
 *    WebView over it, and the messages are relayed (after Hydra's Apple
 *    shim, components/Modals/Login.tsx).
 */

export const LOGIN_URL =
  "https://www.reddit.com/login/?dest=https%3A%2F%2Fwww.reddit.com%2F";

/** Sign-in providers whose popup the page may open. */
export const POPUP_ORIGINS = [
  "https://appleid.apple.com",
  "https://accounts.google.com",
] as const;

export type LoginMessage =
  | { type: "identity"; username?: string; accountId?: string }
  | { type: "popupOpen"; url: string }
  | { type: "popupClose" }
  | { type: "popupMessage"; data: unknown };

const POST = `const post = (m) => { try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} };`;

/** Before the login page's own scripts: a stand-in for provider popups. */
export const POPUP_SHIM = `
(() => {
  if (window.__janusPopup) return;
  ${POST}
  const origins = ${JSON.stringify(POPUP_ORIGINS)};
  const nativeOpen = window.open;
  let popup = null, origin = "";
  window.open = function (url, ...rest) {
    const href = url == null ? "" : String(url);
    const from = origins.find((o) => href.startsWith(o + "/"));
    if (!from) return nativeOpen.call(window, url, ...rest);
    origin = from;
    popup = {
      closed: false,
      focus() {}, blur() {},
      postMessage() {},
      close() {
        if (this.closed) return;
        this.closed = true;
        post({ type: "popupClose" });
      },
    };
    post({ type: "popupOpen", url: href });
    return popup;
  };
  window.__janusPopup = {
    message: (data) => window.dispatchEvent(
      new MessageEvent("message", { data, origin, source: null })),
    closed: () => { if (popup) popup.closed = true; },
  };
})();
true;`;

/** In the popup's WebView: an opener whose postMessage reaches the app. */
export const OPENER_SHIM = `
(() => {
  ${POST}
  const opener = { closed: false, postMessage: (data) => post({ type: "popupMessage", data }) };
  try {
    Object.defineProperty(window, "opener", { configurable: true, get: () => opener });
  } catch (e) {}
  window.close = () => post({ type: "popupClose" });
})();
true;`;

/** Hand the popup's message to the login page. */
export const relayToPage = (data: unknown): string =>
  `window.__janusPopup && window.__janusPopup.message(${JSON.stringify(data) ?? "null"}); true;`;

/** The user closed the popup: providers poll \`popup.closed\` to notice. */
export const POPUP_CLOSED = `window.__janusPopup && window.__janusPopup.closed(); true;`;

/**
 * Ask the signed-in page who it is, the cheapest way first: its own JSON,
 * then what the page's markup says, then where /user/me leads. Runs once
 * per document, and posts an answer without a name when none of them knows.
 */
export const IDENTITY_SCRIPT = `
(() => {
  if (!/(^|\\.)reddit\\.com$/.test(location.hostname) || window.__janusIdentity) return;
  window.__janusIdentity = true;
  ${POST}
  const name = (s) => typeof s === "string" && /^[\\w-]{2,30}$/.test(s) && s.toLowerCase() !== "me" ? s : undefined;
  const get = (path) => fetch(path, { credentials: "include", cache: "no-store" });
  (async () => {
    let username, accountId;
    try {
      const r = await get("/user/me/about.json?raw_json=1");
      const d = r.ok ? (await r.json()).data : null;
      if (d && (d.inbox_count !== undefined || d.has_mail !== undefined || d.modhash)) {
        username = name(d.name);
        if (username && typeof d.id === "string") accountId = "t2_" + d.id.replace(/^t2_/, "");
      }
    } catch (e) {}
    if (!username) try {
      const el = document.querySelector("rs-current-user[display-name]");
      if (el) {
        username = name(el.getAttribute("display-name"));
        const id = el.getAttribute("id") || "";
        if (username && id.startsWith("t2_")) accountId = id;
      }
    } catch (e) {}
    if (!username) try {
      const r = await get("/user/me/");
      const m = /\\/(?:user|u)\\/([\\w-]+)/.exec(new URL(r.url).pathname);
      username = name(m && m[1]);
    } catch (e) {}
    post({ type: "identity", username, accountId });
  })();
})();
true;`;

/**
 * A message from one of the sign-in WebViews, or null for anything else
 * (reddit.com and the providers post their own). `from` is the page's URL:
 * only reddit.com may say who signed in or open a popup, and only at a
 * provider's own address.
 */
export function parseLoginMessage(
  raw: string,
  from: string,
): LoginMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  switch (m.type) {
    case "identity":
      return isRedditUrl(from)
        ? {
            type: "identity",
            username: str(m.username),
            accountId: str(m.accountId),
          }
        : null;
    case "popupOpen": {
      const url = str(m.url);
      return url &&
        isRedditUrl(from) &&
        POPUP_ORIGINS.some((o) => url.startsWith(`${o}/`))
        ? { type: "popupOpen", url }
        : null;
    }
    case "popupClose":
      return { type: "popupClose" };
    case "popupMessage":
      return { type: "popupMessage", data: m.data };
    default:
      return null;
  }
}

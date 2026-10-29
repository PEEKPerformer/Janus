import {
  ForbiddenError,
  JanusError,
  NotAuthenticatedError,
} from "../core/errors";
import { isChallengePage } from "../sources/reddit/webChallenge";

/**
 * The browser engine: a WKWebView sitting on www.reddit.com in the user's own
 * web session, through which the app makes same-origin requests exactly as
 * reddit.com's own page does. Same TLS stack, same cookies, same Origin /
 * Referer / Sec-Fetch-* headers, same JS engine. It is the last-resort Reddit
 * transport (if Reddit starts refusing non-browser clients) and the way to do
 * web-app writes (shreddit GraphQL, svc form posts) with browser semantics.
 *
 * This module is the queue and the bridge. It has no React in it: the host
 * component (ui/RedditBrowserHost.tsx) registers a {@link BrowserHost} that
 * loads a page, evaluates JS in it and tears it down, and feeds the page's
 * messages and load events back in. Tests register a fake one.
 *
 * How a request runs:
 *  1. The first request asks the host to load the origin's home page (a tiny
 *     same-origin document, {@link BROWSER_HOME}). The bridge script reports
 *     what the page turned out to be: the home page (ready), Reddit's JS
 *     challenge stub (wait: the page's own script answers it, it's a real
 *     browser), a reCAPTCHA / "prove your humanity" wall (`challenge`) or a
 *     login page (`signedOut`). The last two fail every request fast, with a
 *     typed error, until a cooldown passes or {@link resetBrowser}.
 *  2. Requests run inside the page as `fetch(url, { credentials: "include" })`,
 *     at most {@link BrowserEngineOptions.maxConcurrency} at a time, each with
 *     its own timeout. The text comes back in chunks over postMessage and is
 *     reassembled here.
 *  3. A response that is itself the JS-challenge stub sends the page to that
 *     URL as a real navigation (where Reddit's script answers it and sets its
 *     cookies), back home, and retries the request once.
 *  4. After {@link BrowserEngineOptions.idleUnloadMs} without requests the page
 *     is unloaded to give the memory back. The next request loads it again.
 */

// --- Origins ---------------------------------------------------------------

/** The origins the engine can sit on. Requests must be same-origin. */
export const BROWSER_ORIGINS = [
  "https://www.reddit.com",
  "https://old.reddit.com",
] as const;
export type BrowserOrigin = (typeof BROWSER_ORIGINS)[number];

/**
 * The document the page sits on for each origin: robots.txt. It's ~0.5 KB of
 * text/plain on www (27 bytes on old), always 200, with no scripts, no
 * redirects, no media and no cookies of its own to set, so the page costs
 * next to nothing to keep. What matters is that it gives the page a
 * https://www.reddit.com origin, so every `fetch` the bridge makes is
 * same-origin and carries the session cookies and the headers Reddit's own
 * front end sends. Real pages (even the svc/shreddit partials) now answer an
 * unknown browser with the full ~300 KB shreddit app.
 */
export const BROWSER_HOME: Record<BrowserOrigin, string> = {
  "https://www.reddit.com": "https://www.reddit.com/robots.txt",
  "https://old.reddit.com": "https://old.reddit.com/robots.txt",
};

/** Hosts a top-frame navigation may land on (Reddit's own web hosts). */
const REDDIT_HOST_RE = /^(?:[a-z0-9-]+\.)*reddit\.com$/;

/** `https://host` of an absolute https URL (lowercased), else undefined. */
export function originOf(url: string): string | undefined {
  const m = /^https:\/\/([^/?#@]+)(?:[/?#]|$)/i.exec(url);
  return m ? `https://${m[1].toLowerCase()}` : undefined;
}

/** Whether `url` is an https page on a Reddit web host. */
export function isRedditUrl(url: string): boolean {
  const o = originOf(url);
  return !!o && REDDIT_HOST_RE.test(o.slice("https://".length));
}

const pathOf = (url: string): string =>
  url.replace(/^https?:\/\/[^/?#]*/i, "").split(/[?#]/)[0] || "/";

// --- Typed errors ----------------------------------------------------------

export type BrowserFailure =
  /** No host mounted, the page wouldn't load, or it crashed mid-request. */
  | "unavailable"
  /** The request didn't come back within its timeout. */
  | "timeout"
  /** Reddit put up a reCAPTCHA / "prove your humanity" wall. */
  | "challenge"
  /** Reddit sent the page (or a request) to its login page. */
  | "signedOut"
  /** The response text is over the cap. */
  | "tooLarge"
  /** The in-page fetch itself rejected (connectivity, CORS, abort). */
  | "fetchFailed"
  /** Reddit's JS challenge came back again after the page answered it. */
  | "jsChallenge"
  /** Not a same-origin Reddit URL / unsupported method. */
  | "badUrl";

const BROWSER_ERROR = Symbol.for("janus.redditBrowser.error");

/** Every engine failure that isn't a challenge or a sign-out. */
export class BrowserEngineError extends JanusError {
  readonly reason: BrowserFailure;
  readonly [BROWSER_ERROR] = true;
  constructor(reason: BrowserFailure, message: string) {
    super("NETWORK", message);
    this.reason = reason;
  }
}

/** Reddit wants a human (reCAPTCHA). A ForbiddenError, so callers' 403 paths apply. */
export class BrowserChallengeError extends ForbiddenError {
  readonly reason = "challenge" as const;
  readonly [BROWSER_ERROR] = true;
  constructor(
    message = "Reddit wants to check this browser is a person. Open Reddit to continue.",
  ) {
    super(message);
  }
}

/** Reddit's web session isn't signed in. A NotAuthenticatedError. */
export class BrowserSignedOutError extends NotAuthenticatedError {
  readonly reason = "signedOut" as const;
  readonly [BROWSER_ERROR] = true;
  constructor(message = "Reddit's web session isn't signed in.") {
    super(message);
  }
}

export type BrowserError =
  | BrowserEngineError
  | BrowserChallengeError
  | BrowserSignedOutError;

/** The engine failure reason behind `e`, if it is one. */
export function browserFailure(e: unknown): BrowserFailure | undefined {
  return e && typeof e === "object" && BROWSER_ERROR in e
    ? (e as BrowserError).reason
    : undefined;
}

// --- Page / response classification (pure) ---------------------------------

/** What the bridge reports about each document it lands in. */
export interface PageReport {
  href: string;
  title?: string;
  /** The start of the body text (≤ 2 KB). */
  text?: string;
  /** The document has the JS-challenge form (js_challenge + jsc_token). */
  jsChallenge?: boolean;
  /** The document has a reCAPTCHA widget/script/iframe. */
  recaptcha?: boolean;
}

export type PageKind = "ok" | "jsChallenge" | "captcha" | "login";

const HUMAN_CHECK_RE =
  /prove (that )?you('| a)re (a )?human|prove your humanity|verify (that )?you('| a)re (a )?human|are you a robot|human verification/i;
const LOGIN_PATH_RE = /^\/(login|register|account\/(login|register))(\/|$)/i;

/** Whether a URL is Reddit's login page (where a signed-out request lands). */
export function isLoginUrl(url: string): boolean {
  const o = originOf(url);
  if (!o || !isRedditUrl(url)) return false;
  if (o === "https://accounts.reddit.com") return true;
  return LOGIN_PATH_RE.test(pathOf(url));
}

/** What kind of document the page landed on. Pure. */
export function classifyPage(p: PageReport): PageKind {
  if (p.jsChallenge) return "jsChallenge";
  if (p.recaptcha || HUMAN_CHECK_RE.test(`${p.title ?? ""}\n${p.text ?? ""}`))
    return "captcha";
  if (isLoginUrl(p.href)) return "login";
  return "ok";
}

export type ResponseKind = "ok" | "jsChallenge" | "captcha" | "login";

/**
 * What a fetched response is. Pure. A human-check page is small; a real
 * shreddit page can mention reCAPTCHA (its login modal) without being one, so
 * only a short body with the human-check wording counts.
 */
export function classifyResponse(res: {
  url: string;
  text: string;
}): ResponseKind {
  if (isLoginUrl(res.url)) return "login";
  if (res.text.length < 200_000 && isChallengePage(res.text))
    return "jsChallenge";
  if (res.text.length < 100_000 && HUMAN_CHECK_RE.test(res.text))
    return "captcha";
  return "ok";
}

// --- The page-side bridge --------------------------------------------------

/** Every bridge message starts with this; anything else is ignored. */
export const BRIDGE_PREFIX = "janus-browser:";

/**
 * The script the host injects into every document (before content and at
 * document end; it installs once per document). It:
 *  - neuters alert/confirm/prompt/print (react-native-webview turns alert()
 *    into a native UIAlertController, which must never pop from a hidden page),
 *  - reports the document once it's parsed ({@link PageReport}),
 *  - runs requests: `fetch` with the page's credentials, the text sent back in
 *    chunks; reads the csrf_token cookie; aborts on request.
 * It posts through `window.ReactNativeWebView` and falls back to the raw
 * WebKit message handler (present in documents where user scripts didn't run).
 */
export const BRIDGE_SCRIPT = `(function () {
  if (window.__janusBrowser) { window.__janusBrowser.report(); return; }
  var P = ${JSON.stringify(BRIDGE_PREFIX)};
  var ctl = {};
  var reported = false;
  try {
    window.alert = function () {};
    window.confirm = function () { return false; };
    window.prompt = function () { return null; };
    window.print = function () {};
  } catch (e) {}
  function send(o) {
    var s = P + JSON.stringify(o);
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(s);
      } else if (window.webkit && window.webkit.messageHandlers &&
                 window.webkit.messageHandlers.ReactNativeWebView) {
        window.webkit.messageHandlers.ReactNativeWebView.postMessage(s);
      }
    } catch (e) {}
  }
  function cookie(name) {
    var parts = (document.cookie || "").split(/;\\s*/);
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf("=");
      if (eq > 0 && parts[i].slice(0, eq) === name) {
        try { return decodeURIComponent(parts[i].slice(eq + 1)); }
        catch (e) { return parts[i].slice(eq + 1); }
      }
    }
    return undefined;
  }
  function embeddedCsrf() {
    var el = document.querySelector("[csrf-token], [data-csrf-token], meta[name='csrf-token']");
    if (!el) return undefined;
    return el.getAttribute("csrf-token") || el.getAttribute("data-csrf-token") ||
      el.getAttribute("content") || undefined;
  }
  function report() {
    if (reported || document.readyState === "loading") return;
    reported = true;
    var body = document.body;
    send({
      t: "page",
      href: String(location.href),
      title: String(document.title || ""),
      text: body ? String(body.innerText || body.textContent || "").slice(0, 2048) : "",
      jsChallenge: !!(document.querySelector("input[name='js_challenge']") &&
        document.querySelector("input[name='jsc_token']")),
      recaptcha: !!document.querySelector(
        ".g-recaptcha, [data-sitekey], iframe[src*='recaptcha'], script[src*='recaptcha']")
    });
  }
  function respond(q, r, text) {
    if (text.length > q.max) {
      send({ t: "err", id: q.id, reason: "tooLarge", message: "Response is " + text.length + " characters" });
      return;
    }
    var n = Math.max(1, Math.ceil(text.length / q.chunk));
    for (var i = 0; i < n; i++) {
      send({ t: "res", id: q.id, i: i, n: n, status: r.status, url: String(r.url || q.url),
        type: r.headers.get("content-type") || "",
        d: text.slice(i * q.chunk, (i + 1) * q.chunk) });
    }
  }
  function run(q) {
    if (q.kind === "abort") {
      if (ctl[q.target]) { try { ctl[q.target].abort(); } catch (e) {} delete ctl[q.target]; }
      return;
    }
    if (q.kind === "csrf") {
      var have = cookie("csrf_token");
      if (have) { send({ t: "val", id: q.id, v: have }); return; }
      fetch(q.url, { method: "HEAD", credentials: "include", cache: "no-store" })
        .catch(function () {})
        .then(function () {
          send({ t: "val", id: q.id, v: cookie("csrf_token") || embeddedCsrf() || null });
        });
      return;
    }
    var c = typeof AbortController === "function" ? new AbortController() : null;
    if (c) ctl[q.id] = c;
    var init = { method: q.method, credentials: "include", redirect: "follow", cache: "no-store" };
    if (q.headers) init.headers = q.headers;
    if (q.body != null) init.body = q.body;
    if (c) init.signal = c.signal;
    fetch(q.url, init).then(function (r) {
      return r.text().then(function (text) { delete ctl[q.id]; respond(q, r, text); });
    }).catch(function (e) {
      delete ctl[q.id];
      send({ t: "err", id: q.id, reason: "fetchFailed", message: String((e && e.message) || e) });
    });
  }
  window.__janusBrowser = { run: run, report: report };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", report);
  } else {
    report();
  }
})();
true;`;

/** The JS that runs one bridge command (installs the bridge first if needed). */
export function commandScript(cmd: Record<string, unknown>): string {
  return (
    `(function(){if(!window.__janusBrowser){${BRIDGE_SCRIPT}}` +
    `window.__janusBrowser.run(${JSON.stringify(cmd)});})();true;`
  );
}

// --- The engine ------------------------------------------------------------

/** What the host component provides. */
export interface BrowserHost {
  /** (Re)load `url` as the page's top-level document. */
  load(url: string): void;
  /** Evaluate `js` in the page's main frame. Throws when there's no page. */
  inject(js: string): void;
  /** Tear the page down (frees the WKWebView and its memory). */
  unload(): void;
}

/** Load events the host forwards (top frame only). */
export type BrowserHostEvent =
  | { kind: "loadStart"; url: string }
  | { kind: "loadError"; code?: number; description?: string; url?: string }
  | { kind: "httpError"; status: number; url?: string }
  | { kind: "terminated" };

export type BrowserState =
  /** No page loaded (never used, or unloaded after idling). */
  | "idle"
  /** Loading the page (including while it answers Reddit's JS challenge). */
  | "loading"
  /** On the home page, serving requests. */
  | "ready"
  /** Reddit wants a human (reCAPTCHA). Requests fail fast. */
  | "challenge"
  /** The web session is signed out. Requests fail fast. */
  | "signedOut"
  /** The page wouldn't load or kept failing. Requests fail fast for a bit. */
  | "error";

export interface BrowserResponse {
  status: number;
  text: string;
  /** The final URL, after redirects. */
  url: string;
  contentType?: string;
}

export interface BrowserFetchInit {
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface BrowserDiagnostics {
  state: BrowserState;
  lastError?: string;
  /** Requests answered (any HTTP status). */
  served: number;
  /** Requests that failed with an engine error. */
  failed: number;
  /** The page is on www.reddit.com right now. */
  onWww: boolean;
  pageUrl?: string;
  queued: number;
  inFlight: number;
  /** Seconds until a challenge / signedOut / error state stops failing fast. */
  blockedForSeconds: number;
  hostMounted: boolean;
}

export interface BrowserEngineOptions {
  /** Requests in flight at once (default 2). */
  maxConcurrency: number;
  /** Per-request timeout unless the call gives one (default 20 s). */
  requestTimeoutMs: number;
  /** How long a page load (incl. answering the JS challenge) may take. */
  pageLoadTimeoutMs: number;
  /** Unload the page after this long without requests (default 3 min). */
  idleUnloadMs: number;
  /** Largest response text accepted, in UTF-16 code units (default 4 Mi). */
  maxTextChars: number;
  /** postMessage chunk size, in code units (default 256 Ki). */
  chunkChars: number;
  /** How long challenge / signedOut fail fast before the page is retried. */
  blockCooldownMs: number;
  /** How long a load failure fails fast before the page is retried. */
  errorCooldownMs: number;
  /** Consecutive timeouts after which the page is reloaded. */
  reloadAfterTimeouts: number;
  now: () => number;
}

export const DEFAULT_BROWSER_OPTIONS: BrowserEngineOptions = {
  maxConcurrency: 2,
  requestTimeoutMs: 20_000,
  pageLoadTimeoutMs: 25_000,
  idleUnloadMs: 3 * 60_000,
  maxTextChars: 4 * 1024 * 1024,
  // react-native-webview has no documented cap on iOS (WKScriptMessage ->
  // Fabric event -> JS), but each message is copied a few times on the way;
  // 256 Ki keeps every hop small. A 4 Mi page is 16 messages.
  chunkChars: 256 * 1024,
  blockCooldownMs: 5 * 60_000,
  errorCooldownMs: 30_000,
  reloadAfterTimeouts: 3,
  now: () => Date.now(),
};

/**
 * Where the csrf_token cookie comes from when the page doesn't have one yet:
 * a HEAD of a small shreddit partial makes Reddit set it (robots.txt and the
 * front page's HEAD don't).
 */
const CSRF_SEED_PATH = "/svc/shreddit/community-hover-card/reddit";

/** Web-process crashes in a row (without reaching ready) before giving up. */
const MAX_CRASHES_IN_ROW = 3;

/** Load-error codes that are a navigation being replaced, not a failure. */
const BENIGN_LOAD_ERRORS = new Set([
  -999, // NSURLErrorCancelled: a new navigation replaced this one
  102, // WebKitErrorFrameLoadInterruptedByPolicyChange: we blocked it
]);

interface Pending {
  kind: "fetch" | "csrf";
  url: string;
  origin: BrowserOrigin;
  method: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  timeoutMs: number;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  /** The current attempt's id (a new one each dispatch). */
  id?: string;
  timer?: ReturnType<typeof setTimeout>;
  chunks?: string[];
  got?: number;
  /** Already sent the page through Reddit's JS challenge for this one. */
  challengeRetried?: boolean;
}

export type BrowserStateListener = (
  state: BrowserState,
  diagnostics: BrowserDiagnostics,
) => void;

export class RedditBrowserEngine {
  private readonly opts: BrowserEngineOptions;
  private host?: BrowserHost;
  private state: BrowserState = "idle";
  /** The origin the page is on, or is loading. */
  private pageOrigin?: BrowserOrigin;
  private pageUrl?: string;
  private readonly queue: Pending[] = [];
  private readonly inflight = new Map<string, Pending>();
  private readonly listeners = new Set<BrowserStateListener>();
  private seq = 0;
  private served = 0;
  private failed = 0;
  private lastError?: string;
  private blockedUntil = 0;
  private loadTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  /** A top-frame HTTP error seen during the current load. */
  private loadHttpStatus?: number;
  /** A JS-challenged URL the page has to visit before more requests. */
  private solveUrl?: string;
  /** The current load is a visit to {@link solveUrl}. */
  private solving = false;
  private timeoutsInRow = 0;
  /** Web-process crashes since the page was last ready. */
  private crashesInRow = 0;
  private needsReload = false;

  constructor(options: Partial<BrowserEngineOptions> = {}) {
    this.opts = { ...DEFAULT_BROWSER_OPTIONS, ...options };
  }

  // --- Host seam -----------------------------------------------------------

  /** The host component registers itself; returns the unregister. */
  registerHost(host: BrowserHost): () => void {
    this.host = host;
    this.pump();
    return () => {
      if (this.host !== host) return;
      this.host = undefined;
      this.clearTimers();
      this.failAll(
        () =>
          new BrowserEngineError("unavailable", "The browser engine closed."),
      );
      this.pageOrigin = undefined;
      this.pageUrl = undefined;
      this.setState("idle");
    };
  }

  /** A message the page posted (onMessage). `frameUrl`: the posting frame. */
  receiveMessage(data: string, frameUrl?: string): void {
    if (typeof data !== "string" || !data.startsWith(BRIDGE_PREFIX)) return;
    // Only Reddit's own frames can talk to the bridge (an ad or a reCAPTCHA
    // iframe can reach the WebKit message handler too).
    if (frameUrl && !isRedditUrl(frameUrl)) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data.slice(BRIDGE_PREFIX.length));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    switch (msg.t) {
      case "page":
        this.onPage(msg as unknown as PageReport);
        break;
      case "res":
        this.onChunk(msg);
        break;
      case "val":
        this.onValue(msg);
        break;
      case "err":
        this.onFetchError(msg);
        break;
    }
  }

  /** A top-frame load event (onLoadStart / onError / onHttpError / crash). */
  hostEvent(e: BrowserHostEvent): void {
    switch (e.kind) {
      case "loadStart":
        this.pageUrl = e.url;
        // A new top-level document: an HTTP error seen for the last one
        // (say, a 403 challenge stub that then submitted) no longer applies.
        this.loadHttpStatus = undefined;
        if (this.state === "ready") {
          // The page is navigating on its own: in-page fetches die with it.
          this.orphanInflight("The page navigated away mid-request.");
          this.beginLoadWait();
        }
        break;
      case "httpError":
        if (this.state === "loading") this.loadHttpStatus = e.status;
        break;
      case "loadError":
        if (e.code !== undefined && BENIGN_LOAD_ERRORS.has(e.code)) return;
        if (this.state === "loading" || this.state === "ready") {
          this.fail(
            `Page failed to load: ${e.description ?? `error ${e.code ?? "?"}`}`,
          );
        }
        break;
      case "terminated":
        this.lastError = "The page's web process ended.";
        this.orphanInflight(this.lastError);
        if (this.state === "loading" || this.state === "ready") {
          if (++this.crashesInRow >= MAX_CRASHES_IN_ROW) {
            this.crashesInRow = 0;
            this.fail("The page's web process keeps ending.");
          } else if (this.queue.length > 0) {
            this.solving = false;
            this.startLoad(BROWSER_HOME[this.pageOrigin ?? BROWSER_ORIGINS[0]]);
          } else {
            this.unload();
          }
        }
        break;
    }
  }

  // --- Public API ----------------------------------------------------------

  fetch(url: string, init: BrowserFetchInit = {}): Promise<BrowserResponse> {
    const method = init.method ?? "GET";
    const abs = url.startsWith("/") ? `${BROWSER_ORIGINS[0]}${url}` : url;
    const origin = originOf(abs) as BrowserOrigin | undefined;
    if (!origin || !BROWSER_ORIGINS.includes(origin)) {
      return Promise.reject(
        new BrowserEngineError(
          "badUrl",
          `Not a same-origin Reddit URL: ${url.slice(0, 120)}`,
        ),
      );
    }
    if (method !== "GET" && method !== "POST") {
      return Promise.reject(
        new BrowserEngineError("badUrl", `Unsupported method ${method}`),
      );
    }
    return this.enqueue<BrowserResponse>({
      kind: "fetch",
      url: abs,
      origin,
      method,
      body: method === "POST" ? init.body : undefined,
      headers: init.headers,
      timeoutMs: init.timeoutMs ?? this.opts.requestTimeoutMs,
    });
  }

  /** The page's csrf_token (cookie, else seeded by a HEAD, else embedded). */
  async csrfToken(
    origin: BrowserOrigin = BROWSER_ORIGINS[0],
  ): Promise<string | undefined> {
    const v = await this.enqueue<string | null>({
      kind: "csrf",
      url: `${origin}${CSRF_SEED_PATH}`,
      origin,
      method: "GET",
      timeoutMs: this.opts.requestTimeoutMs,
    });
    return typeof v === "string" && v ? v : undefined;
  }

  isReady(): boolean {
    return this.state === "ready";
  }

  getState(): BrowserState {
    return this.state;
  }

  onState(listener: BrowserStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  diagnostics(): BrowserDiagnostics {
    return {
      state: this.state,
      lastError: this.lastError,
      served: this.served,
      failed: this.failed,
      onWww:
        this.state === "ready" &&
        !!this.pageUrl &&
        originOf(this.pageUrl) === "https://www.reddit.com",
      pageUrl: this.pageUrl,
      queued: this.queue.length,
      inFlight: this.inflight.size,
      blockedForSeconds: Math.max(
        0,
        Math.ceil((this.blockedUntil - this.opts.now()) / 1000),
      ),
      hostMounted: !!this.host,
    };
  }

  /**
   * Forget a challenge / signedOut / error state and drop the page (e.g.
   * after the user signs in or switches account). The next request reloads.
   */
  reset(): void {
    this.blockedUntil = 0;
    this.solveUrl = undefined;
    this.solving = false;
    this.needsReload = false;
    this.timeoutsInRow = 0;
    this.orphanInflight("The browser engine was reset.");
    this.unload();
    this.pump();
  }

  // --- Queue ---------------------------------------------------------------

  private enqueue<T>(
    p: Omit<Pending, "resolve" | "reject" | "id">,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: Pending = {
        ...p,
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      const fast = this.failFastError();
      if (fast) {
        this.failed++;
        reject(fast);
        return;
      }
      this.clearIdle();
      this.queue.push(job);
      this.pump();
    });
  }

  /** The error to fail with right now, if requests can't run at all. */
  private failFastError(): Error | undefined {
    if (!this.host) {
      return new BrowserEngineError(
        "unavailable",
        "The browser engine isn't mounted.",
      );
    }
    const blocked = this.opts.now() < this.blockedUntil;
    if (this.state === "challenge" || this.state === "signedOut") {
      if (blocked) return this.blockError(this.state);
      this.setState("idle");
    } else if (this.state === "error") {
      if (blocked) {
        return new BrowserEngineError(
          "unavailable",
          this.lastError ?? "The browser engine is unavailable.",
        );
      }
      this.setState("idle");
    }
    return undefined;
  }

  private blockError(state: "challenge" | "signedOut"): Error {
    return state === "challenge"
      ? new BrowserChallengeError()
      : new BrowserSignedOutError();
  }

  /** Start whatever can start. */
  private pump(): void {
    if (!this.host) return;
    if (this.state === "loading") return;
    if (
      this.state === "challenge" ||
      this.state === "signedOut" ||
      this.state === "error"
    ) {
      return;
    }
    const head = this.queue[0];
    if (!head && !this.solveUrl) {
      if (this.inflight.size === 0) this.armIdle();
      return;
    }
    // A navigation is due: answer a JS challenge, reload a wedged page, load
    // the first page or switch origin. Never under a running request.
    const navigate =
      this.solveUrl ||
      this.needsReload ||
      this.state === "idle" ||
      (head && head.origin !== this.pageOrigin);
    if (navigate) {
      if (this.inflight.size > 0) return;
      if (this.solveUrl) {
        const url = this.solveUrl;
        this.solveUrl = undefined;
        this.solving = true;
        this.pageOrigin = originOf(url) as BrowserOrigin;
        this.startLoad(url);
        return;
      }
      this.needsReload = false;
      this.solving = false;
      const origin = head?.origin ?? this.pageOrigin ?? BROWSER_ORIGINS[0];
      this.pageOrigin = origin;
      this.startLoad(BROWSER_HOME[origin]);
      return;
    }
    while (
      this.inflight.size < this.opts.maxConcurrency &&
      this.queue.length > 0 &&
      this.queue[0].origin === this.pageOrigin
    ) {
      this.dispatch(this.queue.shift()!);
    }
  }

  private dispatch(p: Pending): void {
    const id = String(++this.seq);
    p.id = id;
    p.chunks = undefined;
    p.got = 0;
    this.inflight.set(id, p);
    p.timer = setTimeout(() => this.onTimeout(id), p.timeoutMs);
    const cmd =
      p.kind === "csrf"
        ? { kind: "csrf", id, url: p.url }
        : {
            kind: "fetch",
            id,
            url: p.url,
            method: p.method,
            headers: p.headers,
            body: p.body ?? null,
            max: this.opts.maxTextChars,
            chunk: this.opts.chunkChars,
          };
    try {
      this.host!.inject(commandScript(cmd));
    } catch (e) {
      this.settle(id);
      this.reject(
        p,
        new BrowserEngineError(
          "unavailable",
          e instanceof Error ? e.message : "Couldn't reach the page.",
        ),
      );
      this.pump();
    }
  }

  /** Take `id` out of flight (clears its timer). */
  private settle(id: string): Pending | undefined {
    const p = this.inflight.get(id);
    if (!p) return undefined;
    this.inflight.delete(id);
    if (p.timer) clearTimeout(p.timer);
    p.timer = undefined;
    return p;
  }

  private reject(p: Pending, e: Error): void {
    this.failed++;
    this.lastError = e.message;
    p.reject(e);
  }

  // --- Page messages -------------------------------------------------------

  private onPage(report: PageReport): void {
    if (typeof report.href !== "string") return;
    this.pageUrl = report.href;
    if (this.state !== "loading") return;
    const kind = classifyPage(report);
    if (kind === "jsChallenge") return; // its own script is answering it
    if (kind === "captcha") return this.block("challenge");
    if (kind === "login") return this.block("signedOut");
    if (this.loadHttpStatus !== undefined && this.loadHttpStatus >= 400) {
      return this.fail(`The page answered HTTP ${this.loadHttpStatus}.`);
    }
    if (this.solving) {
      // Reddit's script answered the challenge and its cookies are set: go
      // back to the light home page, then rerun what was waiting.
      this.solving = false;
      this.startLoad(BROWSER_HOME[this.pageOrigin ?? BROWSER_ORIGINS[0]]);
      return;
    }
    if (originOf(report.href) !== this.pageOrigin) {
      return this.fail(`The page landed on ${originOf(report.href) ?? "?"}.`);
    }
    this.clearLoadTimer();
    this.crashesInRow = 0;
    this.setState("ready");
    this.pump();
  }

  private onChunk(msg: Record<string, unknown>): void {
    const id = String(msg.id);
    const p = this.inflight.get(id);
    const i = Number(msg.i);
    const n = Number(msg.n);
    if (!p || !Number.isInteger(i) || !Number.isInteger(n) || n < 1) return;
    const maxChunks =
      Math.ceil(this.opts.maxTextChars / this.opts.chunkChars) + 1;
    if (i < 0 || i >= n || n > maxChunks) return;
    if (!p.chunks || p.chunks.length !== n) {
      p.chunks = new Array<string>(n);
      p.got = 0;
    }
    if (p.chunks[i] === undefined) {
      p.chunks[i] = typeof msg.d === "string" ? msg.d : "";
      p.got = (p.got ?? 0) + 1;
    }
    if (p.got !== n) return;
    this.settle(id);
    this.complete(p, {
      status: Number(msg.status) || 0,
      url: typeof msg.url === "string" ? msg.url : p.url,
      text: p.chunks.join(""),
      contentType: typeof msg.type === "string" ? msg.type : undefined,
    });
  }

  private complete(p: Pending, res: BrowserResponse): void {
    this.timeoutsInRow = 0;
    const kind = classifyResponse(res);
    if (kind === "login") {
      this.reject(p, new BrowserSignedOutError());
      return this.block("signedOut");
    }
    if (kind === "captcha") {
      this.reject(p, new BrowserChallengeError());
      return this.block("challenge");
    }
    if (kind === "jsChallenge") {
      if (p.challengeRetried) {
        this.reject(
          p,
          new BrowserEngineError(
            "jsChallenge",
            "Reddit kept answering with its JS challenge.",
          ),
        );
      } else {
        // Let the page go through the challenge as a real navigation, then
        // run this again first.
        p.challengeRetried = true;
        this.queue.unshift(p);
        this.solveUrl = originOf(res.url) === p.origin ? res.url : p.url;
      }
      return this.pump();
    }
    this.served++;
    p.resolve(res);
    this.pump();
  }

  private onValue(msg: Record<string, unknown>): void {
    const p = this.settle(String(msg.id));
    if (!p) return;
    this.timeoutsInRow = 0;
    this.served++;
    p.resolve(typeof msg.v === "string" ? msg.v : null);
    this.pump();
  }

  private onFetchError(msg: Record<string, unknown>): void {
    const p = this.settle(String(msg.id));
    if (!p) return;
    const reason: BrowserFailure =
      msg.reason === "tooLarge" ? "tooLarge" : "fetchFailed";
    this.reject(
      p,
      new BrowserEngineError(
        reason,
        typeof msg.message === "string" ? msg.message : "Request failed.",
      ),
    );
    this.pump();
  }

  private onTimeout(id: string): void {
    const p = this.settle(id);
    if (!p) return;
    try {
      this.host?.inject(commandScript({ kind: "abort", target: id }));
    } catch {
      /* the page is gone; nothing to abort */
    }
    this.reject(
      p,
      new BrowserEngineError(
        "timeout",
        `No answer from the page in ${Math.round(p.timeoutMs / 1000)} s.`,
      ),
    );
    if (++this.timeoutsInRow >= this.opts.reloadAfterTimeouts) {
      this.timeoutsInRow = 0;
      this.needsReload = true;
    }
    this.pump();
  }

  // --- Page lifecycle ------------------------------------------------------

  private startLoad(url: string): void {
    this.clearIdle();
    this.beginLoadWait();
    this.pageUrl = undefined;
    try {
      this.host!.load(url);
    } catch (e) {
      this.fail(e instanceof Error ? e.message : "The page couldn't load.");
    }
  }

  /** Enter `loading` with a fresh load timeout. */
  private beginLoadWait(): void {
    this.loadHttpStatus = undefined;
    this.clearLoadTimer();
    this.loadTimer = setTimeout(
      () => this.fail("The page didn't finish loading."),
      this.opts.pageLoadTimeoutMs,
    );
    this.setState("loading");
  }

  /**
   * Requests that were running in a document that's gone: GETs go back to the
   * front of the queue, writes fail (they may have reached Reddit).
   */
  private orphanInflight(why: string): void {
    const orphans = [...this.inflight.keys()]
      .map((id) => this.settle(id)!)
      .filter(Boolean);
    const retry: Pending[] = [];
    for (const p of orphans) {
      if (p.method === "GET") retry.push(p);
      else this.reject(p, new BrowserEngineError("unavailable", why));
    }
    this.queue.unshift(...retry);
  }

  /** Reddit wants a human / a login: fail everything fast for a while. */
  private block(state: "challenge" | "signedOut"): void {
    this.blockedUntil = this.opts.now() + this.opts.blockCooldownMs;
    this.lastError =
      state === "challenge"
        ? "Reddit put up a human check."
        : "Reddit's web session is signed out.";
    this.halt(state, () => this.blockError(state));
  }

  /** The page failed: fail everything, fail fast for a short while. */
  private fail(message: string): void {
    this.blockedUntil = this.opts.now() + this.opts.errorCooldownMs;
    this.lastError = message;
    this.halt("error", () => new BrowserEngineError("unavailable", message));
  }

  private halt(state: BrowserState, error: () => Error): void {
    const lastError = this.lastError;
    this.solveUrl = undefined;
    this.solving = false;
    this.needsReload = false;
    this.clearTimers();
    this.failAll(error);
    this.lastError = lastError;
    this.host?.unload();
    this.pageOrigin = undefined;
    this.setState(state);
  }

  private failAll(error: () => Error): void {
    for (const id of [...this.inflight.keys()]) {
      const p = this.settle(id);
      if (p) this.reject(p, error());
    }
    for (const p of this.queue.splice(0)) this.reject(p, error());
  }

  private unload(): void {
    this.clearTimers();
    if (this.state === "loading" || this.state === "ready") {
      this.host?.unload();
    }
    this.pageOrigin = undefined;
    this.pageUrl = undefined;
    this.solving = false;
    if (
      this.state !== "challenge" &&
      this.state !== "signedOut" &&
      this.state !== "error"
    ) {
      this.setState("idle");
    } else if (this.opts.now() >= this.blockedUntil) {
      this.setState("idle");
    }
  }

  private armIdle(): void {
    if (this.idleTimer || this.state !== "ready") return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.queue.length === 0 && this.inflight.size === 0) this.unload();
    }, this.opts.idleUnloadMs);
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private clearLoadTimer(): void {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = undefined;
  }

  private clearTimers(): void {
    this.clearIdle();
    this.clearLoadTimer();
  }

  private setState(state: BrowserState): void {
    if (state === this.state) return;
    this.state = state;
    const d = this.diagnostics();
    for (const l of [...this.listeners]) {
      try {
        l(state, d);
      } catch {
        /* a listener never breaks the engine */
      }
    }
  }
}

// --- The app's engine ------------------------------------------------------

let engine = new RedditBrowserEngine();

/**
 * Run a same-origin request inside the Reddit page (www.reddit.com, or
 * old.reddit.com; a path like "/svc/…" means www). Resolves with any HTTP
 * status; rejects only with a {@link BrowserError}.
 */
export function browserFetch(
  url: string,
  init?: BrowserFetchInit,
): Promise<BrowserResponse> {
  return engine.fetch(url, init);
}

/** The page's csrf_token, for web-app form posts. */
export function browserCsrfToken(
  origin?: BrowserOrigin,
): Promise<string | undefined> {
  return engine.csrfToken(origin);
}

/**
 * A Reddit app API token, asked for by reddit.com's own page the way its
 * client does: POST /svc/shreddit/token with the page's csrf_token, which
 * answers `{token}` in the body. It's the app API's last way to a signed-in
 * token (sources/reddit/gql/token.ts), for when the app's own mint gets
 * turned away. Undefined when the page answers without one; the bridge's
 * own refusals (signed out, a challenge) are thrown as they are.
 */
export async function mintTokenInBrowser(bridge: {
  fetch(
    url: string,
    init: BrowserFetchInit,
  ): Promise<{
    status: number;
    text: string;
  }>;
  csrfToken(): Promise<string | undefined>;
}): Promise<string | undefined> {
  const csrf = (await bridge.csrfToken()) ?? "";
  const res = await bridge.fetch("https://www.reddit.com/svc/shreddit/token", {
    method: "POST",
    body: JSON.stringify({ csrf_token: csrf }),
    headers: { "Content-Type": "application/json" },
  });
  if (res.status < 200 || res.status >= 300) return undefined;
  try {
    const token = (JSON.parse(res.text) as { token?: unknown } | null)?.token;
    return typeof token === "string" && token ? token : undefined;
  } catch {
    return undefined;
  }
}

export function isBrowserReady(): boolean {
  return engine.isReady();
}

export function browserState(): BrowserState {
  return engine.getState();
}

/** Called on every state change; returns the unsubscribe. */
export function onBrowserState(listener: BrowserStateListener): () => void {
  return engine.onState(listener);
}

export function browserDiagnostics(): BrowserDiagnostics {
  return engine.diagnostics();
}

/** See {@link RedditBrowserEngine.reset}. */
export function resetBrowser(): void {
  engine.reset();
}

/** For the host component. */
export function registerBrowserHost(host: BrowserHost): () => void {
  return engine.registerHost(host);
}

/** For the host component: the WebView's onMessage. */
export function receiveBrowserMessage(data: string, frameUrl?: string): void {
  engine.receiveMessage(data, frameUrl);
}

/** For the host component: top-frame load events. */
export function notifyBrowserEvent(e: BrowserHostEvent): void {
  engine.hostEvent(e);
}

/** Tests: a fresh app engine. */
export function __resetRedditBrowser(
  options?: Partial<BrowserEngineOptions>,
): void {
  engine = new RedditBrowserEngine(options);
}

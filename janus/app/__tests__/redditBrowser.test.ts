import {
  BRIDGE_PREFIX,
  BRIDGE_SCRIPT,
  BROWSER_HOME,
  BrowserChallengeError,
  BrowserEngineError,
  BrowserSignedOutError,
  RedditBrowserEngine,
  browserFailure,
  classifyPage,
  classifyResponse,
  isLoginUrl,
  originOf,
  type BrowserEngineOptions,
  type BrowserState,
} from "../redditBrowser";
import {
  ForbiddenError,
  NotAuthenticatedError,
  isConnectivityError,
} from "../../core/errors";

const WWW_HOME = BROWSER_HOME["https://www.reddit.com"];
const OLD_HOME = BROWSER_HOME["https://old.reddit.com"];

/** A host that records what the engine asks of it. */
function fakeHost() {
  const loads: string[] = [];
  const injected: string[] = [];
  let unloads = 0;
  let throwOnInject = false;
  return {
    loads,
    injected,
    get unloads() {
      return unloads;
    },
    set throwOnInject(v: boolean) {
      throwOnInject = v;
    },
    host: {
      load: (url: string) => {
        loads.push(url);
      },
      inject: (js: string) => {
        if (throwOnInject) throw new Error("no page");
        injected.push(js);
      },
      unload: () => {
        unloads++;
      },
    },
    /** The bridge commands injected so far (parsed). */
    commands(): Record<string, any>[] {
      return injected.map((js) => {
        const m =
          /window\.__janusBrowser\.run\((\{.*\})\);\}\)\(\);true;$/.exec(js);
        return m ? JSON.parse(m[1]) : {};
      });
    },
  };
}

function setup(opts: Partial<BrowserEngineOptions> = {}) {
  let now = 1_000_000;
  const engine = new RedditBrowserEngine({
    now: () => now,
    ...opts,
  });
  const h = fakeHost();
  engine.registerHost(h.host);
  const post = (msg: Record<string, unknown>, frame?: string) =>
    engine.receiveMessage(BRIDGE_PREFIX + JSON.stringify(msg), frame);
  const page = (href: string, extra: Record<string, unknown> = {}) =>
    post({ t: "page", href, title: "", text: "", ...extra });
  /** Answer command `id` with `text` in chunks of `size`. */
  const respond = (
    id: string,
    text: string,
    {
      status = 200,
      url = "https://www.reddit.com/x",
      size = text.length || 1,
      order,
    }: { status?: number; url?: string; size?: number; order?: number[] } = {},
  ) => {
    const n = Math.max(1, Math.ceil(text.length / size));
    const idx = order ?? [...Array(n).keys()];
    for (const i of idx) {
      post({
        t: "res",
        id,
        i,
        n,
        status,
        url,
        type: "text/html",
        d: text.slice(i * size, (i + 1) * size),
      });
    }
  };
  return {
    engine,
    h,
    post,
    page,
    respond,
    advance: (ms: number) => {
      now += ms;
      jest.advanceTimersByTime(ms);
    },
  };
}

/** Load the www home page and report it. */
function ready(t: ReturnType<typeof setup>) {
  expect(t.h.loads.at(-1)).toBe(WWW_HOME);
  t.page(WWW_HOME);
  expect(t.engine.getState()).toBe("ready");
}

const flush = () =>
  new Promise((r) => jest.requireActual("timers").setImmediate(r));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("pure helpers", () => {
  it("originOf / isLoginUrl", () => {
    expect(originOf("https://WWW.reddit.com/r/x")).toBe(
      "https://www.reddit.com",
    );
    expect(originOf("http://www.reddit.com/")).toBeUndefined();
    expect(originOf("https://www.reddit.com")).toBe("https://www.reddit.com");
    expect(isLoginUrl("https://www.reddit.com/login/?dest=x")).toBe(true);
    expect(isLoginUrl("https://www.reddit.com/account/login")).toBe(true);
    expect(isLoginUrl("https://accounts.reddit.com/anything")).toBe(true);
    expect(isLoginUrl("https://www.reddit.com/r/login")).toBe(false);
    expect(isLoginUrl("https://evil.com/login")).toBe(false);
  });

  it("classifies pages", () => {
    expect(classifyPage({ href: WWW_HOME, text: "User-Agent: *" })).toBe("ok");
    expect(classifyPage({ href: WWW_HOME, jsChallenge: true })).toBe(
      "jsChallenge",
    );
    expect(classifyPage({ href: WWW_HOME, recaptcha: true })).toBe("captcha");
    expect(classifyPage({ href: WWW_HOME, title: "Prove your humanity" })).toBe(
      "captcha",
    );
    expect(classifyPage({ href: "https://www.reddit.com/login/" })).toBe(
      "login",
    );
  });

  it("classifies responses", () => {
    const stub =
      '<form action="/r/x"><input name="js_challenge" value="1"><input name="jsc_token" value="t"></form>';
    expect(
      classifyResponse({ url: "https://www.reddit.com/r/x", text: stub }),
    ).toBe("jsChallenge");
    expect(
      classifyResponse({
        url: "https://www.reddit.com/x",
        text: "<h1>Please prove you're human</h1>",
      }),
    ).toBe("captcha");
    // A big real page that merely mentions it is not a wall.
    expect(
      classifyResponse({
        url: "https://www.reddit.com/x",
        text: "x".repeat(150_000) + "prove you're human",
      }),
    ).toBe("ok");
    expect(
      classifyResponse({ url: "https://www.reddit.com/login/", text: "" }),
    ).toBe("login");
  });

  it("error types keep the app's error contracts", () => {
    const c = new BrowserChallengeError();
    const s = new BrowserSignedOutError();
    const e = new BrowserEngineError("timeout", "slow");
    expect(c).toBeInstanceOf(ForbiddenError);
    expect(s).toBeInstanceOf(NotAuthenticatedError);
    expect(browserFailure(c)).toBe("challenge");
    expect(browserFailure(s)).toBe("signedOut");
    expect(browserFailure(e)).toBe("timeout");
    expect(browserFailure(new Error("x"))).toBeUndefined();
    // An engine failure never reads as "the device is offline".
    expect(isConnectivityError(e)).toBe(false);
  });
});

describe("engine", () => {
  it("loads lazily, then answers a request", async () => {
    const t = setup();
    expect(t.h.loads).toEqual([]);
    expect(t.engine.getState()).toBe("idle");
    const p = t.engine.fetch("/svc/shreddit/x");
    expect(t.h.loads).toEqual([WWW_HOME]);
    expect(t.engine.getState()).toBe("loading");
    expect(t.h.injected).toHaveLength(0); // not before the page is up
    ready(t);
    const [cmd] = t.h.commands();
    expect(cmd).toMatchObject({
      kind: "fetch",
      url: "https://www.reddit.com/svc/shreddit/x",
      method: "GET",
    });
    t.respond(cmd.id, "<p>hi</p>", { url: cmd.url });
    await expect(p).resolves.toEqual({
      status: 200,
      text: "<p>hi</p>",
      url: cmd.url,
      contentType: "text/html",
    });
    expect(t.engine.diagnostics()).toMatchObject({
      state: "ready",
      served: 1,
      onWww: true,
      inFlight: 0,
      hostMounted: true,
    });
  });

  it("passes POST bodies and headers through, and drops a GET body", async () => {
    const t = setup();
    const post = t.engine.fetch("https://www.reddit.com/svc/shreddit/graphql", {
      method: "POST",
      body: '{"q":1}',
      headers: { "Content-Type": "application/json" },
    });
    const get = t.engine.fetch("/r/x", { body: "nope" } as never);
    ready(t);
    const [a, b] = t.h.commands();
    expect(a).toMatchObject({
      method: "POST",
      body: '{"q":1}',
      headers: { "Content-Type": "application/json" },
    });
    expect(b.body).toBeNull();
    t.respond(a.id, "ok");
    t.respond(b.id, "ok");
    await expect(post).resolves.toMatchObject({ text: "ok" });
    await expect(get).resolves.toMatchObject({ text: "ok" });
  });

  it("correlates responses by id, whatever order they come back in", async () => {
    const t = setup();
    const a = t.engine.fetch("/a");
    const b = t.engine.fetch("/b");
    ready(t);
    const [ca, cb] = t.h.commands();
    t.respond(cb.id, "B");
    t.respond(ca.id, "A");
    await expect(a).resolves.toMatchObject({ text: "A" });
    await expect(b).resolves.toMatchObject({ text: "B" });
  });

  it("reassembles chunks out of order and ignores duplicates", async () => {
    const t = setup();
    const p = t.engine.fetch("/big");
    ready(t);
    const [cmd] = t.h.commands();
    const text = "abcdefghij".repeat(10); // 100 chars, 4 chunks of 30
    t.respond(cmd.id, text, { size: 30, order: [3, 1, 1, 0] });
    expect(t.engine.diagnostics().inFlight).toBe(1); // chunk 2 missing
    t.respond(cmd.id, text, { size: 30, order: [2] });
    await expect(p).resolves.toMatchObject({ text });
  });

  it("asks the page for its chunk size and cap", () => {
    const t = setup({ chunkChars: 1000, maxTextChars: 5000 });
    void t.engine.fetch("/a");
    ready(t);
    expect(t.h.commands()[0]).toMatchObject({ chunk: 1000, max: 5000 });
  });

  it("runs at most maxConcurrency requests at once", async () => {
    const t = setup({ maxConcurrency: 2 });
    const ps = ["/1", "/2", "/3"].map((u) => t.engine.fetch(u));
    ready(t);
    expect(t.h.commands()).toHaveLength(2);
    expect(t.engine.diagnostics()).toMatchObject({ inFlight: 2, queued: 1 });
    t.respond(t.h.commands()[0].id, "1");
    expect(t.h.commands()).toHaveLength(3);
    t.respond(t.h.commands()[1].id, "2");
    t.respond(t.h.commands()[2].id, "3");
    await expect(Promise.all(ps)).resolves.toHaveLength(3);
  });

  it("times a request out, aborts it in the page and ignores a late answer", async () => {
    const t = setup({ requestTimeoutMs: 5000 });
    const p = t.engine.fetch("/slow");
    ready(t);
    const [cmd] = t.h.commands();
    t.advance(5000);
    await expect(p).rejects.toMatchObject({ reason: "timeout" });
    expect(t.h.commands()[1]).toEqual({ kind: "abort", target: cmd.id });
    t.respond(cmd.id, "late"); // nothing to resolve, nothing breaks
    expect(t.engine.diagnostics()).toMatchObject({ failed: 1, served: 0 });
  });

  it("honours a per-request timeout", async () => {
    const t = setup({ requestTimeoutMs: 60_000 });
    const p = t.engine.fetch("/slow", { timeoutMs: 1000 });
    ready(t);
    t.advance(1000);
    await expect(p).rejects.toMatchObject({ reason: "timeout" });
  });

  it("reloads the page after repeated timeouts", async () => {
    const t = setup({ requestTimeoutMs: 1000, reloadAfterTimeouts: 2 });
    const a = t.engine.fetch("/a");
    const b = t.engine.fetch("/b");
    ready(t);
    t.advance(1000);
    await expect(a).rejects.toBeInstanceOf(BrowserEngineError);
    await expect(b).rejects.toBeInstanceOf(BrowserEngineError);
    void t.engine.fetch("/c");
    expect(t.h.loads).toEqual([WWW_HOME, WWW_HOME]);
    expect(t.engine.getState()).toBe("loading");
  });

  it("maps in-page failures to typed errors", async () => {
    const t = setup();
    const a = t.engine.fetch("/a");
    const b = t.engine.fetch("/b");
    ready(t);
    const [ca, cb] = t.h.commands();
    t.post({
      t: "err",
      id: ca.id,
      reason: "fetchFailed",
      message: "Load failed",
    });
    t.post({ t: "err", id: cb.id, reason: "tooLarge", message: "too big" });
    await expect(a).rejects.toMatchObject({
      reason: "fetchFailed",
      message: "Load failed",
    });
    await expect(b).rejects.toMatchObject({ reason: "tooLarge" });
  });

  it("refuses cross-origin URLs and odd methods", async () => {
    const t = setup();
    await expect(
      t.engine.fetch("https://oauth.reddit.com/api/v1/me"),
    ).rejects.toMatchObject({ reason: "badUrl" });
    await expect(t.engine.fetch("https://evil.com/")).rejects.toMatchObject({
      reason: "badUrl",
    });
    await expect(
      t.engine.fetch("/x", { method: "DELETE" as never }),
    ).rejects.toMatchObject({ reason: "badUrl" });
    expect(t.h.loads).toEqual([]);
  });

  it("fails fast without a host", async () => {
    const engine = new RedditBrowserEngine();
    await expect(engine.fetch("/x")).rejects.toMatchObject({
      reason: "unavailable",
    });
  });

  it("fails what's pending when the host goes away", async () => {
    const t = setup();
    const unregister = t.engine.registerHost(t.h.host);
    const p = t.engine.fetch("/x");
    unregister();
    await expect(p).rejects.toMatchObject({ reason: "unavailable" });
    expect(t.engine.getState()).toBe("idle");
  });

  it("fails a request when the page can't be reached", async () => {
    const t = setup();
    const p = t.engine.fetch("/x");
    t.h.throwOnInject = true;
    t.page(WWW_HOME);
    await expect(p).rejects.toMatchObject({ reason: "unavailable" });
  });

  it("ignores messages from other frames and non-bridge messages", async () => {
    const t = setup();
    const p = t.engine.fetch("/x");
    ready(t);
    const [cmd] = t.h.commands();
    const forged = {
      t: "res",
      id: cmd.id,
      i: 0,
      n: 1,
      status: 200,
      url: "",
      d: "forged",
    };
    t.post(forged, "https://www.google.com/recaptcha/api2/anchor");
    t.engine.receiveMessage(JSON.stringify(forged));
    t.engine.receiveMessage(BRIDGE_PREFIX + "{not json");
    expect(t.engine.diagnostics().inFlight).toBe(1);
    t.post({ ...forged, d: "real" }, "https://www.reddit.com/robots.txt");
    await expect(p).resolves.toMatchObject({ text: "real" });
  });

  it("unloads after idling and loads again on the next request", async () => {
    const t = setup({ idleUnloadMs: 60_000 });
    const p = t.engine.fetch("/x");
    ready(t);
    t.respond(t.h.commands()[0].id, "x");
    await p;
    t.advance(59_000);
    expect(t.h.unloads).toBe(0);
    t.advance(1000);
    expect(t.h.unloads).toBe(1);
    expect(t.engine.getState()).toBe("idle");
    void t.engine.fetch("/y");
    expect(t.h.loads).toEqual([WWW_HOME, WWW_HOME]);
  });

  it("a new request keeps the page from idling out", async () => {
    const t = setup({ idleUnloadMs: 60_000, requestTimeoutMs: 120_000 });
    const a = t.engine.fetch("/a");
    ready(t);
    t.respond(t.h.commands()[0].id, "a");
    await a;
    t.advance(50_000);
    const b = t.engine.fetch("/b");
    t.advance(50_000); // request still running: no unload
    expect(t.h.unloads).toBe(0);
    t.respond(t.h.commands()[1].id, "b");
    await b;
    t.advance(59_000);
    expect(t.h.unloads).toBe(0);
  });

  it("switches origin between requests, never under one", async () => {
    const t = setup();
    const a = t.engine.fetch("/a");
    const b = t.engine.fetch("https://old.reddit.com/b.json");
    ready(t);
    expect(t.h.commands()).toHaveLength(1); // b waits for the other origin
    t.respond(t.h.commands()[0].id, "A");
    await expect(a).resolves.toMatchObject({ text: "A" });
    expect(t.h.loads).toEqual([WWW_HOME, OLD_HOME]);
    t.page(OLD_HOME);
    const cb = t.h.commands()[1];
    expect(cb.url).toBe("https://old.reddit.com/b.json");
    t.respond(cb.id, "B");
    await expect(b).resolves.toMatchObject({ text: "B" });
    expect(t.engine.diagnostics().onWww).toBe(false);
  });

  it("returns the csrf token the page reads", async () => {
    const t = setup();
    const p = t.engine.csrfToken();
    ready(t);
    const [cmd] = t.h.commands();
    expect(cmd).toMatchObject({
      kind: "csrf",
      url: "https://www.reddit.com/svc/shreddit/community-hover-card/reddit",
    });
    t.post({ t: "val", id: cmd.id, v: "tok123" });
    await expect(p).resolves.toBe("tok123");
    const q = t.engine.csrfToken();
    t.post({ t: "val", id: t.h.commands()[1].id, v: null });
    await expect(q).resolves.toBeUndefined();
  });
});

describe("page states", () => {
  it("waits while the page answers Reddit's JS challenge", async () => {
    const t = setup();
    const p = t.engine.fetch("/x");
    t.page(WWW_HOME, { jsChallenge: true });
    expect(t.engine.getState()).toBe("loading");
    // The stub's form submits (a cancelled load is not a failure).
    t.engine.hostEvent({ kind: "loadError", code: -999 });
    t.engine.hostEvent({ kind: "loadStart", url: WWW_HOME + "?solution=x" });
    t.page(WWW_HOME + "?solution=x");
    expect(t.engine.getState()).toBe("ready");
    t.respond(t.h.commands()[0].id, "x");
    await expect(p).resolves.toMatchObject({ text: "x" });
  });

  it("a reCAPTCHA page fails everything fast with a challenge error", async () => {
    const t = setup({ blockCooldownMs: 60_000 });
    const states: BrowserState[] = [];
    t.engine.onState((s) => states.push(s));
    const p = t.engine.fetch("/x");
    t.page(WWW_HOME, { recaptcha: true });
    await expect(p).rejects.toBeInstanceOf(BrowserChallengeError);
    expect(t.engine.getState()).toBe("challenge");
    expect(t.h.unloads).toBe(1);
    const fast = t.engine.fetch("/y");
    await expect(fast).rejects.toBeInstanceOf(ForbiddenError);
    expect(t.h.loads).toHaveLength(1); // no reload while blocked
    expect(t.engine.diagnostics()).toMatchObject({
      state: "challenge",
      blockedForSeconds: 60,
      lastError: "Reddit put up a human check.",
    });
    t.advance(60_000);
    void t.engine.fetch("/z");
    expect(t.h.loads).toHaveLength(2);
    expect(states).toEqual(["loading", "challenge", "idle", "loading"]);
  });

  it("a login page means signedOut", async () => {
    const t = setup();
    const p = t.engine.fetch("/message/inbox");
    t.page("https://www.reddit.com/login/?dest=x");
    await expect(p).rejects.toBeInstanceOf(BrowserSignedOutError);
    expect(t.engine.getState()).toBe("signedOut");
    await expect(t.engine.fetch("/x")).rejects.toBeInstanceOf(
      NotAuthenticatedError,
    );
  });

  it("a request redirected to login means signedOut", async () => {
    const t = setup();
    const a = t.engine.fetch("/message/inbox");
    const b = t.engine.fetch("/b");
    ready(t);
    const [ca] = t.h.commands();
    t.respond(ca.id, "<html>log in</html>", {
      url: "https://www.reddit.com/login/?dest=%2Fmessage%2Finbox",
    });
    await expect(a).rejects.toBeInstanceOf(BrowserSignedOutError);
    await expect(b).rejects.toBeInstanceOf(BrowserSignedOutError);
    expect(t.engine.getState()).toBe("signedOut");
  });

  it("a human-check response blocks the engine", async () => {
    const t = setup();
    const p = t.engine.fetch("/x");
    ready(t);
    t.respond(t.h.commands()[0].id, "<h1>Prove your humanity</h1>");
    await expect(p).rejects.toBeInstanceOf(BrowserChallengeError);
    expect(t.engine.getState()).toBe("challenge");
  });

  it("reset() clears a block", async () => {
    const t = setup();
    const p = t.engine.fetch("/x");
    t.page("https://www.reddit.com/login/");
    await expect(p).rejects.toBeInstanceOf(BrowserSignedOutError);
    t.engine.reset();
    expect(t.engine.getState()).toBe("idle");
    void t.engine.fetch("/y");
    expect(t.engine.getState()).toBe("loading");
  });

  it("a JS-challenge response sends the page through it, then retries once", async () => {
    const t = setup();
    const p = t.engine.fetch("/r/pics/");
    ready(t);
    const stub =
      '<form action="/r/pics/"><input name="js_challenge" value="1"><input name="jsc_token" value="t"></form>';
    const [c1] = t.h.commands();
    t.respond(c1.id, stub, { url: "https://www.reddit.com/r/pics/" });
    // A real navigation to the guarded page, where Reddit's script runs.
    expect(t.h.loads).toEqual([WWW_HOME, "https://www.reddit.com/r/pics/"]);
    t.page("https://www.reddit.com/r/pics/", { jsChallenge: true });
    t.page("https://www.reddit.com/r/pics/?solution=ab");
    // Then back to the light page, and the request runs again.
    expect(t.h.loads.at(-1)).toBe(WWW_HOME);
    t.page(WWW_HOME);
    const c2 = t.h.commands()[1];
    expect(c2.url).toBe("https://www.reddit.com/r/pics/");
    t.respond(c2.id, "<real page>");
    await expect(p).resolves.toMatchObject({ text: "<real page>" });
  });

  it("gives up when the JS challenge comes back after answering it", async () => {
    const t = setup();
    const p = t.engine.fetch("/r/pics/");
    ready(t);
    const stub =
      '<input name="js_challenge" value="1"><input name="jsc_token" value="t">';
    t.respond(t.h.commands()[0].id, stub);
    t.page("https://www.reddit.com/x");
    t.page(WWW_HOME);
    t.respond(t.h.commands()[1].id, stub);
    await expect(p).rejects.toMatchObject({ reason: "jsChallenge" });
    expect(t.engine.getState()).toBe("ready");
  });

  it("waits for running requests before navigating to answer a challenge", async () => {
    const t = setup();
    const a = t.engine.fetch("/a");
    const b = t.engine.fetch("/b");
    ready(t);
    const [ca, cb] = t.h.commands();
    t.respond(ca.id, '<input name="js_challenge"><input name="jsc_token">', {
      url: "https://www.reddit.com/a",
    });
    expect(t.h.loads).toHaveLength(1); // b is still running
    t.respond(cb.id, "B");
    await expect(b).resolves.toMatchObject({ text: "B" });
    expect(t.h.loads.at(-1)).toBe("https://www.reddit.com/a");
    t.page("https://www.reddit.com/a");
    t.page(WWW_HOME);
    t.respond(t.h.commands()[2].id, "A");
    await expect(a).resolves.toMatchObject({ text: "A" });
  });

  it("a page that never loads puts the engine in error, briefly", async () => {
    const t = setup({ pageLoadTimeoutMs: 10_000, errorCooldownMs: 30_000 });
    const p = t.engine.fetch("/x");
    t.advance(10_000);
    await expect(p).rejects.toMatchObject({ reason: "unavailable" });
    expect(t.engine.getState()).toBe("error");
    await expect(t.engine.fetch("/y")).rejects.toMatchObject({
      reason: "unavailable",
      message: "The page didn't finish loading.",
    });
    t.advance(30_000);
    void t.engine.fetch("/z");
    expect(t.engine.getState()).toBe("loading");
    expect(t.h.loads).toHaveLength(2);
  });

  it("a load error or an HTTP error on the page is a failure", async () => {
    const t = setup();
    const p = t.engine.fetch("/x");
    t.engine.hostEvent({
      kind: "loadError",
      code: -1009,
      description: "offline",
    });
    await expect(p).rejects.toMatchObject({
      reason: "unavailable",
      message: "Page failed to load: offline",
    });

    const u = setup();
    const q = u.engine.fetch("/x");
    u.engine.hostEvent({ kind: "httpError", status: 503 });
    u.page(WWW_HOME);
    await expect(q).rejects.toMatchObject({ reason: "unavailable" });
    expect(u.engine.getState()).toBe("error");
  });

  it("reloads after a web-process crash: GETs retry, writes fail", async () => {
    const t = setup();
    const get = t.engine.fetch("/a");
    const post = t.engine.fetch("/b", { method: "POST", body: "x" });
    ready(t);
    t.engine.hostEvent({ kind: "terminated" });
    await expect(post).rejects.toMatchObject({ reason: "unavailable" });
    expect(t.h.loads).toEqual([WWW_HOME, WWW_HOME]);
    t.page(WWW_HOME);
    const retry = t.h.commands()[2];
    expect(retry.url).toBe("https://www.reddit.com/a");
    t.respond(retry.id, "A");
    await expect(get).resolves.toMatchObject({ text: "A" });
  });

  it("stops reloading a page that keeps crashing", async () => {
    const t = setup();
    const p = t.engine.fetch("/a");
    for (let i = 0; i < 3; i++) t.engine.hostEvent({ kind: "terminated" });
    await expect(p).rejects.toMatchObject({ reason: "unavailable" });
    expect(t.engine.getState()).toBe("error");
  });

  it("a crash with nothing pending just unloads", () => {
    const t = setup();
    void t.engine.fetch("/a");
    ready(t);
    t.respond(t.h.commands()[0].id, "A");
    t.engine.hostEvent({ kind: "terminated" });
    expect(t.engine.getState()).toBe("idle");
    expect(t.h.unloads).toBe(1);
  });
});

/**
 * The in-page bridge itself (BRIDGE_SCRIPT), run against a fake page: a
 * window, a document and a fetch. The fake host evaluates what the engine
 * injects in that sandbox and feeds what the page posts back to the engine.
 */
describe("bridge script", () => {
  function sandbox(fetchImpl: (url: string, init: any) => Promise<any>) {
    const posted: string[] = [];
    const window: Record<string, any> = {
      ReactNativeWebView: { postMessage: (s: string) => posted.push(s) },
    };
    const document = {
      readyState: "complete",
      cookie: "loid=1; csrf_token=abc%20def",
      title: "",
      body: { innerText: "User-Agent: *\nDisallow: /" },
      querySelector: () => null,
      addEventListener: () => {},
    };
    const location = { href: WWW_HOME };
    const run = (js: string) =>
      new Function("window", "document", "location", "fetch", js)(
        window,
        document,
        location,
        fetchImpl,
      );
    return { posted, window, document, run };
  }

  function wire(fetchImpl: (url: string, init: any) => Promise<any>) {
    const s = sandbox(fetchImpl);
    const engine = new RedditBrowserEngine({ chunkChars: 10 });
    let delivered = 0;
    const deliver = () => {
      while (delivered < s.posted.length) {
        engine.receiveMessage(s.posted[delivered++], WWW_HOME);
      }
    };
    engine.registerHost({
      load: () => {
        s.run(BRIDGE_SCRIPT);
        deliver();
      },
      inject: (js) => {
        s.run(js);
        deliver();
      },
      unload: () => {},
    });
    return { ...s, engine, deliver };
  }

  const response = (text: string, url = "https://www.reddit.com/x") => ({
    status: 200,
    url,
    headers: { get: () => "text/plain" },
    text: async () => text,
  });

  it("reports the page, runs fetch with credentials, chunks the reply", async () => {
    const calls: [string, any][] = [];
    const w = wire(async (url, init) => {
      calls.push([url, init]);
      return response("0123456789".repeat(3) + "xyz");
    });
    const p = w.engine.fetch("/x", { headers: { A: "b" } });
    expect(w.engine.getState()).toBe("ready");
    await flush();
    w.deliver();
    await expect(p).resolves.toMatchObject({
      status: 200,
      text: "0123456789".repeat(3) + "xyz",
      contentType: "text/plain",
    });
    // 33 chars in 10-char chunks: 4 messages.
    expect(w.posted.filter((m) => m.includes('"t":"res"'))).toHaveLength(4);
    expect(calls[0][0]).toBe("https://www.reddit.com/x");
    expect(calls[0][1]).toMatchObject({
      method: "GET",
      credentials: "include",
      headers: { A: "b" },
    });
    // Dialogs are neutered.
    expect(w.window.confirm()).toBe(false);
    expect(w.window.alert("x")).toBeUndefined();
  });

  it("refuses an oversized body in the page", async () => {
    const w = wire(async () => response("x".repeat(50)));
    const engine = new RedditBrowserEngine({ maxTextChars: 20 });
    engine.registerHost({
      load: () => {
        w.run(BRIDGE_SCRIPT);
        for (const m of w.posted.splice(0)) engine.receiveMessage(m);
      },
      inject: (js) => w.run(js),
      unload: () => {},
    });
    const p = engine.fetch("/x");
    await flush();
    for (const m of w.posted.splice(0)) engine.receiveMessage(m);
    await expect(p).rejects.toMatchObject({ reason: "tooLarge" });
  });

  it("reports a fetch rejection", async () => {
    const w = wire(async () => {
      throw new TypeError("Load failed");
    });
    const p = w.engine.fetch("/x");
    await flush();
    w.deliver();
    await expect(p).rejects.toMatchObject({
      reason: "fetchFailed",
      message: "Load failed",
    });
  });

  it("reads csrf_token from the cookie, else seeds it with a HEAD", async () => {
    const calls: [string, any][] = [];
    const w = wire(async (url, init) => {
      calls.push([url, init]);
      w.document.cookie = "csrf_token=seeded";
      return response("");
    });
    const a = w.engine.csrfToken();
    await expect(a).resolves.toBe("abc def");
    expect(calls).toHaveLength(0);
    w.document.cookie = "loid=1";
    const b = w.engine.csrfToken();
    await flush();
    w.deliver();
    await expect(b).resolves.toBe("seeded");
    expect(calls[0][1]).toMatchObject({ method: "HEAD" });
  });

  it("installs once per document", () => {
    const w = wire(async () => response(""));
    w.run(BRIDGE_SCRIPT);
    w.run(BRIDGE_SCRIPT);
    expect(w.posted.filter((m) => m.includes('"t":"page"'))).toHaveLength(1);
  });
});

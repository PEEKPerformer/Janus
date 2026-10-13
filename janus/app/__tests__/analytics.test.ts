import * as fs from "fs";
import * as path from "path";
import {
  configureAnalytics,
  EVENT_SCHEMA,
  errorCode,
  installGlobalErrorCapture,
  looksLikeLiveContainer,
  sanitizeProps,
  setAnalyticsEnabled,
  SUPER_PROPERTY_SCHEMA,
  superProperties,
  track,
  trackError,
  trackScreen,
  type AnalyticsClient,
} from "../analytics";
import { NetworkError, RateLimitError } from "../../core/errors";
import { version as PKG_VERSION } from "../../../package.json";

function fakeClient() {
  const calls: { kind: string; name: string }[] = [];
  let optedOut = false;
  const client: AnalyticsClient = {
    capture: (event) => void calls.push({ kind: "capture", name: event }),
    screen: (name) => void calls.push({ kind: "screen", name }),
    optIn: () => void (optedOut = false),
    optOut: () => void (optedOut = true),
  };
  return { client, calls, isOptedOut: () => optedOut };
}

afterEach(() => configureAnalytics(null));

describe("analytics consent gate", () => {
  it("drops everything with no client configured", () => {
    track("feed_page", { ok: true });
    trackScreen("Feed"); // must not throw
  });

  it("tracks once configured, and stops the moment consent is withdrawn", () => {
    const { client, calls, isOptedOut } = fakeClient();
    configureAnalytics(client);
    track("feed_page");
    expect(calls).toEqual([{ kind: "capture", name: "feed_page" }]);

    setAnalyticsEnabled(false); // user opts out
    track("feed_page");
    trackScreen("Feed");
    expect(calls).toHaveLength(1); // nothing new got through
    expect(isOptedOut()).toBe(true); // and the SDK was told too

    setAnalyticsEnabled(true); // user opts back in
    trackScreen("Feed");
    expect(calls).toEqual([
      { kind: "capture", name: "feed_page" },
      { kind: "screen", name: "Feed" },
    ]);
    expect(isOptedOut()).toBe(false);
  });

  it("enabling without a client or factory stays a no-op", () => {
    setAnalyticsEnabled(true); // no key configured: nothing to build
    track("feed_page"); // must not throw
  });
});

// --- privacy guarantees ---------------------------------------------------------

/** Property names that could only ever hold content or identity. */
const DISALLOWED_KEY =
  /text|title|body|url|uri|user|handle|name|community|subreddit|instance|host|email|query|message|author|path|^id$|_id$|ids$/i;

function capturing() {
  const events: { event: string; props: Record<string, unknown> }[] = [];
  configureAnalytics({
    capture: (event, props) => void events.push({ event, props: props ?? {} }),
    screen: () => {},
  });
  return events;
}

describe("analytics privacy", () => {
  it("no event or super-property allowlists a content-bearing key", () => {
    const offenders: string[] = [];
    for (const [event, props] of Object.entries(EVENT_SCHEMA))
      for (const key of Object.keys(props))
        if (DISALLOWED_KEY.test(key)) offenders.push(`${event}.${key}`);
    for (const key of Object.keys(SUPER_PROPERTY_SCHEMA))
      if (DISALLOWED_KEY.test(key)) offenders.push(`(super).${key}`);
    expect(offenders).toEqual([]);
  });

  it("every track() call site in the app uses an allowlisted event", () => {
    const root = path.resolve(__dirname, "../..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "__tests__" && e.name !== "node_modules") walk(p);
        } else if (/\.tsx?$/.test(e.name)) files.push(p);
      }
    };
    walk(root);
    const unknown: string[] = [];
    let calls = 0;
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/\btrack\(\s*"([^"]+)"/g)) {
        calls++;
        if (!(m[1] in EVENT_SCHEMA))
          unknown.push(`${path.relative(root, f)}: ${m[1]}`);
      }
    }
    expect(calls).toBeGreaterThan(15); // the scan actually found the calls
    expect(unknown).toEqual([]);
  });

  it("drops unknown events, unknown keys and non-code strings", () => {
    const events = capturing();
    const loose = track as unknown as (
      e: string,
      p?: Record<string, unknown>,
    ) => void;
    loose("post_text", { text: "hello" }); // not an event
    loose("vote", {
      source: "reddit",
      dir: 1,
      title: "My secret post", // not a vote property
      username: "someone",
    });
    loose("feed_page", {
      surface: "https://reddit.com/r/secret", // URL-shaped: not a code
      count: "12", // wrong type
      ok: true,
    });
    expect(events.map((e) => e.event)).toEqual(["vote", "feed_page"]);
    expect(events[0].props).not.toHaveProperty("title");
    expect(events[0].props).not.toHaveProperty("username");
    expect(events[0].props).toMatchObject({ source: "reddit", dir: 1 });
    expect(events[1].props).not.toHaveProperty("surface");
    expect(events[1].props).not.toHaveProperty("count");
    expect(events[1].props.ok).toBe(true);
  });

  it("type-checks properties against the allowlist", () => {
    capturing();
    // @ts-expect-error — `title` is not a vote property
    track("vote", { title: "x" });
    // @ts-expect-error — not an event
    track("comment_text", {});
    track("vote", { source: "lemmy", target: "post", dir: -1 });
  });

  it("sanitizeProps keeps only well-typed, allowlisted values", () => {
    expect(
      sanitizeProps(
        { a: "string", b: "number", c: "boolean" },
        {
          a: "ok_code",
          b: Number.NaN,
          c: "true",
          d: 1,
        },
      ),
    ).toEqual({ a: "ok_code" });
  });

  it("sends the JS bundle version and build flavor with every event", () => {
    const events = capturing();
    track("reel_opened", { source: "reddit" });
    expect(superProperties().janus_version).toBe(PKG_VERSION);
    expect(events[0].props).toMatchObject({
      janus_version: PKG_VERSION,
      build_flavor: expect.stringMatching(/^(demo|dev|release)$/),
      live_container: expect.any(Boolean),
    });
  });

  it("registers super-properties on the SDK client", () => {
    const register = jest.fn();
    configureAnalytics({ capture: () => {}, screen: () => {}, register });
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ janus_version: PKG_VERSION }),
    );
  });

  it("screen names must be plain route names", () => {
    const screens: string[] = [];
    configureAnalytics({ capture: () => {}, screen: (n) => screens.push(n) });
    trackScreen("Post");
    trackScreen("r/secretcommunity");
    expect(screens).toEqual(["Post"]);
  });
});

describe("error capture", () => {
  it("codes are class names or JanusError codes, never messages", () => {
    expect(errorCode(new TypeError("cannot read 'my private title'"))).toBe(
      "TypeError",
    );
    expect(errorCode(new RateLimitError(5))).toBe("RATE_LIMITED");
    const odd = new Error("x");
    odd.name = "Failed for user bob";
    expect(errorCode(odd)).toBe("Unknown");
    expect(errorCode("a string")).toBe("string");
  });

  it("trackError skips connectivity loss and flags typed failures as expected", () => {
    const events = capturing();
    trackError("thread", new NetworkError("Couldn't reach lemmy.world."));
    trackError("thread", new TypeError("boom"));
    trackError("submit", new RateLimitError());
    expect(events.map((e) => e.props)).toEqual([
      expect.objectContaining({
        code: "TypeError",
        surface: "thread",
        expected: false,
      }),
      expect.objectContaining({
        code: "RATE_LIMITED",
        surface: "submit",
        expected: true,
      }),
    ]);
    expect(JSON.stringify(events)).not.toMatch(/boom|lemmy\.world/);
  });

  it("the global handler reports the class and still calls RN's handler", () => {
    const prev = jest.fn();
    let handler: ((e: unknown, fatal?: boolean) => void) | undefined;
    const g = globalThis as { ErrorUtils?: unknown };
    const saved = g.ErrorUtils;
    g.ErrorUtils = {
      getGlobalHandler: () => prev,
      setGlobalHandler: (h: typeof handler) => (handler = h),
    };
    try {
      installGlobalErrorCapture();
      const events = capturing();
      const err = new RangeError("index 5 of 'secret'");
      handler!(err, true);
      expect(prev).toHaveBeenCalledWith(err, true);
      expect(events[0]).toEqual({
        event: "error_captured",
        props: expect.objectContaining({
          code: "RangeError",
          surface: "global",
          fatal: true,
        }),
      });
      expect(JSON.stringify(events)).not.toMatch(/secret/);
    } finally {
      g.ErrorUtils = saved;
    }
  });
});

describe("LiveContainer detection", () => {
  it("recognises a guest app's bundle or data path", () => {
    expect(
      looksLikeLiveContainer([
        "file:///private/var/containers/Bundle/Application/ABC/Janus.app/",
        "file:///var/mobile/Containers/Data/Application/DEF/Documents/",
      ]),
    ).toBe(false);
    expect(
      looksLikeLiveContainer([
        "file:///var/mobile/Containers/Data/Application/H/Documents/Applications/Janus.app/",
      ]),
    ).toBe(true);
    expect(
      looksLikeLiveContainer([
        undefined,
        "file:///var/mobile/Containers/Data/Application/H/Documents/Data/Application/G/Documents/",
      ]),
    ).toBe(true);
  });
});

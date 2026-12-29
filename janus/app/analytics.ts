/**
 * Usage analytics (PostHog) — strictly OPT-IN.
 *
 * Janus is public; anyone can sideload a released build. So consent is a
 * runtime decision, not a build flag: nothing is constructed and nothing is
 * sent until the user flips "Share usage analytics" in Settings (default
 * off). Ground rules:
 *   - No content: never post/comment text, titles, URLs, usernames, or
 *     community names. Event payloads are counts, durations, kinds, and codes.
 *   - Opt-in: the PostHog client is only BUILT after consent, so even its
 *     automatic lifecycle events ("Application Opened") can't fire before it.
 *     Opting out calls optOut() and drops the gate.
 *   - Fail-open: with no key configured (or in demo mode) every call is a
 *     no-op — the app never depends on analytics being up.
 *   - The PostHog client is injected behind {@link AnalyticsClient}, so this
 *     module (and everything instrumented through it) unit-tests in node.
 *
 * The key is a PUBLISHABLE project key (phc_…), inlined at bundle time via
 * EXPO_PUBLIC_POSTHOG_API_KEY — safe to embed, it can only ingest events.
 *
 * PRIVACY REVIEW — every event and every property Janus can send. This is
 * enforced, not just documented: {@link EVENT_SCHEMA} is the allowlist,
 * `track()` drops unknown events, unknown keys, wrong-typed values and any
 * string that isn't a short code, and TypeScript rejects unknown keys at the
 * call site. analytics.test.ts fails if a key that could carry content
 * (text/title/body/url/user/handle/name/community/instance/id…) is added.
 *
 *   (every event)            janus_version (JS bundle version), build_flavor
 *                            (demo|dev|release), live_container (bool)
 *   feed_page                surface, mode, ok, error_code, duration_ms
 *                            (foreground time only), backgrounded, count,
 *                            source (reddit|lemmy|mixed), sources_failed
 *   rate_limited             source, retry_after_s, cooldown_s, has_retry_after
 *   reddit_route             op (a kind of read, write:<endpoint> with "/"
 *                            as ".", or token), route (www|oauth|old|gql|
 *                            page), outcome (blocked|cooled|fallback_ok|
 *                            empty_page|hash_dead|schema_error|upstream_error|
 *                            partial_data|backup_used|ua_block|edge_block|
 *                            token_minted|token_refreshed|token_failed|
 *                            token_wrong_kind|cursor_lost), code (an error
 *                            code, or the app API op: <Op>:<hash8> for a
 *                            retired one, the backup's name when a backup
 *                            answered, <Op>:<reason> otherwise) —
 *                            Reddit refusing a route for a kind of read or
 *                            write (once per process per op+route+outcome,
 *                            and per code for the app API's outcomes)
 *   reddit_signin            outcome (ok|unconfirmed|signed_out|offline|error|
 *                            cancelled|gave_up), page (the login page said
 *                            who signed in; never who), code (what each
 *                            route answered: "app:edge_block json:forbidden")
 *   hn_account               op (sign_in|vote|reply), outcome (ok|failed),
 *                            code (the error's class; never who, or on what)
 *   ai_lens_ready            backend, coreml_skip, coreml_crashes, sha (model)
 *   ai_verdict               index, confidence_bucket, trigger, surface
 *   ai_lens_judged (≤1/day)  posts, comments, judged, ai_share, too_short
 *   ai_lens_auto_mute        count, suggested
 *   onboarding_completed     sources, home_is_recommended, home_kind,
 *                            reddit_signed_in, lemmy_signed_in, picks_count,
 *                            ai_lens, skipped_steps, duration_s
 *   post_opened              source, has_image, has_video, has_link, companions
 *   reel_opened              source
 *   feed_layout              layout, density
 *   vote                     source, target, dir
 *   search_performed         scope, unified, sources, result_count, zero_results,
 *                            failed_sources, failed_codes
 *   comment_submitted        source, top_level
 *   post_created             source, kind, nsfw
 *   post_edited              source
 *   subscribe                source, on
 *   merged_discussion_opened source, companions, cross_network
 *   community_twin_opened    from_source, twin_source, verified
 *   pack_completed /         threads, partial, failed, images, mb, duration_s,
 *   pack_stopped             reason, auto, budget_reached
 *   sort_changed             surface, sort, window
 *   error_captured           code (error class / JanusError code), surface,
 *                            expected, fatal
 *   $screen                  route name (e.g. "Post"), plus SDK lifecycle
 *                            events (Application Opened/Backgrounded…)
 *
 * TODO(notifications): the native agent is adding notifications; when that
 * module lands, add `notification_*` events here (kind + counts only — never
 * the notification's text, sender or community) and call them from its hooks.
 */
import { version as JS_VERSION } from "../../package.json";
import { isConnectivityError, JanusError } from "../core/errors";

/** The slice of PostHog's API Janus uses; fakes implement this in tests. */
export interface AnalyticsClient {
  capture(event: string, properties?: Record<string, unknown>): void;
  screen(name: string, properties?: Record<string, unknown>): void;
  optIn?(): Promise<void> | void;
  optOut?(): Promise<void> | void;
  /** Super-properties: attached by the SDK to every event it sends. */
  register?(properties: Record<string, unknown>): Promise<void> | void;
}

const S = "string" as const;
const N = "number" as const;
const B = "boolean" as const;
type Kind = typeof S | typeof N | typeof B;
type KindValue = { string: string; number: number; boolean: boolean };

/**
 * The allowlist: every event Janus may send and the type of each property.
 * Anything not listed here never leaves the device (see {@link track}).
 */
export const EVENT_SCHEMA = {
  feed_page: {
    surface: S,
    mode: S,
    ok: B,
    error_code: S,
    duration_ms: N,
    backgrounded: B,
    count: N,
    source: S,
    sources_failed: N,
  },
  rate_limited: {
    source: S,
    retry_after_s: N,
    cooldown_s: N,
    has_retry_after: B,
  },
  reddit_route: { op: S, route: S, outcome: S, code: S },
  reddit_signin: { outcome: S, page: B, code: S },
  hn_account: { op: S, outcome: S, code: S },
  ai_lens_ready: { backend: S, coreml_skip: S, coreml_crashes: N, sha: S },
  ai_verdict: { index: N, confidence_bucket: S, trigger: S, surface: S },
  ai_lens_judged: {
    posts: N,
    comments: N,
    judged: N,
    ai_share: N,
    too_short: N,
  },
  ai_lens_auto_mute: { count: N, suggested: B },
  onboarding_completed: {
    sources: S,
    home_is_recommended: B,
    home_kind: S,
    reddit_signed_in: B,
    lemmy_signed_in: B,
    picks_count: N,
    ai_lens: S,
    skipped_steps: N,
    duration_s: N,
  },
  post_opened: {
    source: S,
    has_image: B,
    has_video: B,
    has_link: B,
    companions: N,
  },
  reel_opened: { source: S },
  feed_layout: { layout: S, density: S },
  vote: { source: S, target: S, dir: N },
  search_performed: {
    scope: S,
    unified: B,
    sources: N,
    result_count: N,
    zero_results: B,
    /** Sources that failed while others answered (or all did). */
    failed_sources: N,
    /** Their error codes, e.g. "reddit:RATE_LIMITED" (no query text). */
    failed_codes: S,
  },
  comment_submitted: { source: S, top_level: B },
  post_created: { source: S, kind: S, nsfw: B },
  post_edited: { source: S },
  subscribe: { source: S, on: B },
  merged_discussion_opened: { source: S, companions: N, cross_network: B },
  community_twin_opened: { from_source: S, twin_source: S, verified: B },
  pack_completed: {
    threads: N,
    partial: N,
    failed: N,
    images: N,
    mb: N,
    duration_s: N,
    reason: S,
    auto: B,
    budget_reached: B,
  },
  pack_stopped: {
    threads: N,
    partial: N,
    failed: N,
    images: N,
    mb: N,
    duration_s: N,
    reason: S,
    auto: B,
    budget_reached: B,
  },
  sort_changed: { surface: S, sort: S, window: S },
  error_captured: { code: S, surface: S, expected: B, fatal: B },
} as const satisfies Record<string, Record<string, Kind>>;

/** Sent with every event (registered on the SDK + merged into captures). */
export const SUPER_PROPERTY_SCHEMA = {
  janus_version: S,
  build_flavor: S,
  live_container: B,
} as const satisfies Record<string, Kind>;

export type AnalyticsEvent = keyof typeof EVENT_SCHEMA;
export type EventProps<E extends AnalyticsEvent> = {
  [K in keyof (typeof EVENT_SCHEMA)[E]]?: KindValue[(typeof EVENT_SCHEMA)[E][K] &
    Kind];
};

/**
 * String values must look like a code/enum: short, no slashes or quotes
 * (rules out URLs, titles and free text even if a call site slips).
 */
const CODE_RE = /^[A-Za-z0-9_.: -]{0,40}$/;

function cleanValue(kind: Kind, v: unknown): string | number | boolean | null {
  if (kind === N) return typeof v === "number" && Number.isFinite(v) ? v : null;
  if (kind === B) return typeof v === "boolean" ? v : null;
  return typeof v === "string" && CODE_RE.test(v) ? v : null;
}

/** Keep only allowlisted, well-typed, code-like values (exported for tests). */
export function sanitizeProps(
  schema: Readonly<Record<string, Kind>>,
  props: Record<string, unknown> | undefined,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!props) return out;
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || !Object.prototype.hasOwnProperty.call(schema, k))
      continue;
    const clean = cleanValue(schema[k], v);
    if (clean !== null) out[k] = clean;
  }
  return out;
}

/**
 * Events from before the consent setting has been read (it loads a moment
 * after launch, and the launch is where a dead session or a blocked route
 * shows). Held in memory only: sent if the user has opted in, dropped if not.
 */
const EARLY_MAX = 30;
let early: (() => void)[] | null = null;

let client: AnalyticsClient | null = null;
let factory: (() => AnalyticsClient | null) | null = null;
let enabled = false;
let superProps: Record<string, string | number | boolean> | null = null;

/**
 * LiveContainer runs guest apps from inside its own Documents folder
 * (`…/Documents/Applications/X.app`, data in `…/Documents/Data/Application/`),
 * so the bundle/home path says so. Boolean only — the path never leaves.
 */
export function looksLikeLiveContainer(paths: (string | undefined)[]): boolean {
  return paths.some(
    (p) =>
      !!p &&
      (/\/Documents\/Applications\/[^/]+\.app/.test(p) ||
        /\/Documents\/Data\/Application\//.test(p)),
  );
}

function detectLiveContainer(): boolean {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { Paths } = require("expo-file-system");
    /* eslint-enable @typescript-eslint/no-require-imports */
    return looksLikeLiveContainer([Paths?.bundle?.uri, Paths?.document?.uri]);
  } catch {
    return false;
  }
}

/**
 * The JS bundle's own version. The native `$app_version` (Info.plist) went
 * stale across dev builds (stuck at 0.5.21), so this is the reliable one.
 */
export function superProperties(): Record<string, string | number | boolean> {
  if (!superProps) {
    const flavor =
      process.env.EXPO_PUBLIC_DEMO === "1"
        ? "demo"
        : typeof __DEV__ !== "undefined" && __DEV__
          ? "dev"
          : "release";
    superProps = sanitizeProps(SUPER_PROPERTY_SCHEMA, {
      janus_version: JS_VERSION,
      build_flavor: flavor,
      live_container: detectLiveContainer(),
    });
  }
  return superProps;
}

/** Inject a client (or null to disable). Exposed for tests and entry wiring. */
export function configureAnalytics(c: AnalyticsClient | null): void {
  client = c;
  enabled = c !== null;
  if (c) void c.register?.(superProperties());
}

/**
 * Production wiring: register the client FACTORY if a key is configured.
 * Nothing touches the network (or even constructs PostHog) until
 * {@link setAnalyticsEnabled}(true) runs after the user opts in.
 * `require`d lazily so importing this module never drags posthog-react-native
 * (and its RN internals) into node test environments.
 */
export function initAnalytics(): void {
  const apiKey = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
  if (!apiKey) return;
  early = [];
  const host =
    process.env.EXPO_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com";
  factory = () => {
    try {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { PostHog } = require("posthog-react-native");
      const { createMMKV } = require("react-native-mmkv");
      /* eslint-enable @typescript-eslint/no-require-imports */
      const storage = createMMKV({ id: "janus.analytics" });
      return new PostHog(apiKey, {
        host,
        // MMKV-backed persistence: sync, already a dependency, and keeps the
        // optional async-storage / expo-file-system peer paths out of play.
        customStorage: {
          getItem: (key: string) => storage.getString(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
        captureAppLifecycleEvents: true,
        // Nothing on screen ever leaves the phone.
        enableSessionReplay: false,
      }) as AnalyticsClient;
    } catch {
      return null; // analytics must never take the app down
    }
  };
}

/**
 * Consent gate, driven by the "Share usage analytics" setting. First
 * enablement constructs the client; disabling opts the SDK out (it persists
 * that) and stops every track call at this seam.
 */
export function setAnalyticsEnabled(on: boolean): void {
  if (on && !client && factory) {
    client = factory();
    if (client) void client.register?.(superProperties());
  }
  enabled = on && client !== null;
  if (client) void (on ? client.optIn?.() : client.optOut?.());
  const held = early;
  early = null;
  if (enabled) held?.forEach((send) => send());
}

/** Is anything actually being sent right now (consented + client built)? */
export function isAnalyticsEnabled(): boolean {
  return enabled && client !== null;
}

/**
 * Record an event. Only allowlisted events/properties go out (see
 * {@link EVENT_SCHEMA}); everything else is dropped here, before the SDK.
 */
export function track<E extends AnalyticsEvent>(
  event: E,
  properties?: EventProps<E>,
): void {
  if (early && early.length < EARLY_MAX) {
    early.push(() => track(event, properties));
    return;
  }
  if (!enabled || !client) return;
  const schema = EVENT_SCHEMA[event] as Record<string, Kind> | undefined;
  if (!schema) return;
  try {
    client.capture(event, {
      ...superProperties(),
      ...sanitizeProps(schema, properties),
    });
  } catch {
    /* analytics must never take the app down */
  }
}

/** Record a screen view (navigation route name — a code, never a title). */
export function trackScreen(name: string): void {
  if (!enabled || !client || !/^[A-Za-z]{1,40}$/.test(name)) return;
  try {
    client.screen(name, superProperties());
  } catch {
    /* analytics must never take the app down */
  }
}

/**
 * A content-free code for an error: a JanusError's `code`, else the error
 * class name ("TypeError"). Never the message — messages can quote content.
 */
export function errorCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[A-Z_]{1,32}$/.test(code)) return code;
  const name = e instanceof Error ? e.name : typeof e;
  return /^[A-Za-z]{1,32}$/.test(name) ? name : "Unknown";
}

/**
 * `error_captured` for a caught error at a key boundary (feed, thread,
 * submit, pack). Cancellations and plain connectivity loss are environment,
 * not bugs, and are skipped. `expected` = a typed JanusError (a known
 * failure mode) vs. anything else (a bug).
 */
export function trackError(
  surface: "feed" | "thread" | "submit" | "pack",
  e: unknown,
): void {
  if (!enabled || isConnectivityError(e)) return; // incl. AbortError
  track("error_captured", {
    code: errorCode(e),
    surface,
    expected: e instanceof JanusError,
  });
}

let globalHandlerInstalled = false;

/**
 * Report uncaught JS errors as `error_captured {surface: "global"}` (class
 * name only), then hand them to React Native's own handler unchanged.
 */
export function installGlobalErrorCapture(): void {
  if (globalHandlerInstalled) return;
  const eu = (
    globalThis as {
      ErrorUtils?: {
        getGlobalHandler: () => (e: unknown, fatal?: boolean) => void;
        setGlobalHandler: (h: (e: unknown, fatal?: boolean) => void) => void;
      };
    }
  ).ErrorUtils;
  if (!eu) return;
  globalHandlerInstalled = true;
  const prev = eu.getGlobalHandler();
  eu.setGlobalHandler((e, fatal) => {
    try {
      track("error_captured", {
        code: errorCode(e),
        surface: "global",
        expected: false,
        fatal: !!fatal,
      });
    } catch {
      /* never interfere with the crash path */
    }
    prev(e, fatal);
  });
}

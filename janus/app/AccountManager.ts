import type { SourceAdapter, AccountRef, SecretBundle } from "../core/adapter";
import type { SourceKind } from "../core/ids";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
} from "../core/errors";
import { LEMMY_USER_AGENT } from "../sources/lemmy/lemmy-adapter";
import { LEGACY_DEFAULT_LEMMY_INSTANCE } from "../sources/lemmy/instanceDirectory";
import {
  loadAccounts,
  loadBrowseInstances,
  loadHomeInstance,
  saveHomeInstance,
  hadAccountStoreBeforeLaunch,
  migrateLegacyIfNeeded,
  upsertAccount,
  removeAccount,
  addBrowseInstance,
  removeBrowseInstance as removeStoredBrowseInstance,
  accountId,
  type StoredAccount,
} from "./accountStore";
import { invalidateAccountCaches } from "./contentCaches";

/**
 * AccountManager — the unification keystone.
 *
 * Instead of a fixed {reddit, lemmy} pair, Janus keeps a REGISTRY of adapters
 * keyed by origin (`source:instance`). One Reddit adapter (single host) plus one
 * adapter per Lemmy instance the user has an account on OR has chosen to browse.
 *
 * The single most important method is {@link adapterForEntity}: every read/write
 * resolves to the adapter that OWNS that entity's origin, using the entity's own
 * `source`+`instance`. That's what makes actions correct in a merged feed — a
 * vote on a hexbear post goes through the hexbear account, a vote on a lemmy.ml
 * post through lemmy.ml — without any global "active source" deciding it.
 *
 * Boundary: at most one account per `source:instance` (two accounts on the SAME
 * instance is out of scope; everything else — many instances, Reddit + many
 * Lemmies — is supported).
 *
 * Framework-free and factory-injected so the whole thing unit-tests in node.
 */

export type AdapterKey = string;

export function adapterKey(source: SourceKind, instance: string): AdapterKey {
  return `${source}:${instance.toLowerCase()}`;
}

/** The registry key that owns an entity, derived from its origin. */
export function keyForEntity(e: {
  source: SourceKind;
  instance: string;
}): AdapterKey {
  return adapterKey(e.source, e.instance);
}

export interface AdapterFactories {
  createReddit: () => SourceAdapter;
  createLemmy: (instance: string, jwt?: string) => SourceAdapter;
}

export interface AccountManagerOptions {
  factories: AdapterFactories;
  /**
   * Always-available Lemmy instance so the app is never empty when logged out:
   * the home a FRESH install starts on. A stored home (see
   * {@link AccountManager.setHomeInstance}) replaces it on init().
   */
  defaultLemmyInstance: string;
  /**
   * The home installs from before the home was persisted migrate to — what
   * they always ran on. Defaults to lemmy.ml.
   */
  legacyLemmyInstance?: string;
  /**
   * Optional shell hook run just before an account's adapter.restore() — e.g.
   * re-injecting Reddit's session cookie into the WebView jar on cold launch.
   * Keeps RN/Keychain specifics out of this framework-free module.
   */
  onBeforeRestore?: (account: AccountRef) => Promise<void>;
  /**
   * Demo mode: run on `defaultLemmyInstance` and nothing else, ignoring the
   * Keychain's stored home, browse list and accounts (they survive an app
   * reinstall on iOS, so a device that once ran a normal build would mix its
   * real instances into the fixtures). Nothing is persisted.
   */
  ephemeral?: boolean;
}

/**
 * A restore failure that means "this session is no longer valid" (the
 * server answered and refused it) — as opposed to "couldn't ask" (offline,
 * timeout, 5xx), which must never sign anyone out.
 */
export function isAuthRejection(e: unknown): boolean {
  if (e instanceof NotAuthenticatedError || e instanceof ForbiddenError)
    return true;
  return e instanceof NetworkError && (e.status === 401 || e.status === 403);
}

export class AccountManager {
  private registry = new Map<AdapterKey, SourceAdapter>();
  private factories: AdapterFactories;
  private defaultLemmyInstance: string;
  private legacyLemmyInstance: string;
  private onBeforeRestore?: (account: AccountRef) => Promise<void>;
  /** Cached so callers don't have to re-derive it; set during init(). */
  private redditKeyCache: AdapterKey | null = null;
  /**
   * Guest adapters spun up on the fly by {@link adapterForEntity} to read
   * federated content from an instance the user never chose. They serve
   * that content but stay out of {@link lemmyAdapters} — otherwise opening
   * one lemmy.dbzer0.com post (or a starter-group member) would silently add
   * that instance to the All feed's fan-out. Choosing the instance (browse,
   * login, home) promotes it.
   */
  private transient = new Set<AdapterKey>();

  constructor(opts: AccountManagerOptions) {
    this.factories = opts.factories;
    this.defaultLemmyInstance = opts.defaultLemmyInstance.toLowerCase();
    this.legacyLemmyInstance = (
      opts.legacyLemmyInstance ?? LEGACY_DEFAULT_LEMMY_INSTANCE
    ).toLowerCase();
    this.onBeforeRestore = opts.onBeforeRestore;
    this.ephemeral = !!opts.ephemeral;
  }
  private ephemeral: boolean;

  /**
   * Synchronous construction from already-built adapters — the bridge for unit
   * tests (and any host that builds adapters eagerly). Skips init()/persistence;
   * the registry is seeded directly. Factories are no-ops since nothing new gets
   * created lazily except guest Lemmy adapters for unknown instances.
   */
  static fromAdapters(adapters: {
    reddit: SourceAdapter;
    lemmy: SourceAdapter | SourceAdapter[];
  }): AccountManager {
    const lemmies = Array.isArray(adapters.lemmy)
      ? adapters.lemmy
      : [adapters.lemmy];
    const mgr = new AccountManager({
      factories: {
        createReddit: () => adapters.reddit,
        createLemmy: () => {
          throw new Error("fromAdapters: cannot create Lemmy adapters lazily");
        },
      },
      defaultLemmyInstance: lemmies[0]?.instance ?? "lemmy.ml",
    });
    mgr.redditKeyCache = adapterKey("reddit", adapters.reddit.instance);
    mgr.registry.set(mgr.redditKeyCache, adapters.reddit);
    for (const l of lemmies)
      mgr.registry.set(adapterKey("lemmy", l.instance), l);
    return mgr;
  }

  /** The Lemmy home instance (always registered, can't be removed). */
  get defaultLemmy(): string {
    return this.defaultLemmyInstance;
  }

  /**
   * Settle the home before anything else touches the Keychain:
   *  - a stored home wins;
   *  - else an install that predates the stored home (its accounts store
   *    existed before this launch) keeps the legacy default, lemmy.ml — so
   *    existing users' feeds fan out over exactly what they did before;
   *  - else (a fresh install) the constructor default, the recommended home.
   * Either way it's persisted right away, so a relaunch mid-onboarding can't
   * mistake the now-written accounts store for an old install. A Keychain
   * error runs this session on the legacy default without persisting.
   */
  private async resolveHome(): Promise<void> {
    try {
      const stored = await loadHomeInstance();
      if (stored) {
        this.defaultLemmyInstance = stored;
        return;
      }
      if (await hadAccountStoreBeforeLaunch())
        this.defaultLemmyInstance = this.legacyLemmyInstance;
      await saveHomeInstance(this.defaultLemmyInstance).catch(() => {});
    } catch {
      this.defaultLemmyInstance = this.legacyLemmyInstance;
    }
  }

  /**
   * Build the always-present Reddit adapter + a Lemmy adapter for every instance
   * we know about (default + browse list + every stored account), then rehydrate
   * each stored account's secret. Stale secrets are dropped silently — the app
   * falls back to guest browsing for that instance.
   */
  async init(): Promise<void> {
    const reddit = this.factories.createReddit();
    this.redditKeyCache = adapterKey("reddit", reddit.instance);
    this.registry.set(this.redditKeyCache, reddit);

    if (this.ephemeral) {
      // Demo: exactly the default home, no stored state (see `ephemeral`).
      this.ensureLemmy(this.defaultLemmyInstance);
      return;
    }

    // Read BEFORE migrateLegacyIfNeeded, which writes the accounts store.
    await this.resolveHome();

    // A keychain failure here (e.g. an unsigned build, a transient Keychain
    // error) must not abort init — that would register Reddit but never any
    // Lemmy adapter, silently halving the app.
    await migrateLegacyIfNeeded().catch(() => {});
    const [stored, browse] = await Promise.all([
      loadAccounts(),
      loadBrowseInstances(),
    ]);

    const lemmyInstances = new Set<string>([
      this.defaultLemmyInstance,
      ...browse.map((i) => i.toLowerCase()),
      ...stored
        .filter((a) => a.ref.source === "lemmy")
        .map((a) => a.ref.instance.toLowerCase()),
    ]);
    for (const inst of lemmyInstances) this.ensureLemmy(inst);

    await Promise.all(stored.map((acc) => this.restoreStored(acc)));
  }

  private async restoreStored(acc: StoredAccount): Promise<void> {
    const adapter = this.registry.get(
      adapterKey(acc.ref.source, acc.ref.instance),
    );
    if (!adapter) return;
    try {
      if (this.onBeforeRestore) await this.onBeforeRestore(acc.ref);
      const account = await adapter.restore(acc.secret);
      if (account.isGuest) {
        await removeAccount(acc.ref.id); // secret was stale
        invalidateAccountCaches(acc.ref.id);
      }
    } catch (e) {
      if (isAuthRejection(e)) {
        // The server said no: the session is dead — sign out, forget its data.
        await removeAccount(acc.ref.id);
        invalidateAccountCaches(acc.ref.id);
        return;
      }
      // Couldn't reach the server (an offline cold start — iOS evicted the
      // app mid-flight and it relaunched in the air) or it errored: that says
      // nothing about the session. Keep the account AND its cached feeds,
      // profile and inbox, signed in from the stored identity; a dead
      // session still surfaces on the first real request.
      try {
        adapter.restoreOffline?.(acc.secret, acc.ref);
      } catch {
        /* stays guest this session; the account is kept for next launch */
      }
    }
  }

  /**
   * Create + register a Lemmy adapter for `instance` if not already present.
   * Every caller except {@link adapterForEntity} is an explicit choice, so it
   * promotes a transient adapter (that one re-marks it afterwards).
   */
  private ensureLemmy(instance: string): SourceAdapter {
    const key = adapterKey("lemmy", instance);
    this.transient.delete(key);
    let adapter = this.registry.get(key);
    if (!adapter) {
      adapter = this.factories.createLemmy(instance.toLowerCase());
      this.registry.set(key, adapter);
    }
    return adapter;
  }

  get redditKey(): AdapterKey {
    if (!this.redditKeyCache)
      throw new Error("AccountManager.init() must run before redditKey");
    return this.redditKeyCache;
  }

  reddit(): SourceAdapter {
    const a = this.registry.get(this.redditKey);
    if (!a) throw new Error("Reddit adapter missing — init() not run");
    return a;
  }

  get(key: AdapterKey): SourceAdapter | undefined {
    return this.registry.get(key);
  }

  /**
   * Resolve the adapter that owns an entity's origin. For a Lemmy instance we've
   * never seen, lazily spin up a guest adapter so federated content from
   * unknown instances is still at least readable.
   */
  adapterForEntity(e: { source: SourceKind; instance: string }): SourceAdapter {
    const existing = this.registry.get(keyForEntity(e));
    if (existing) return existing;
    if (e.source === "lemmy") {
      const adapter = this.ensureLemmy(e.instance);
      this.transient.add(keyForEntity(e));
      return adapter;
    }
    return this.reddit();
  }

  allAdapters(): SourceAdapter[] {
    return Array.from(this.registry.values());
  }

  /** Every CHOSEN Lemmy instance: home, browse list and accounts. */
  lemmyAdapters(): SourceAdapter[] {
    return this.allAdapters().filter(
      (a) =>
        a.source === "lemmy" &&
        !this.transient.has(adapterKey("lemmy", a.instance)),
    );
  }

  /** Every adapter currently signed in (non-guest) — the fan-out set for "Subscribed". */
  signedInAdapters(): SourceAdapter[] {
    return this.allAdapters().filter((a) => !a.account.isGuest);
  }

  /** Public, de-duplicated list of signed-in identities for the UI. */
  accounts(): AccountRef[] {
    return this.signedInAdapters().map((a) => a.account);
  }

  /** Add a Lemmy instance to browse without (yet) logging in. */
  async addBrowseInstance(instance: string): Promise<SourceAdapter> {
    const adapter = this.ensureLemmy(instance);
    await addBrowseInstance(instance);
    return adapter;
  }

  /**
   * Make `instance` the Lemmy home: register its adapter, persist it, and
   * swap the always-present default. What happens to the previous home:
   *  - "auto" (default): dropped if it's a guest that isn't in the browse
   *    list — it was only ever there as the default.
   *  - "drop": dropped (and forgotten from the browse list) whenever it's a
   *    guest — onboarding, where nothing in the browse list was the user's
   *    explicit choice.
   *  - "keep": kept as a browse instance (Settings → "Make home").
   * A signed-in previous home is always kept. Throws if the home can't be
   * persisted, before changing anything in memory.
   */
  async setHomeInstance(
    instance: string,
    opts: { previous?: "auto" | "drop" | "keep" } = {},
  ): Promise<SourceAdapter> {
    const host = instance.trim().toLowerCase();
    const prev = this.defaultLemmyInstance;
    await saveHomeInstance(host);
    const adapter = this.ensureLemmy(host);
    this.defaultLemmyInstance = host;
    if (prev === host) return adapter;
    const mode = opts.previous ?? "auto";
    const prevKey = adapterKey("lemmy", prev);
    const prevAdapter = this.registry.get(prevKey);
    if (mode === "keep") {
      await addBrowseInstance(prev).catch(() => {});
      return adapter;
    }
    if (prevAdapter && !prevAdapter.account.isGuest) return adapter;
    const listed = (await loadBrowseInstances().catch(() => [] as string[]))
      .map((i) => i.toLowerCase())
      .includes(prev);
    if (mode === "drop" || !listed) {
      this.registry.delete(prevKey);
      if (listed) await removeStoredBrowseInstance(prev).catch(() => {});
    }
    return adapter;
  }

  /**
   * Stop browsing a Lemmy instance: drop its adapter from the registry and
   * forget it. Refuses the home instance (init() would re-add it anyway)
   * and any instance with a signed-in account — log out first, so a stored
   * secret never outlives the instance the UI shows it under.
   */
  async removeBrowseInstance(instance: string): Promise<void> {
    const inst = instance.toLowerCase();
    if (inst === this.defaultLemmyInstance)
      throw new Error(
        `${inst} is your home instance and can't be removed. Make another instance home first.`,
      );
    const key = adapterKey("lemmy", inst);
    const adapter = this.registry.get(key);
    if (adapter && !adapter.account.isGuest)
      throw new Error(`Log out of ${inst} before removing it.`);
    this.registry.delete(key);
    await removeStoredBrowseInstance(inst);
  }

  /** Synchronously ensure a Lemmy adapter exists (persisting the choice in the background). */
  ensureLemmyInstance(instance: string): SourceAdapter {
    const adapter = this.ensureLemmy(instance);
    void addBrowseInstance(instance);
    return adapter;
  }

  /**
   * The Lemmy adapter back-compat single-source UI should treat as "the" Lemmy
   * adapter: a signed-in one if any, else the default instance, else whatever
   * exists. Multi-account surfaces (feed/scope/settings) ignore this and use the
   * full {@link lemmyAdapters} list instead.
   */
  primaryLemmy(preferInstance?: string): SourceAdapter {
    const all = this.lemmyAdapters();
    if (preferInstance) {
      const pinned = this.get(adapterKey("lemmy", preferInstance));
      if (pinned) return pinned;
    }
    return (
      all.find((a) => !a.account.isGuest) ??
      this.get(adapterKey("lemmy", this.defaultLemmyInstance)) ??
      all[0]
    );
  }

  /**
   * Persist a freshly-authenticated account and make sure its adapter is the one
   * holding the live credentials. Called by the login flows on success.
   */
  async onLoginSuccess(
    account: AccountRef,
    secret: SecretBundle,
  ): Promise<void> {
    if (account.source === "lemmy") this.ensureLemmy(account.instance);
    await upsertAccount({ ref: account, secret });
    if (account.source === "lemmy") await addBrowseInstance(account.instance);
  }

  /** Log out a single account; its adapter reverts to guest for that origin. */
  async logout(account: AccountRef): Promise<void> {
    const adapter = this.registry.get(
      adapterKey(account.source, account.instance),
    );
    if (adapter) {
      try {
        await adapter.logout();
      } catch {
        /* best-effort */
      }
    }
    await removeAccount(account.id);
    // Its feeds, profile/Saved and inbox must never paint for anyone else.
    invalidateAccountCaches(account.id);
  }
}

export { accountId };

/** A bare host like "lemmy.world" or "lemmy.example.org:8536". */
const HOST_RE =
  /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::\d{2,5})?$/;

/** Is `host` (already normalized) shaped like a server address? */
export function isValidHost(host: string): boolean {
  return HOST_RE.test(host);
}

/** Live numbers from `/api/v3/site`, for the instance picker's rows. */
export interface InstanceStats {
  /** Monthly active users. */
  mau?: number;
  users?: number;
  /** Local communities. */
  communities?: number;
  /** "Open" | "RequireApplication" | "Closed" on Lemmy 0.19. */
  registrationMode?: string;
  downvotes?: boolean;
}

export type InstanceCheck =
  | { ok: true; instance: string; name?: string; stats?: InstanceStats }
  | { ok: false; instance: string; error: string };

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** Pull {@link InstanceStats} out of a `/api/v3/site` body; never throws. */
export function parseInstanceStats(body: unknown): InstanceStats | undefined {
  const sv = (body as { site_view?: Record<string, unknown> } | null)
    ?.site_view;
  if (!sv || typeof sv !== "object") return undefined;
  const counts = (sv.counts ?? {}) as Record<string, unknown>;
  const local = (sv.local_site ?? {}) as Record<string, unknown>;
  const stats: InstanceStats = {
    mau: num(counts.users_active_month),
    users: num(counts.users),
    communities: num(counts.communities),
    registrationMode:
      typeof local.registration_mode === "string"
        ? local.registration_mode
        : undefined,
    downvotes:
      typeof local.enable_downvotes === "boolean"
        ? local.enable_downvotes
        : undefined,
  };
  return Object.values(stats).some((v) => v !== undefined) ? stats : undefined;
}

type CheckFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/**
 * Confirm `instance` (already normalized to a bare host) is a reachable Lemmy
 * server before it's saved: shape-check the host, then GET /api/v3/site and
 * require a `site_view`. Sends {@link LEMMY_USER_AGENT} — lemmy.ml drops iOS's
 * default CFNetwork UA. Never throws; the error string is user-facing.
 */
export async function validateLemmyInstance(
  instance: string,
  fetchImpl: CheckFetch = fetch as unknown as CheckFetch,
  timeoutMs = 10000,
  /** Cancel from outside (a debounced search superseding a stale check). */
  signal?: AbortSignal,
): Promise<InstanceCheck> {
  const host = instance.trim().toLowerCase();
  if (!HOST_RE.test(host))
    return {
      ok: false,
      instance: host,
      error: `"${instance}" isn't a server address. Use a host like lemmy.world.`,
    };
  const ctrl =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  const onAbort = () => ctrl?.abort();
  if (signal?.aborted) ctrl?.abort();
  else signal?.addEventListener?.("abort", onAbort);
  try {
    const res = await fetchImpl(`https://${host}/api/v3/site`, {
      headers: { "User-Agent": LEMMY_USER_AGENT, Accept: "application/json" },
      signal: ctrl?.signal,
    });
    if (!res.ok)
      return {
        ok: false,
        instance: host,
        error: `${host} answered with HTTP ${res.status} — it may not be a Lemmy server.`,
      };
    const body = (await res.json()) as {
      site_view?: { site?: { name?: unknown } };
    } | null;
    if (!body?.site_view)
      return {
        ok: false,
        instance: host,
        error: `${host} doesn't look like a Lemmy server.`,
      };
    const name = body.site_view.site?.name;
    return {
      ok: true,
      instance: host,
      name: typeof name === "string" ? name : undefined,
      stats: parseInstanceStats(body),
    };
  } catch {
    return {
      ok: false,
      instance: host,
      error: `Couldn't reach ${host}. Check the address and your connection.`,
    };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}

/** HTTP statuses that mean "busy / shielded right now", not "not Lemmy". */
export function isTransientHttpStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 403 || status === 408;
}

export type InstanceProbe =
  | {
      ok: true;
      instance: string;
      /** nodeinfo `software.name` ("lemmy"). */
      software: string;
      stats: Pick<InstanceStats, "mau" | "users">;
      openRegistrations?: boolean;
    }
  | {
      ok: false;
      instance: string;
      /** "network": unreachable; "notLemmy": answered, but isn't Lemmy. */
      reason: "invalid" | "network" | "notLemmy";
      error: string;
    };

/**
 * A light liveness + size check for a Lemmy instance via NodeInfo 2.1
 * (~400 bytes) instead of `/api/v3/site` — which carries every custom emoji
 * and tagline (hexbear.net's is ~1.7 MB and takes seconds). Used for the
 * instance picker's live MAU and to confirm a curated home before saving it.
 * Sends {@link LEMMY_USER_AGENT}. Never throws.
 */
export async function probeLemmyInstance(
  instance: string,
  fetchImpl: CheckFetch = fetch as unknown as CheckFetch,
  timeoutMs = 8000,
  signal?: AbortSignal,
): Promise<InstanceProbe> {
  const host = instance.trim().toLowerCase();
  if (!HOST_RE.test(host))
    return {
      ok: false,
      instance: host,
      reason: "invalid",
      error: `"${instance}" isn't a server address. Use a host like lemmy.world.`,
    };
  const ctrl =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  const onAbort = () => ctrl?.abort();
  if (signal?.aborted) ctrl?.abort();
  else signal?.addEventListener?.("abort", onAbort);
  try {
    const res = await fetchImpl(`https://${host}/nodeinfo/2.1`, {
      headers: { "User-Agent": LEMMY_USER_AGENT, Accept: "application/json" },
      signal: ctrl?.signal,
    });
    if (!res.ok) {
      // A server error, rate limit or a CDN/bot wall (Cloudflare's 403) says
      // the host is busy or shielding itself — not that it isn't Lemmy. Treat
      // those as unreachable so a curated home can still be chosen.
      if (isTransientHttpStatus(res.status))
        return {
          ok: false,
          instance: host,
          reason: "network",
          error: `${host} is busy right now (HTTP ${res.status}). Try again in a moment.`,
        };
      return {
        ok: false,
        instance: host,
        reason: "notLemmy",
        error: `${host} answered with HTTP ${res.status} — it may not be a Lemmy server.`,
      };
    }
    const body = (await res.json()) as {
      software?: { name?: unknown };
      usage?: { users?: { activeMonth?: unknown; total?: unknown } };
      openRegistrations?: unknown;
    } | null;
    const software =
      typeof body?.software?.name === "string"
        ? body.software.name.toLowerCase()
        : "";
    if (software !== "lemmy")
      return {
        ok: false,
        instance: host,
        reason: "notLemmy",
        error: `${host} doesn't look like a Lemmy server.`,
      };
    return {
      ok: true,
      instance: host,
      software,
      stats: {
        mau: num(body?.usage?.users?.activeMonth),
        users: num(body?.usage?.users?.total),
      },
      openRegistrations:
        typeof body?.openRegistrations === "boolean"
          ? body.openRegistrations
          : undefined,
    };
  } catch {
    return {
      ok: false,
      instance: host,
      reason: "network",
      error: `Couldn't reach ${host}. Check the address and your connection.`,
    };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}

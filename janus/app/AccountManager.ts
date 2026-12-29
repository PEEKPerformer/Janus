import {
  hasHome,
  type SourceAdapter,
  type AccountRef,
  type AccountRestriction,
  type SecretBundle,
  type LoginInput,
} from "../core/adapter";
import type { RequestLease } from "../core/requestBudget";
import type { SourceKind } from "../core/ids";
import { NetworkError, NotAuthenticatedError } from "../core/errors";
import { LEMMY_USER_AGENT } from "../sources/lemmy/lemmy-adapter";
import {
  SessionUnconfirmedError,
  isRedditSignedOut,
} from "../sources/reddit/identity";
import { LEGACY_DEFAULT_LEMMY_INSTANCE } from "../sources/lemmy/instanceDirectory";
import {
  loadAccounts,
  loadBrowseInstances,
  loadHomeInstance,
  saveHomeInstance,
  hadAccountStoreBeforeLaunch,
  migrateLegacyIfNeeded,
  migrateRedditAccountsIfNeeded,
  redditAccountsOf,
  saveActiveRedditId,
  updateAccount,
  upsertAccount,
  removeAccount,
  addBrowseInstance,
  removeBrowseInstance as removeStoredBrowseInstance,
  accountId,
  type StoredAccount,
} from "./accountStore";
import {
  invalidateAccountCaches,
  invalidateViewerCaches,
} from "./contentCaches";
import { dropOutboxForAccount } from "./outbox";

/**
 * AccountManager — the unification keystone.
 *
 * Instead of a fixed {reddit, lemmy} pair, Janus keeps a REGISTRY of adapters
 * keyed by origin (`source:instance`). One Reddit adapter (single host) plus one
 * adapter per Lemmy instance the user has an account on OR has chosen to browse,
 * plus Hacker News, which is always there, signed in or not.
 *
 * The single most important method is {@link adapterForEntity}: every read/write
 * resolves to the adapter that OWNS that entity's origin, using the entity's own
 * `source`+`instance`. That's what makes actions correct in a merged feed — a
 * vote on a hexbear post goes through the hexbear account, a vote on a lemmy.ml
 * post through lemmy.ml — without any global "active source" deciding it.
 *
 * Boundary: at most one SIGNED-IN account per `source:instance`. Lemmy and
 * Hacker News: two
 * accounts on the same instance is out of scope. Reddit: any number of
 * accounts are STORED, but exactly one is active at a time — iOS has one
 * shared cookie jar, so the Reddit adapter's session is swapped serially by
 * {@link AccountManager.switchReddit} (user-driven, Apollo-style; never a
 * rotation — every account shares the device's one Reddit request budget).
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
  /** Hacker News. Absent (most tests): the app has none. */
  createHn?: () => SourceAdapter;
}

/**
 * The shared cookie jar as the Reddit account switch needs it. The RN shell
 * injects one over RedditCookies (CookieManager + the Keychain); tests inject
 * a fake. Every method may throw.
 */
export interface RedditSessionJar {
  /**
   * Store the jar's CURRENT Reddit session as `username`'s (Reddit refreshes
   * the cookie, so this runs before every swap-out). Returns the serialized
   * cookie, or null when the jar holds none.
   */
  save(username: string): Promise<string | null>;
  /** Empty the jar of Reddit's session (native store and WebKit's). */
  clear(): Promise<void>;
  /** Put `username`'s stored session into the jar; false when none is stored. */
  install(username: string): Promise<boolean>;
  /** Delete `username`'s stored session. */
  forget(username: string): Promise<void>;
  /** Whether the jar holds a Reddit session at all. */
  hasSession?(): Promise<boolean>;
}

/** A stored Reddit account, as the switcher lists it. */
export interface RedditAccountEntry {
  id: string;
  username: string;
  addedAt: number;
  /** The live, signed-in session is this account's. */
  active: boolean;
  /** Its stored session was refused — sign in again to use it. */
  needsSignIn: boolean;
  /** Reddit locked or suspended it (known once it has been active here). */
  restriction?: AccountRestriction;
}

export type RedditSwitchResult =
  | { ok: true; account: AccountRef }
  | {
      ok: false;
      /**
       * expired: Reddit refused the stored session (marked needs-sign-in);
       * network: couldn't confirm it (offline, rate-limited);
       * busy: earlier Reddit requests didn't settle in time;
       * unknown: no such stored account.
       */
      reason: "expired" | "network" | "busy" | "unknown";
      message: string;
      /** Who the app browses Reddit as afterwards (the previous account, or null). */
      active: AccountRef | null;
    };

/**
 * What asking a server about a launch session came to, when that's news: the
 * session was over, somebody is signed in who wasn't, or only what's known
 * about them is new. What a switch, a sign-in or a sign-out did meanwhile
 * isn't its news: whoever did that says so.
 */
export type SessionNews = "ended" | "changed" | "details";

/** A lease that holds nothing — when no request budget lock is injected. */
const NO_LEASE: RequestLease = { run: (fn) => fn(), release: () => {} };

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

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
  /**
   * The shared cookie jar, for switching / adding / removing Reddit
   * accounts. Absent (tests, fromAdapters): the swap only re-validates.
   */
  redditJar?: RedditSessionJar;
  /**
   * Take Reddit's request budget exclusively for a session swap (see
   * RequestBudget.acquireExclusive): queued requests are refused, in-flight
   * ones finish, and only the swap's own validation goes out until release.
   */
  lockReddit?: () => Promise<RequestLease>;
  /**
   * Demo mode only (`ephemeral`): Reddit accounts to list in the switcher,
   * held in memory. The first is the one the demo adapter starts as.
   */
  seedRedditAccounts?: StoredAccount[];
}

/**
 * A Lemmy restore failure that means "this session is no longer valid" (the
 * server answered and refused it) — as opposed to "couldn't ask" (offline,
 * timeout, 5xx), which must never sign anyone out. Nor does a bare 403: that
 * is the bot wall in front of the instance, not Lemmy, which names its
 * reason. Reddit has its own test, isRedditSignedOut.
 */
export function isAuthRejection(e: unknown): boolean {
  if (e instanceof NotAuthenticatedError) return true;
  return e instanceof NetworkError && e.status === 401;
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

  /**
   * Lemmy and Hacker News accounts whose session is over: still stored,
   * browsed as a guest until you sign in again. See {@link lapsedOn}.
   */
  private lapsed = new Map<AdapterKey, AccountRef>();

  // --- Reddit accounts (many stored, one active) -----------------------------
  /** Stored Reddit accounts (with their secrets), in switcher order. */
  private redditStored: StoredAccount[] = [];
  private redditJar?: RedditSessionJar;
  private lockReddit?: () => Promise<RequestLease>;
  private seedReddit?: StoredAccount[];
  /** Serializes every Reddit session operation (switch, login, removal). */
  private redditOp: Promise<unknown> = Promise.resolve();
  private redditSwapping = 0;
  /**
   * Reddit accounts it has locked or suspended, by lowercase id, as each
   * one's last identity answer said. This session only: it can be lifted.
   */
  private restrictions = new Map<string, AccountRestriction>();
  /** The account to put back if an "add account" login is cancelled. */
  private loginReturnTo: string | null = null;
  /** The login was closed; its last step may still be running. */
  private loginCancelled = false;

  constructor(opts: AccountManagerOptions) {
    this.factories = opts.factories;
    this.defaultLemmyInstance = opts.defaultLemmyInstance.toLowerCase();
    this.legacyLemmyInstance = (
      opts.legacyLemmyInstance ?? LEGACY_DEFAULT_LEMMY_INSTANCE
    ).toLowerCase();
    this.onBeforeRestore = opts.onBeforeRestore;
    this.ephemeral = !!opts.ephemeral;
    this.redditJar = opts.redditJar;
    this.lockReddit = opts.lockReddit;
    this.seedReddit = opts.seedRedditAccounts;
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
    hn?: SourceAdapter;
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
    if (adapters.hn) mgr.addHn(adapters.hn);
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
    const hn = this.factories.createHn?.();
    if (hn) this.addHn(hn);

    if (this.ephemeral) {
      // Demo: exactly the default home, no stored state (see `ephemeral`).
      this.ensureLemmy(this.defaultLemmyInstance);
      this.redditStored = [...(this.seedReddit ?? [])];
      return;
    }

    // Read BEFORE migrateLegacyIfNeeded, which writes the accounts store.
    await this.resolveHome();

    // A keychain failure here (e.g. an unsigned build, a transient Keychain
    // error) must not abort init — that would register Reddit but never any
    // Lemmy adapter, silently halving the app.
    await migrateLegacyIfNeeded().catch(() => {});
    const [migrated, browse] = await Promise.all([
      // A Keychain error: run as before multi-account — the most recently
      // stored Reddit account is the one in the jar.
      migrateRedditAccountsIfNeeded().catch(async () => {
        const accounts = await loadAccounts();
        const reddit = accounts.filter((a) => a.ref.source === "reddit");
        return {
          accounts,
          activeId: reddit.length ? reddit[reddit.length - 1].ref.id : null,
        };
      }),
      loadBrowseInstances(),
    ]);
    const stored = await this.oneLemmyAccountEach(migrated.accounts);
    this.redditStored = redditAccountsOf(stored);

    const lemmyInstances = new Set<string>([
      this.defaultLemmyInstance,
      ...browse.map((i) => i.toLowerCase()),
      ...stored
        .filter((a) => a.ref.source === "lemmy")
        .map((a) => a.ref.instance.toLowerCase()),
    ]);
    for (const inst of lemmyInstances) this.ensureLemmy(inst);

    // Reddit: only the ACTIVE account is restored — the jar holds one
    // session. The others stay listed for the switcher, untouched.
    const activeReddit = this.redditStored.find(
      (a) =>
        !a.needsSignIn &&
        migrated.activeId !== null &&
        sameId(a.ref.id, migrated.activeId),
    );
    await Promise.all([
      ...stored
        .filter((acc) => acc.ref.source !== "reddit")
        .map((acc) =>
          acc.needsSignIn
            ? this.holdLapsed(acc)
            : this.launchAs(acc, () => this.restoreStored(acc)),
        ),
      activeReddit
        ? this.launchAs(activeReddit, () => this.confirmReddit(activeReddit))
        : this.settleRedditGuest(),
    ]);
  }

  /**
   * There is one adapter per Lemmy instance, so one account. Signing in as
   * someone else without logging out used to leave both stored, and both then
   * signed in to it: the token was one's and the name could be the other's.
   * Keep the one added last, and forget the rest.
   */
  private async oneLemmyAccountEach(
    accounts: StoredAccount[],
  ): Promise<StoredAccount[]> {
    const keep = new Map<string, StoredAccount>();
    for (const acc of accounts) {
      if (acc.ref.source !== "lemmy") continue;
      const instance = acc.ref.instance.toLowerCase();
      const other = keep.get(instance);
      const later =
        !other ||
        (!!acc.needsSignIn === !!other.needsSignIn
          ? (acc.addedAt ?? 0) >= (other.addedAt ?? 0)
          : !acc.needsSignIn);
      if (later) keep.set(instance, acc);
    }
    const extra = accounts.filter(
      (a) =>
        a.ref.source === "lemmy" &&
        keep.get(a.ref.instance.toLowerCase()) !== a,
    );
    for (const { ref } of extra) {
      await removeAccount(ref.id).catch(() => {});
      invalidateAccountCaches(ref.id);
      dropOutboxForAccount(ref.id);
    }
    return accounts.filter((a) => !extra.includes(a));
  }

  /**
   * Launch signed in from the stored identity at once, and ask the server
   * about the session afterwards ({@link confirmSessions}): the app opens on
   * its cached feed instead of waiting on a network round trip, which on a
   * bad connection took many seconds. An adapter that can't sign in without
   * the network is restored before the UI, as before.
   */
  private async launchAs(
    acc: StoredAccount,
    confirm: () => Promise<SessionNews | null>,
  ): Promise<void> {
    const adapter = this.registry.get(
      adapterKey(acc.ref.source, acc.ref.instance),
    );
    try {
      if (adapter?.restoreOffline) {
        if (this.onBeforeRestore) await this.onBeforeRestore(acc.ref);
        if (!adapter.restoreOffline(acc.secret, acc.ref).isGuest) {
          this.toConfirm.push({ acc, confirm });
          return;
        }
      }
    } catch {
      /* fall through: restore it now */
    }
    if (acc.ref.source === "reddit") await this.restoreActiveReddit(acc);
    else await this.restoreStored(acc);
  }

  /** Launch sign-ins the server hasn't been asked about yet. */
  private toConfirm: {
    acc: StoredAccount;
    confirm: () => Promise<SessionNews | null>;
  }[] = [];

  /**
   * Ask each server about the sessions init() took on trust. `onNews` hears
   * about an account as soon as its own server has answered: one that takes
   * a minute mustn't hold back that another account is already signed out.
   * Resolves once every server has. `changed`: who is signed in did, so
   * what's on screen was read as somebody else. Never throws; asks once per
   * launch.
   */
  async confirmSessions(
    onNews?: (news: SessionNews, account: AccountRef) => void,
  ): Promise<{ changed: boolean; ended: AccountRef[] }> {
    const due = this.toConfirm;
    this.toConfirm = [];
    let changed = false;
    const ended: AccountRef[] = [];
    await Promise.all(
      due.map(async ({ acc, confirm }) => {
        const news = await confirm().catch(() => null);
        if (!news) return;
        if (news !== "details") changed = true;
        if (news === "ended") ended.push(acc.ref);
        onNews?.(news, acc.ref);
      }),
    );
    return { changed, ended };
  }

  /**
   * Ask Reddit about the session the app launched with. `recovered`: the
   * account was stored as signed out, so a yes is stored too.
   */
  private async confirmReddit(
    acc: StoredAccount,
    recovered = false,
  ): Promise<SessionNews | null> {
    const adapter = this.reddit();
    // A switch, a sign-in or a sign-out since launch: not our session now.
    const still = () =>
      !adapter.account.isGuest &&
      sameId(adapter.account.id, acc.ref.id) &&
      !this.isSwitchingReddit();
    if (!adapter.confirmSession || !still()) return null;
    const limit = () => this.restrictions.get(acc.ref.id.toLowerCase());
    const before = limit();
    let over = false;
    try {
      const who = await adapter.confirmSession();
      over = who.isGuest || !sameId(who.username, acc.ref.username);
      if (!over) this.noteRestriction(who);
    } catch (e) {
      over = isRedditSignedOut(e);
      if (!over) return null; // couldn't ask: nothing learned
    }
    return this.withRedditLock(async () => {
      if (!still()) return null;
      if (over) {
        await this.endRedditSession(acc);
        return "ended";
      }
      await this.redditJar?.save(acc.ref.username).catch(() => null);
      if (recovered) {
        if (!this.ephemeral)
          await updateAccount(acc.ref.id, { needsSignIn: false }).catch(
            () => {},
          );
        await this.persistActiveReddit(acc.ref.id);
      }
      return limit() === before ? null : "details";
    });
  }

  /** Reddit said this session is over: browse as a guest until a new sign-in. */
  private async endRedditSession(acc: StoredAccount): Promise<void> {
    await this.reddit()
      .logout()
      .catch(() => {});
    await this.markRedditNeedsSignIn(acc.ref.id);
    await this.clearStraySession();
  }

  /**
   * Launching with no active Reddit account.
   *  - One that a build before 0.7.18 marked "sign in again" may be fine: it
   *    read any 403 as a dead session. Launch as the last one added, from
   *    its stored session, rather than make the user sign in by hand;
   *    confirmSessions settles it. Only Reddit's own word
   *    (`sessionRefused`) rules one out.
   *  - Those builds could also leave nobody active without marking anyone,
   *    when a sign-in or a switch failed and going back did too. The only
   *    account there is can only be the one that was in use. With several it
   *    could be any, and votes must not go out as the wrong one: that's left
   *    to a tap in the switcher.
   *  - Otherwise the jar must not hold a session either: every read by the
   *    guest would go out as somebody, and the app API refuses that mix, so
   *    Reddit would show nothing at all.
   */
  private async settleRedditGuest(): Promise<void> {
    const accounts = this.redditStored;
    const doubtful =
      accounts.filter((a) => a.needsSignIn && !a.sessionRefused).pop() ??
      accounts.find((a) => accounts.length === 1 && !a.needsSignIn);
    if (doubtful) {
      delete doubtful.needsSignIn;
      await this.launchAs(doubtful, () => this.confirmReddit(doubtful, true));
      if (!this.reddit().account.isGuest) return;
    }
    await this.clearStraySession();
  }

  /** Empty the jar of a session no signed-in account stands behind. */
  private async clearStraySession(): Promise<void> {
    const jar = this.redditJar;
    if (!jar?.hasSession || !this.reddit().account.isGuest) return;
    try {
      if (await jar.hasSession()) await jar.clear();
    } catch {
      /* best-effort: signing in clears it again */
    }
  }

  /**
   * Cold-launch restore of the active Reddit account. Unlike a Lemmy
   * account, a refused session isn't forgotten: it's marked needs-sign-in
   * (the user may have several Reddit accounts and should see which one
   * lapsed), its caches are dropped, and Reddit runs as a guest.
   */
  private async restoreActiveReddit(acc: StoredAccount): Promise<void> {
    const adapter = this.reddit();
    try {
      if (this.onBeforeRestore) await this.onBeforeRestore(acc.ref);
      const account = await adapter.restore(acc.secret);
      if (account.isGuest || !sameId(account.username, acc.ref.username)) {
        await this.endRedditSession(acc);
        return;
      }
      this.noteRestriction(account);
      // Reddit renews the cookie as it's used; keep the newest one stored,
      // so a later switch or reinstall doesn't put an old one back.
      await this.redditJar?.save(acc.ref.username).catch(() => null);
    } catch (e) {
      if (isRedditSignedOut(e)) {
        await this.endRedditSession(acc);
        return;
      }
      // Couldn't ask (offline cold start): keep it signed in from the stored
      // identity, exactly like a Lemmy account (see restoreStored).
      try {
        adapter.restoreOffline?.(acc.secret, acc.ref);
      } catch {
        /* stays guest this session */
      }
    }
  }

  private async restoreStored(acc: StoredAccount): Promise<SessionNews | null> {
    const adapter = this.registry.get(
      adapterKey(acc.ref.source, acc.ref.instance),
    );
    if (!adapter) return null;
    const before = adapter.account;
    try {
      if (this.onBeforeRestore) await this.onBeforeRestore(acc.ref);
      const account = await adapter.restore(acc.secret);
      if (account.isGuest) return await this.endLemmySession(acc);
      // Somebody else signed in by hand while this waited.
      if (!sameId(account.username, acc.ref.username)) return null;
      const { id, avatarUrl, displayName } = acc.ref;
      if (
        account.id === id &&
        account.avatarUrl === avatarUrl &&
        account.displayName === displayName
      )
        return null;
      // The next launch starts from what's stored: left as it was, this
      // would be news every time.
      await updateAccount(id, { ref: account }).catch(() => {});
      // An install from before accounts had numbers in their ids.
      return account.id === id ? "details" : "changed";
    } catch (e) {
      // Signed in or out by hand while this waited: that stands.
      if (adapter.account !== before) return null;
      if (isAuthRejection(e)) {
        await adapter.logout().catch(() => {});
        return this.endLemmySession(acc);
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
      return null;
    }
  }

  /**
   * The server refused the stored session. What was read with it goes; the
   * account stays listed, marked, so you can see who to sign in as. The token
   * is kept as well: a server that is only having a bad day refuses good ones
   * too, so the next launch asks once more ({@link holdLapsed}).
   */
  private async endLemmySession(
    acc: StoredAccount,
  ): Promise<SessionNews | null> {
    const stored = await loadAccounts();
    // Logged out while the server was being asked: nothing to remember.
    if (!stored.some((a) => a.ref.id === acc.ref.id)) return null;
    this.lapsed.set(keyForEntity(acc.ref), acc.ref);
    invalidateAccountCaches(acc.ref.id);
    await updateAccount(acc.ref.id, { needsSignIn: true }).catch(() => {});
    return "ended";
  }

  /**
   * Launch with a session that was refused before: as a guest, and asking the
   * server a second time behind the UI. A second no is final.
   */
  private async holdLapsed(acc: StoredAccount): Promise<void> {
    const key = keyForEntity(acc.ref);
    this.lapsed.set(key, acc.ref);
    if (acc.sessionRefused) return;
    const confirm = async (): Promise<SessionNews | null> => {
      const adapter = this.registry.get(key);
      if (!adapter?.account.isGuest) return null; // signed in meanwhile
      let refused = false;
      try {
        refused = (await adapter.restore(acc.secret)).isGuest;
      } catch (e) {
        // Nothing to undo: a restore that fails has signed nobody in.
        if (!isAuthRejection(e)) return null; // couldn't ask: next launch does
        refused = true;
      }
      // Somebody signed in by hand while this waited: that settled it.
      const { username, isGuest } = adapter.account;
      if (refused ? !isGuest : !sameId(username, acc.ref.username)) return null;
      await updateAccount(
        acc.ref.id,
        refused ? { sessionRefused: true } : { needsSignIn: false },
      ).catch(() => {});
      if (refused) return null;
      this.lapsed.delete(key);
      return "changed";
    };
    this.toConfirm.push({ acc, confirm });
  }

  /**
   * Whose session ended on a Lemmy instance or Hacker News, while nobody has
   * signed in there since.
   */
  lapsedOn(at: {
    source: SourceKind;
    instance: string;
  }): AccountRef | undefined {
    const key = keyForEntity(at);
    const guest = this.registry.get(key)?.account.isGuest;
    return guest ? this.lapsed.get(key) : undefined;
  }

  lapsedLemmy(instance: string): AccountRef | undefined {
    return this.lapsedOn({ source: "lemmy", instance });
  }

  /** Stop remembering an account whose session ended. */
  async forgetLapsed(gone: AccountRef | undefined): Promise<void> {
    if (!gone || !this.lapsed.delete(keyForEntity(gone))) return;
    await removeAccount(gone.id);
    dropOutboxForAccount(gone.id);
  }

  async forgetLapsedLemmy(instance: string): Promise<void> {
    await this.forgetLapsed(this.lapsedLemmy(instance));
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

  private hnKey: AdapterKey | null = null;
  private addHn(adapter: SourceAdapter): void {
    this.hnKey = adapterKey(adapter.source, adapter.instance);
    this.registry.set(this.hnKey, adapter);
  }

  /**
   * Hacker News, whatever the settings say: turning it off hides it from the
   * drawer, search and feeds, but a link to it still opens here. Undefined
   * only where a test has none.
   */
  hn(): SourceAdapter | undefined {
    return this.hnKey ? this.registry.get(this.hnKey) : undefined;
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
    // Never Reddit's: it would look the number up as one of its own ids.
    if (e.source === "hn") {
      const hn = this.hn();
      if (!hn) throw new Error("No Hacker News adapter");
      return hn;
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

  /**
   * Every adapter signed in to an account that has a home of its own: the
   * fan-out set for "Subscribed", the inbox, and whatever else follows from
   * having one. Not Hacker News, where an account only votes and replies;
   * ask {@link hn} about that one.
   */
  signedInAdapters(): SourceAdapter[] {
    return this.allAdapters().filter(hasHome);
  }

  /** Everyone signed in, on every network. */
  accounts(): AccountRef[] {
    return this.allAdapters()
      .map((a) => a.account)
      .filter((a) => !a.isGuest);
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
   * A previous home with an account is always kept. Throws if the home can't be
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
    if (prevAdapter && (!prevAdapter.account.isGuest || this.lapsedLemmy(prev)))
      return adapter;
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
    // Or its stored account would bring the instance back at the next launch.
    await this.forgetLapsedLemmy(inst);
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
    if (account.source === "reddit") {
      await this.rememberReddit(account, secret);
      return;
    }
    if (account.source === "lemmy") this.ensureLemmy(account.instance);
    await this.dropReplaced(account);
    if (!this.ephemeral) await upsertAccount({ ref: account, secret });
    if (account.source === "lemmy") await addBrowseInstance(account.instance);
    // What was read there as a guest says you follow nothing and voted on
    // nothing.
    invalidateViewerCaches();
  }

  /**
   * One account per instance: forget the one this sign-in replaces. Left
   * stored, both would sign in at the next launch and the older one could
   * win.
   */
  private async dropReplaced(account: AccountRef): Promise<void> {
    const stored = await loadAccounts().catch(() => [] as StoredAccount[]);
    for (const { ref } of stored) {
      if (
        ref.source !== account.source ||
        !sameId(ref.instance, account.instance) ||
        sameId(ref.id, account.id)
      )
        continue;
      await removeAccount(ref.id);
      invalidateAccountCaches(ref.id);
      dropOutboxForAccount(ref.id);
    }
  }

  /**
   * Log out a single account; its adapter reverts to guest for that origin.
   * A Reddit account is removed from the device entirely (its stored
   * session, caches and queued actions) — see {@link removeReddit}.
   */
  async logout(account: AccountRef): Promise<void> {
    if (account.source === "reddit") {
      await this.removeReddit(account.id);
      return;
    }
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
    this.lapsed.delete(keyForEntity(account));
    // Its feeds, profile/Saved and inbox must never paint for anyone else.
    invalidateAccountCaches(account.id);
    dropOutboxForAccount(account.id);
  }

  // --- Reddit: many accounts, one active ---------------------------------------

  /**
   * Every stored Reddit account in switcher order, with which one is live.
   * The live adapter's account is included even when it isn't stored (test
   * managers built with {@link fromAdapters}).
   */
  redditAccounts(): RedditAccountEntry[] {
    const live = this.registry.get(this.redditKeyCache ?? "")?.account;
    const liveId = live && !live.isGuest ? live.id : null;
    const list: RedditAccountEntry[] = this.redditStored.map((a) => ({
      id: a.ref.id,
      username: a.ref.username,
      addedAt: a.addedAt ?? 0,
      active: liveId !== null && sameId(a.ref.id, liveId),
      needsSignIn: !!a.needsSignIn,
      restriction: this.restrictions.get(a.ref.id.toLowerCase()),
    }));
    if (live && liveId && !list.some((e) => e.active))
      list.push({
        id: live.id,
        username: live.username,
        addedAt: Number.MAX_SAFE_INTEGER,
        active: true,
        needsSignIn: false,
      });
    return list;
  }

  /** A Reddit session swap (switch / add / remove) is underway. */
  isSwitchingReddit(): boolean {
    return this.redditSwapping > 0;
  }

  private findReddit(idOrUsername: string): StoredAccount | undefined {
    const key = idOrUsername.toLowerCase();
    return this.redditStored.find(
      (a) =>
        a.ref.id.toLowerCase() === key || a.ref.username.toLowerCase() === key,
    );
  }

  /** Run `fn` after every earlier Reddit session operation has finished. */
  private withRedditLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.redditOp.then(fn, fn);
    this.redditOp = run.catch(() => {});
    return run;
  }

  private async takeRedditLease(): Promise<RequestLease> {
    return this.lockReddit ? this.lockReddit() : NO_LEASE;
  }

  /** Run `fn` with {@link isSwitchingReddit} raised. */
  private async swapping<T>(fn: () => Promise<T>): Promise<T> {
    this.redditSwapping++;
    try {
      return await fn();
    } finally {
      this.redditSwapping--;
    }
  }

  private noteRestriction({ id, restriction }: AccountRef): void {
    if (restriction) this.restrictions.set(id.toLowerCase(), restriction);
    else this.restrictions.delete(id.toLowerCase());
  }

  private async persistActiveReddit(id: string | null): Promise<void> {
    if (this.ephemeral) return;
    await saveActiveRedditId(id).catch(() => {});
  }

  /** Store (or refresh) a signed-in Reddit account and make it the active one. */
  private async rememberReddit(
    { restriction: _, ...account }: AccountRef,
    secret: SecretBundle,
  ): Promise<void> {
    const i = this.redditStored.findIndex((a) => sameId(a.ref.id, account.id));
    const entry: StoredAccount = {
      ref: account,
      secret,
      addedAt: i >= 0 ? this.redditStored[i].addedAt : Date.now(),
    };
    if (i >= 0) this.redditStored[i] = entry;
    else this.redditStored.push(entry);
    if (!this.ephemeral) await upsertAccount(entry);
    await this.persistActiveReddit(account.id);
  }

  /** The stored session works after all. */
  private async clearNeedsSignIn(entry: StoredAccount): Promise<void> {
    if (!entry.needsSignIn && !entry.sessionRefused) return;
    delete entry.needsSignIn;
    delete entry.sessionRefused;
    if (!this.ephemeral)
      await updateAccount(entry.ref.id, {
        needsSignIn: false,
        sessionRefused: false,
      }).catch(() => {});
  }

  private async markRedditNeedsSignIn(id: string): Promise<void> {
    const entry = this.findReddit(id);
    if (entry) {
      entry.needsSignIn = true;
      entry.sessionRefused = true;
    }
    // Its feeds, inbox and Saved were fetched with a session that's dead.
    invalidateAccountCaches(id);
    if (!this.ephemeral) {
      await updateAccount(id, {
        needsSignIn: true,
        sessionRefused: true,
      }).catch(() => {});
      await this.persistActiveReddit(null);
    }
  }

  /**
   * Put a previously-active account back (a failed switch, a cancelled
   * login): install its session and re-validate; if Reddit can't be reached,
   * sign in from the stored identity like an offline cold start. Must run
   * inside a lease (the jar is being changed). Returns who it ended up as.
   */
  private async reinstateReddit(
    prev: StoredAccount,
    lease: RequestLease,
  ): Promise<AccountRef | null> {
    const adapter = this.reddit();
    const jar = this.redditJar;
    try {
      if (jar && !(await jar.install(prev.ref.username))) return null;
      const back = await lease.run(() => adapter.restore(prev.secret));
      if (!back.isGuest && sameId(back.username, prev.ref.username))
        return back;
    } catch (e) {
      if (!isRedditSignedOut(e)) {
        try {
          const back = adapter.restoreOffline?.(prev.secret, prev.ref);
          if (back && !back.isGuest) return back;
        } catch {
          /* fall through: guest */
        }
      }
    }
    if (jar) await jar.clear().catch(() => {});
    await adapter.logout().catch(() => {});
    return null;
  }

  /**
   * Switch the app's Reddit session to `idOrUsername` — the serial swap:
   *  1. take Reddit's request budget exclusively (queued requests refused,
   *     in-flight ones drained — none can go out with a half-swapped jar);
   *  2. save the outgoing account's (refreshed) session cookie;
   *  3. clear the jar, drop the adapter to guest;
   *  4. install the target's stored session and validate it (`/user/me`,
   *     the only request allowed through) AS the target;
   *  5. release. Screens refetch on the accountVersion bump that follows;
   *     every per-account cache is keyed by the active account's id.
   * An expired session marks the target needs-sign-in and puts the previous
   * account back; so does an unreachable Reddit (without the mark). Serialized
   * with every other Reddit session operation. Foreground only — background
   * work (the inbox poller, background fetch) never swaps sessions.
   */
  switchReddit(idOrUsername: string): Promise<RedditSwitchResult> {
    return this.withRedditLock(() =>
      this.swapping(() => this.doSwitchReddit(idOrUsername)),
    );
  }

  private async doSwitchReddit(
    idOrUsername: string,
  ): Promise<RedditSwitchResult> {
    const adapter = this.reddit();
    const current = adapter.account.isGuest ? null : adapter.account;
    const target = this.findReddit(idOrUsername);
    if (!target)
      return {
        ok: false,
        reason: "unknown",
        message: `${idOrUsername} isn't signed in on this device.`,
        active: current,
      };
    if (current && sameId(current.id, target.ref.id))
      return { ok: true, account: current };
    const prev = current ? this.findReddit(current.id) : undefined;

    let lease: RequestLease;
    try {
      lease = await this.takeRedditLease();
    } catch {
      return {
        ok: false,
        reason: "busy",
        message: "Reddit is still answering earlier requests. Try again.",
        active: current,
      };
    }
    const jar = this.redditJar;
    try {
      // The outgoing session's latest cookie (Reddit refreshes it).
      if (prev && jar) await jar.save(prev.ref.username).catch(() => null);
      if (jar) await jar.clear();
      await adapter.logout().catch(() => {});

      let outcome: "ok" | "expired" | "network" = "ok";
      if (jar && !(await jar.install(target.ref.username))) outcome = "expired";
      else {
        try {
          const now = await lease.run(() => adapter.restore(target.secret));
          if (now.isGuest || !sameId(now.username, target.ref.username))
            outcome = "expired";
          else this.noteRestriction(now);
        } catch (e) {
          // Reddit is there but no route would say whose session this is:
          // it's the one stored for this account, so go by that.
          const trusted =
            e instanceof SessionUnconfirmedError &&
            adapter.restoreOffline?.(target.secret, target.ref);
          if (!trusted || trusted.isGuest)
            outcome = isRedditSignedOut(e) ? "expired" : "network";
        }
      }

      if (outcome === "ok") {
        if (jar) await jar.save(target.ref.username).catch(() => null);
        await this.clearNeedsSignIn(target);
        await this.persistActiveReddit(target.ref.id);
        // Comment pages and community About pages aren't keyed by account
        // but carry the viewer's votes / subscriptions.
        invalidateViewerCaches();
        return { ok: true, account: adapter.account };
      }

      // Failed: undo — back to the previous account (or guest).
      if (outcome === "expired")
        await this.markRedditNeedsSignIn(target.ref.id);
      if (jar) await jar.clear().catch(() => {});
      await adapter.logout().catch(() => {});
      const back = prev ? await this.reinstateReddit(prev, lease) : null;
      await this.persistActiveReddit(back ? back.id : null);
      return {
        ok: false,
        reason: outcome,
        message:
          outcome === "expired"
            ? `u/${target.ref.username}'s session has expired. Sign in to it again.`
            : `Couldn't reach Reddit to switch to u/${target.ref.username}.`,
        active: back,
      };
    } finally {
      lease.release();
    }
  }

  /**
   * Before the Reddit login WebView opens ("Add account"): save the active
   * account's session, then empty the jar so the WebView starts signed out
   * (otherwise Reddit's /login redirects straight back in as the current
   * account). The adapter browses as a guest until the login completes or
   * {@link cancelRedditLogin} puts the previous account back.
   */
  prepareRedditLogin(): Promise<void> {
    return this.withRedditLock(() =>
      this.swapping(async () => {
        const adapter = this.reddit();
        const current = adapter.account.isGuest ? null : adapter.account;
        const lease = await this.takeRedditLease();
        try {
          if (current && this.redditJar)
            await this.redditJar.save(current.username).catch(() => null);
          // "Sign in again" prepares once more, as the guest by then: whoever
          // was active when the login opened is still who to put back.
          if (current) this.loginReturnTo = current.id;
          if (this.redditJar) await this.redditJar.clear();
          await adapter.logout().catch(() => {});
        } finally {
          lease.release();
        }
      }),
    );
  }

  /**
   * The login WebView has put a new `reddit_session` in the jar: validate it
   * (inside a lease, so nothing else rides the fresh cookie mid-check), store
   * it, and make the new account the active one.
   */
  completeRedditLogin(input: LoginInput): Promise<AccountRef> {
    this.loginCancelled = false;
    return this.withRedditLock(() =>
      this.swapping(async () => {
        const adapter = this.reddit();
        const lease = await this.takeRedditLease().catch(() => NO_LEASE);
        try {
          const { account, secret } = await lease.run(() =>
            adapter.completeLogin(input),
          );
          const saved = this.redditJar
            ? await this.redditJar.save(account.username).catch(() => null)
            : null;
          const stored: SecretBundle =
            secret.source === "reddit" && saved
              ? { ...secret, sessionCookie: saved }
              : secret;
          // Closed meanwhile: cancelRedditLogin, next in line, needs it.
          if (!this.loginCancelled) this.loginReturnTo = null;
          await this.rememberReddit(account, stored);
          this.noteRestriction(account);
          invalidateViewerCaches();
          return account;
        } finally {
          lease.release();
        }
      }),
    );
  }

  /**
   * The login was closed without signing in: put back the account that was
   * active before {@link prepareRedditLogin}. Closed during its last step,
   * the sign-in may still go through: that account is kept in the list, and
   * you go on as the one you were. Returns who Reddit browses as.
   */
  cancelRedditLogin(): Promise<AccountRef | null> {
    this.loginCancelled = true;
    return this.withRedditLock(() =>
      this.swapping(async () => {
        const adapter = this.reddit();
        const backId = this.loginReturnTo;
        this.loginReturnTo = null;
        const prev = backId ? this.findReddit(backId) : undefined;
        if (!adapter.account.isGuest) {
          if (prev) await this.doSwitchReddit(prev.ref.id);
          return adapter.account.isGuest ? null : adapter.account;
        }
        if (!prev) {
          // A sign-in that got its cookie and then failed leaves it behind.
          await this.clearStraySession();
          return null;
        }
        const lease = await this.takeRedditLease().catch(() => NO_LEASE);
        try {
          if (this.redditJar) await this.redditJar.clear().catch(() => {});
          const back = await this.reinstateReddit(prev, lease);
          await this.persistActiveReddit(back ? back.id : null);
          return back;
        } finally {
          lease.release();
        }
      }),
    );
  }

  /**
   * Remove a Reddit account from this device: sign the adapter out if it's
   * the active one (jar emptied under a lease), delete its stored session,
   * its caches and its queued (outbox) actions. Doesn't switch to another
   * account — the caller decides (and says so).
   */
  removeReddit(id: string): Promise<{ wasActive: boolean }> {
    return this.withRedditLock(() =>
      this.swapping(async () => {
        const adapter = this.reddit();
        const entry = this.findReddit(id);
        const username =
          entry?.ref.username ??
          (sameId(adapter.account.id, id) ? adapter.account.username : null);
        const wasActive =
          !adapter.account.isGuest && sameId(adapter.account.id, id);
        if (wasActive) {
          const lease = await this.takeRedditLease().catch(() => NO_LEASE);
          try {
            if (this.redditJar) await this.redditJar.clear().catch(() => {});
            await adapter.logout().catch(() => {});
          } finally {
            lease.release();
          }
          await this.persistActiveReddit(null);
        }
        if (username && this.redditJar)
          await this.redditJar.forget(username).catch(() => {});
        this.redditStored = this.redditStored.filter(
          (a) => !sameId(a.ref.id, id),
        );
        if (!this.ephemeral) await removeAccount(id);
        invalidateAccountCaches(id);
        dropOutboxForAccount(id);
        return { wasActive };
      }),
    );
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

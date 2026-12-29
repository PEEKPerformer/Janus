import * as SecureStore from "expo-secure-store";
import type { AccountRef, SecretBundle } from "../core/adapter";
import { buildId, type JanusId, type SourceKind } from "../core/ids";

/**
 * Multi-account persistence. Janus can hold several identities at once — any
 * number of Reddit accounts (one ACTIVE at a time: iOS has one shared cookie
 * jar, so switching is a serial swap — see AccountManager.switchReddit), one
 * account per Lemmy instance (hexbear.net, lemmy.ml, …) and one on Hacker
 * News — so the device
 * Keychain stores an ARRAY of accounts, not a single session.
 *
 * Each account pairs a public-ish {@link AccountRef} (who/where) with its
 * opaque {@link SecretBundle} (the JWT or session cookie). The whole list lives
 * under one key; an explicit `version` lets us migrate the shape later.
 *
 * Browse instances are stored separately: Lemmy lets you read an instance
 * without an account, so we remember which instances the user has chosen to
 * browse even when logged out (the Fediverse has no single home).
 */

export interface StoredAccount {
  ref: AccountRef;
  secret: SecretBundle;
  /**
   * When the account was first added (ms) — orders the Reddit switcher.
   * Backfilled with small ordinals for entries from before multi-account.
   */
  addedAt?: number;
  /**
   * Its stored session was refused (expired, or signed out on the web).
   * Kept in the list so the user can sign in again; never activated.
   */
  needsSignIn?: boolean;
  /**
   * Lemmy: it was refused again at the next launch, so it isn't tried any
   * more. Reddit: Reddit itself said that session is over. Absent on accounts builds before
   * 0.7.18 marked `needsSignIn`, which also did so when Reddit merely refused
   * an endpoint: those get another try at launch.
   */
  sessionRefused?: boolean;
}

const ACCOUNTS_KEY = "janus.accounts.v1";
const INSTANCES_KEY = "janus.lemmyInstances.v1";
/**
 * The persisted Lemmy home: the always-registered instance the guest feed
 * reads and onboarding's "Pick a home" step writes. Absent on installs from
 * before it existed (AccountManager.init migrates those to lemmy.ml).
 */
const HOME_KEY = "janus.lemmyHome.v1";
/**
 * Which stored Reddit account the app browses as: `{"id": <account id> | null}`.
 * Absent on installs from before multi-account Reddit (see
 * {@link migrateRedditAccountsIfNeeded}).
 */
const REDDIT_ACTIVE_KEY = "janus.redditActive.v1";

// Legacy single-session keys (pre-multi-account). Migrated once, then left
// alone — clearing them is unnecessary because migration is guarded on the new
// key being absent.
const LEGACY_SESSION_KEY = "lemmySession";
const LEGACY_INSTANCE_KEY = "lemmyInstance";

/** Canonical account id, e.g. "lemmy:hexbear.net:user:alice". */
export function accountId(
  source: SourceKind,
  instance: string,
  username: string,
): JanusId {
  return buildId({
    source,
    instance: instance.toLowerCase(),
    kind: "user",
    nativeId: username.toLowerCase(),
  });
}

const SOURCES: readonly SourceKind[] = ["reddit", "lemmy", "hn"];

function isStoredAccount(v: unknown): v is StoredAccount {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  const ref = a.ref as Record<string, unknown> | undefined;
  const secret = a.secret as Record<string, unknown> | undefined;
  return (
    !!ref &&
    typeof ref.id === "string" &&
    SOURCES.includes(ref.source as SourceKind) &&
    typeof ref.instance === "string" &&
    !!secret &&
    secret.source === ref.source
  );
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await SecureStore.getItemAsync(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function loadAccounts(): Promise<StoredAccount[]> {
  const parsed = await readJson<unknown>(ACCOUNTS_KEY, []);
  return Array.isArray(parsed) ? parsed.filter(isStoredAccount) : [];
}

async function writeAccounts(list: StoredAccount[]): Promise<void> {
  await SecureStore.setItemAsync(ACCOUNTS_KEY, JSON.stringify(list));
}

let lastEdit: Promise<unknown> = Promise.resolve();
/**
 * Change the stored list, one change at a time: launch settles every
 * account's session at once, and two that each read the list before the
 * other wrote it would lose a change.
 */
function editAccounts(
  change: (list: StoredAccount[]) => StoredAccount[] | null,
): Promise<void> {
  const edit = lastEdit.then(async () => {
    const next = change(await loadAccounts());
    if (next) await writeAccounts(next);
  });
  lastEdit = edit.catch(() => {});
  return edit;
}

/**
 * Add or replace an account (keyed by ref.id), then persist. A replaced entry
 * keeps its place and `addedAt`; a fresh sign-in clears `needsSignIn` unless
 * the caller sets it.
 */
export async function upsertAccount(
  account: StoredAccount,
  now: number = Date.now(),
): Promise<void> {
  await editAccounts((list) => {
    const i = list.findIndex((a) => a.ref.id === account.ref.id);
    const merged: StoredAccount = {
      ...account,
      addedAt: account.addedAt ?? (i >= 0 ? list[i].addedAt : undefined) ?? now,
    };
    const next = [...list];
    if (i >= 0) next[i] = merged;
    else next.push(merged);
    return next;
  });
}

/** Patch a stored account in place (no-op when it's gone). */
export async function updateAccount(
  id: string,
  patch: Partial<
    Pick<StoredAccount, "ref" | "secret" | "needsSignIn" | "sessionRefused">
  >,
): Promise<void> {
  await editAccounts((list) => {
    const i = list.findIndex((a) => a.ref.id === id);
    if (i < 0) return null;
    const next = [...list];
    next[i] = { ...next[i], ...patch };
    if (!next[i].needsSignIn) delete next[i].needsSignIn;
    if (!next[i].sessionRefused) delete next[i].sessionRefused;
    return next;
  });
}

/** The stored Reddit accounts in switcher order (oldest added first). */
export function redditAccountsOf(list: StoredAccount[]): StoredAccount[] {
  return list
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => a.ref.source === "reddit")
    .sort((x, y) => (x.a.addedAt ?? 0) - (y.a.addedAt ?? 0) || x.i - y.i)
    .map(({ a }) => a);
}

/**
 * The active Reddit account id: a string, null (stored: none active), or
 * undefined (never stored — a pre-multi-account install). Never throws.
 */
export async function loadActiveRedditId(): Promise<string | null | undefined> {
  const parsed = await readJson<unknown>(REDDIT_ACTIVE_KEY, undefined);
  if (!parsed || typeof parsed !== "object") return undefined;
  const id = (parsed as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
}

export async function saveActiveRedditId(id: string | null): Promise<void> {
  await SecureStore.setItemAsync(REDDIT_ACTIVE_KEY, JSON.stringify({ id }));
}

/**
 * One-time move to multi-account Reddit. Before it, the store held at most
 * one Reddit account in practice — but signing in as someone else appended a
 * second entry (keyed by a different id) without removing the first, and the
 * jar held the LAST one's session. So, when no active id was ever stored:
 *  - entries without `addedAt` get ordinals (their stored order), and
 *  - the most recently stored Reddit entry becomes active.
 * Idempotent: guarded on the active key existing. Returns the result.
 */
export async function migrateRedditAccountsIfNeeded(): Promise<{
  accounts: StoredAccount[];
  activeId: string | null;
}> {
  const list = await loadAccounts();
  const stored = await loadActiveRedditId();
  if (stored !== undefined) return { accounts: list, activeId: stored };
  let ordinal = 0;
  const next = list.map((a) =>
    a.addedAt === undefined ? { ...a, addedAt: ordinal++ } : a,
  );
  const reddit = next.filter((a) => a.ref.source === "reddit");
  const activeId = reddit.length ? reddit[reddit.length - 1].ref.id : null;
  if (ordinal > 0) await writeAccounts(next);
  await saveActiveRedditId(activeId);
  return { accounts: next, activeId };
}

export async function removeAccount(id: string): Promise<void> {
  await editAccounts((list) => list.filter((a) => a.ref.id !== id));
}

export async function loadBrowseInstances(): Promise<string[]> {
  const parsed = await readJson<unknown>(INSTANCES_KEY, []);
  return Array.isArray(parsed)
    ? parsed.filter((s): s is string => typeof s === "string")
    : [];
}

export async function saveBrowseInstances(instances: string[]): Promise<void> {
  const unique = Array.from(
    new Set(instances.map((i) => i.toLowerCase()).filter(Boolean)),
  );
  await SecureStore.setItemAsync(INSTANCES_KEY, JSON.stringify(unique));
}

export async function addBrowseInstance(instance: string): Promise<string[]> {
  const next = [...(await loadBrowseInstances()), instance.toLowerCase()];
  const unique = Array.from(new Set(next));
  await saveBrowseInstances(unique);
  return unique;
}

/** Forget a browse instance (the caller handles any account on it first). */
export async function removeBrowseInstance(
  instance: string,
): Promise<string[]> {
  const target = instance.toLowerCase();
  const next = (await loadBrowseInstances()).filter(
    (i) => i.toLowerCase() !== target,
  );
  await saveBrowseInstances(next);
  return next;
}

/**
 * The stored Lemmy home host, or null when none was ever saved. THROWS on a
 * Keychain error, so the caller can tell "no home yet" from "couldn't read it"
 * and never overwrite a real home after a transient failure.
 */
export async function loadHomeInstance(): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(HOME_KEY);
  const host = raw?.trim().toLowerCase();
  return host ? host : null;
}

export async function saveHomeInstance(instance: string): Promise<void> {
  await SecureStore.setItemAsync(HOME_KEY, instance.trim().toLowerCase());
}

/**
 * Did this install exist before the home was persisted? True when the
 * multi-account store or a pre-multi-account Lemmy key is present. Must run
 * BEFORE {@link migrateLegacyIfNeeded}, which writes the accounts key on
 * every launch (even a brand-new install's first). Throws on Keychain errors.
 */
export async function hadAccountStoreBeforeLaunch(): Promise<boolean> {
  for (const key of [ACCOUNTS_KEY, LEGACY_SESSION_KEY, LEGACY_INSTANCE_KEY])
    if (await SecureStore.getItemAsync(key)) return true;
  return false;
}

/**
 * One-time import of the pre-multi-account Lemmy session + instance into the new
 * store. Runs only when the new accounts key is still absent, so it's
 * idempotent and never clobbers real multi-account data.
 */
export async function migrateLegacyIfNeeded(): Promise<void> {
  const existing = await SecureStore.getItemAsync(ACCOUNTS_KEY);
  if (existing) return; // already on the new store

  const legacyInstance = await SecureStore.getItemAsync(LEGACY_INSTANCE_KEY);
  if (legacyInstance) await addBrowseInstance(legacyInstance);

  const sessionRaw = await SecureStore.getItemAsync(LEGACY_SESSION_KEY);
  if (!sessionRaw) {
    await writeAccounts([]); // mark migration done even with no session
    return;
  }
  try {
    const s = JSON.parse(sessionRaw) as {
      instance?: string;
      username?: string;
      jwt?: string;
    };
    if (s.jwt && s.instance && s.username) {
      const ref: AccountRef = {
        id: accountId("lemmy", s.instance, s.username),
        source: "lemmy",
        instance: s.instance.toLowerCase(),
        username: s.username,
        isGuest: false,
      };
      await writeAccounts([{ ref, secret: { source: "lemmy", jwt: s.jwt } }]);
      await addBrowseInstance(s.instance);
      return;
    }
  } catch {
    /* corrupt legacy session — fall through */
  }
  await writeAccounts([]);
}

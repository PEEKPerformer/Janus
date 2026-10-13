import { createMMKV } from "react-native-mmkv";

import {
  DEFAULT_ACCOUNT_PREFS,
  DEFAULT_NOTIFY_PREFS,
  type AccountNotifyPrefs,
  type NotifyContent,
  type NotifyPrefs,
  type QuietHours,
} from "./types";

/**
 * Notification preferences. MMKV (synchronous, no init) rather than the
 * settings blob, because the background fetch task reads them headless,
 * before any React provider exists. Fields added later default in on read.
 */
const store = createMMKV({ id: "janus.notifyPrefs.v1" });
const KEY = "prefs";

const listeners = new Set<() => void>();

const CONTENT: readonly NotifyContent[] = ["full", "sender", "count"];
const minutes = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 24 * 60
    ? v
    : fallback;

function normalizeAccount(v: unknown): AccountNotifyPrefs {
  const o = (v && typeof v === "object" ? v : {}) as Partial<
    Record<keyof AccountNotifyPrefs, unknown>
  >;
  return {
    replies: o.replies !== false,
    mentions: o.mentions !== false,
    messages: o.messages !== false,
  };
}

function normalize(raw: unknown): NotifyPrefs {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const q = (
    o.quietHours && typeof o.quietHours === "object" ? o.quietHours : {}
  ) as Partial<Record<keyof QuietHours, unknown>>;
  const accounts: Record<string, AccountNotifyPrefs> = {};
  if (o.accounts && typeof o.accounts === "object")
    for (const [id, v] of Object.entries(o.accounts))
      accounts[id] = normalizeAccount(v);
  return {
    enabled: o.enabled === true,
    accounts,
    content: CONTENT.includes(o.content as NotifyContent)
      ? (o.content as NotifyContent)
      : DEFAULT_NOTIFY_PREFS.content,
    quietHours: {
      enabled: q.enabled === true,
      start: minutes(q.start, DEFAULT_NOTIFY_PREFS.quietHours.start),
      end: minutes(q.end, DEFAULT_NOTIFY_PREFS.quietHours.end),
    },
    inAppBanners: o.inAppBanners !== false,
    digest: o.digest !== false,
  };
}

export function getNotifyPrefs(): NotifyPrefs {
  const raw = store.getString(KEY);
  if (!raw) return normalize(null);
  try {
    return normalize(JSON.parse(raw));
  } catch {
    return normalize(null);
  }
}

export function setNotifyPrefs(patch: Partial<NotifyPrefs>): NotifyPrefs {
  const next = normalize({ ...getNotifyPrefs(), ...patch });
  store.set(KEY, JSON.stringify(next));
  for (const l of listeners) l();
  return next;
}

/** One account's toggles (all on until changed). */
export function accountPrefs(
  prefs: NotifyPrefs,
  accountId: string,
): AccountNotifyPrefs {
  return prefs.accounts[accountId.toLowerCase()] ?? DEFAULT_ACCOUNT_PREFS;
}

export function setAccountPrefs(
  accountId: string,
  patch: Partial<AccountNotifyPrefs>,
): NotifyPrefs {
  const prefs = getNotifyPrefs();
  const id = accountId.toLowerCase();
  return setNotifyPrefs({
    accounts: {
      ...prefs.accounts,
      [id]: { ...accountPrefs(prefs, id), ...patch },
    },
  });
}

export function subscribeNotifyPrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Is `now` inside quiet hours? Notifications still arrive, but passively:
 * Notification Center only, no sound or banner.
 */
export function inQuietHours(q: QuietHours, now: Date): boolean {
  if (!q.enabled || q.start === q.end) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  return q.start < q.end
    ? m >= q.start && m < q.end
    : m >= q.start || m < q.end;
}

/** "22:00" for a minutes-after-midnight value. */
export function formatMinutes(m: number): string {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

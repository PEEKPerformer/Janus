import { createMMKV } from "react-native-mmkv";

/**
 * Remembered image aspect ratios (width / height) per URL, for media whose
 * post data carries no dimensions (most Lemmy images, link previews, imgur
 * originals). Cards size such images to a guessed ratio; once an image has
 * loaded we know its real shape (expo-image's onLoad reports the decoded
 * source size), so the NEXT render of that image — a revisit, the post
 * screen, the gallery grid — lays out at the right height instead of jumping
 * or cropping.
 *
 * Storage is one compact MMKV string (`<hash>=<ratio>;…`, oldest first),
 * mirrored in an insertion-ordered Map that doubles as the LRU: a hit is
 * promoted, a write past {@link IMAGE_ASPECT_CAP} evicts the oldest. URLs are
 * stored as a 53-bit hash (~11 chars), so 5k entries are ≈100 KB. Writes are
 * debounced into one flush. Never throws.
 */

export const IMAGE_ASPECT_CAP = 5000;
/** Debounce for persisting new measurements. */
export const FLUSH_DELAY_MS = 2000;

const store = createMMKV({ id: "janus.imageAspect.v1" });
const BLOB_KEY = "lru";

let mem: Map<string, number> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** cyrb53 of the URL, base36. */
export function urlHash(url: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < url.length; i++) {
    const ch = url.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function isRatio(r: number): boolean {
  // Anything outside this is a decode glitch or a 1px tracking image.
  return Number.isFinite(r) && r > 0.05 && r < 20;
}

function load(): Map<string, number> {
  if (mem) return mem;
  mem = new Map();
  try {
    const raw = store.getString(BLOB_KEY);
    if (raw) {
      for (const pair of raw.split(";")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const r = Number(pair.slice(eq + 1));
        if (isRatio(r)) mem.set(pair.slice(0, eq), r);
      }
    }
  } catch {
    /* corrupt blob — start over */
  }
  return mem;
}

/** Persist now (also called by the debounce). */
export function flushImageAspects(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!mem) return;
  try {
    const parts: string[] = [];
    for (const [k, r] of mem) parts.push(`${k}=${r}`);
    store.set(BLOB_KEY, parts.join(";"));
  } catch {
    /* best-effort */
  }
}

function scheduleFlush(): void {
  if (timer) return;
  timer = setTimeout(flushImageAspects, FLUSH_DELAY_MS);
  (timer as { unref?: () => void }).unref?.();
}

/** The remembered ratio for `url`, if any (promotes it in the LRU). */
export function peekImageAspect(url?: string): number | undefined {
  if (!url) return undefined;
  const m = load();
  const k = urlHash(url);
  const r = m.get(k);
  if (r === undefined) return undefined;
  m.delete(k);
  m.set(k, r);
  return r;
}

/** Record a measured size for `url`. Ignores junk and no-op updates. */
export function rememberImageAspect(
  url: string | undefined,
  width: number | undefined,
  height: number | undefined,
): void {
  if (!url || !width || !height) return;
  const r = Math.round((width / height) * 1000) / 1000;
  if (!isRatio(r)) return;
  const m = load();
  const k = urlHash(url);
  const prev = m.get(k);
  m.delete(k);
  m.set(k, r);
  if (prev !== undefined && Math.abs(prev - r) < 0.01) return;
  while (m.size > IMAGE_ASPECT_CAP) {
    const oldest = m.keys().next().value;
    if (oldest === undefined) break;
    m.delete(oldest);
  }
  scheduleFlush();
}

/** Test hook: drop the in-memory mirror and any pending flush. */
export function __resetImageAspects(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  mem = null;
}

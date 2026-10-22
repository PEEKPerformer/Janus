import { createMMKV } from "react-native-mmkv";
import { Directory, File, Paths } from "expo-file-system";
import { LEMMY_USER_AGENT } from "../sources/lemmy/lemmy-adapter";
import { setExcludedFromBackup } from "./coremlEngine";

/**
 * Durable Plane-mode images. A pack's images used to live only in expo-image's
 * disk cache, where SDWebImage evicts anything older than 7 days (maxDiskAge)
 * whenever the app backgrounds — a pack made a week before a trip lost its
 * pictures. Now the packer downloads each image into the app's own documents
 * directory (`<documents>/pack-images/`), which iOS never purges, and records
 * `url → file` here. Offline, image renders resolve a packed URL to its file
 * ({@link packImageFileUri}); online they keep loading the network URL.
 *
 * Bookkeeping (MMKV, synchronous so a render can ask):
 *  - `f:<url>` → `{ name, bytes, owners }`: the file and the packed posts that
 *    reference it. A file is deleted when its last owner is released.
 *  - `p:<postId>` → the URLs that post owns.
 *  - `a:<original>` → the packed URL that stands in for a full-size original
 *    (stills pack screen-sized, see packImageTargets): renders keep asking for
 *    the original and get the smaller file. Listed on the entry (`aliases`) so
 *    they go when its file does.
 *
 * Migration is lazy: packs made before this module have no files, so
 * {@link packImageFileUri} answers undefined and the render keeps asking for
 * the URL (expo-image's cache, as before). The next pack refresh downloads
 * the files.
 *
 * All file IO goes through {@link PackImageFs} so it's testable in Jest.
 */

const store = createMMKV({ id: "janus.packImages.v1" });
const DIR_NAME = "pack-images";

export interface PackImageFs {
  /** Download `url` to `name` (overwriting), resolving with its byte size. */
  download(
    url: string,
    name: string,
    headers: Record<string, string>,
  ): Promise<number>;
  /** Byte size of a stored file, or null when it's missing. */
  size(name: string): number | null;
  /** `file://` URI of a stored file (the file need not exist). */
  uri(name: string): string;
  remove(name: string): void;
  removeAll(): void;
  /** Keep the images folder out of iCloud backups (real fs only). */
  excludeFromBackup?(): void;
}

function createExpoPackImageFs(): PackImageFs {
  const dir = () => new Directory(Paths.document, DIR_NAME);
  let dirUri: string | null = null;
  // Documents is backed up to iCloud by default; a pack can be a gigabyte of
  // re-downloadable images. The folder's flag covers its files, so it's set
  // once per folder (re-tried until it sticks — older native builds lack it).
  let excluded = false;
  const exclude = () => {
    if (excluded) return;
    const d = dir();
    if (d.exists) excluded = setExcludedFromBackup(String(d.uri));
  };
  return {
    async download(url, name, headers) {
      const d = dir();
      if (!d.exists) {
        d.create({ intermediates: true, idempotent: true });
        excluded = false;
      }
      exclude();
      const file = await File.downloadFileAsync(url, new File(d, name), {
        headers,
        idempotent: true,
      });
      return file.size ?? 0;
    },
    size(name) {
      try {
        const f = new File(dir(), name);
        return f.exists ? (f.size ?? 0) : null;
      } catch {
        return null;
      }
    },
    uri(name) {
      // Hot path (every offline image render): build the directory URI once.
      if (!dirUri) dirUri = String(dir().uri ?? "").replace(/\/?$/, "/");
      return `${dirUri}${name}`;
    },
    remove(name) {
      try {
        const f = new File(dir(), name);
        if (f.exists) f.delete();
      } catch {
        /* best-effort */
      }
    },
    removeAll() {
      try {
        const d = dir();
        if (d.exists) d.delete();
      } catch {
        /* best-effort */
      }
      excluded = false;
    },
    excludeFromBackup: exclude,
  };
}

let fs: PackImageFs | null = null;
function getFs(): PackImageFs {
  if (!fs) fs = createExpoPackImageFs();
  return fs;
}

/** Test-only: swap the file layer (null restores the real one). */
export function __setPackImageFs(next: PackImageFs | null): void {
  fs = next;
}

interface FileEntry {
  name: string;
  bytes: number;
  owners: string[];
  /** Originals this file stands in for (`a:` keys). */
  aliases?: string[];
}

function readEntry(url: string): FileEntry | null {
  try {
    const raw = store.getString(`f:${url}`);
    if (!raw) return null;
    const e = JSON.parse(raw) as FileEntry;
    return e && typeof e.name === "string" && Array.isArray(e.owners)
      ? e
      : null;
  } catch {
    return null;
  }
}

function writeEntry(url: string, e: FileEntry): void {
  try {
    store.set(`f:${url}`, JSON.stringify(e));
  } catch {
    /* best-effort */
  }
}

function readPostUrls(postId: string): string[] {
  try {
    const raw = store.getString(`p:${postId}`);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((u) => typeof u === "string") : [];
  } catch {
    return [];
  }
}

function writePostUrls(postId: string, urls: string[]): void {
  try {
    if (urls.length) store.set(`p:${postId}`, JSON.stringify(urls));
    else store.remove(`p:${postId}`);
  } catch {
    /* best-effort */
  }
}

/** cyrb53 — a fast 53-bit string hash (filenames, not security). */
function hash53(s: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * Stable on-disk name for a URL: two independent 53-bit hashes (collisions
 * are astronomically unlikely at pack sizes) plus the URL's image extension
 * so the decoder gets a hint. Pure — exported for tests.
 */
export function packImageFileName(url: string): string {
  const ext =
    /\.(jpe?g|png|webp|gif|avif|heic)(?:[?#]|$)/i
      .exec(url.split("?")[0] + "?")?.[1]
      ?.toLowerCase() ?? "img";
  return `${hash53(url).toString(36)}${hash53(url, 0x9e3779b9).toString(36)}.${ext}`;
}

/**
 * Request headers for downloading a pack image. Lemmy's pictrs on lemmy.ml
 * drops connections whose User-Agent contains "CFNetwork" (iOS's default), so
 * every lemmy.ml-hosted or pictrs image is fetched with {@link LEMMY_USER_AGENT}
 * — the same UA the Lemmy API client sends. Pure — exported for tests.
 */
export function packImageHeaders(url: string): Record<string, string> {
  const host = /^https?:\/\/([^/:?#]+)/i.exec(url)?.[1]?.toLowerCase() ?? "";
  const lemmyMl = host === "lemmy.ml" || host.endsWith(".lemmy.ml");
  const pictrs = /\/pictrs\/image\//i.test(url);
  return lemmyMl || pictrs ? { "User-Agent": LEMMY_USER_AGENT } : {};
}

/**
 * The durable file for a packed image URL, as a `file://` URI — or undefined
 * when the URL isn't in the pack's files (not packed, or packed before files
 * existed: keep asking for the URL so expo-image's cache can answer).
 * Synchronous and cheap; safe in render.
 */
export function packImageFileUri(url?: string | null): string | undefined {
  if (!url || !/^https?:/i.test(url)) return undefined;
  let e = readEntry(url);
  if (!e) {
    const stand = store.getString(`a:${url}`);
    e = stand ? readEntry(stand) : null;
  }
  return e ? getFs().uri(e.name) : undefined;
}

/**
 * Pack one image for `postId`: reuse the file if it's already on disk (a
 * refresh doesn't re-download), else download it with the right headers.
 * `original`: the full-size URL this is a smaller copy of — offline, asking
 * for it serves this file. Resolves with the file's bytes; rejects when the
 * download fails.
 */
export async function storePackImage(
  url: string,
  postId: string,
  original?: string,
): Promise<number> {
  const io = getFs();
  const prior = readEntry(url);
  let name = prior?.name ?? packImageFileName(url);
  let bytes = prior ? io.size(prior.name) : null;
  if (bytes === null) {
    name = packImageFileName(url);
    bytes = await io.download(url, name, packImageHeaders(url));
    if (!(bytes > 0)) bytes = io.size(name) ?? 0;
  }
  // Re-read: another post may have claimed the same URL meanwhile.
  const now = readEntry(url);
  const owners = new Set(now?.owners ?? prior?.owners ?? []);
  owners.add(postId);
  const aliases = new Set(now?.aliases ?? prior?.aliases ?? []);
  if (original && original !== url) {
    aliases.add(original);
    try {
      store.set(`a:${original}`, url);
    } catch {
      /* best-effort */
    }
  }
  writeEntry(url, {
    name,
    bytes,
    owners: [...owners],
    ...(aliases.size ? { aliases: [...aliases] } : {}),
  });
  const urls = readPostUrls(postId);
  if (!urls.includes(url)) writePostUrls(postId, [...urls, url]);
  return bytes;
}

function release(url: string, postId: string): void {
  const e = readEntry(url);
  if (!e) return;
  const owners = e.owners.filter((o) => o !== postId);
  if (owners.length) {
    writeEntry(url, { ...e, owners });
    return;
  }
  getFs().remove(e.name);
  store.remove(`f:${url}`);
  for (const a of e.aliases ?? [])
    if (store.getString(`a:${a}`) === url) store.remove(`a:${a}`);
}

/**
 * After a post's images were (re)packed: it now owns exactly `urls`. Images
 * it owned before but no longer does are released (and deleted when no other
 * packed post uses them) — e.g. a re-pack after the post's gallery changed,
 * or a text-only re-pack.
 */
export function settlePackImages(postId: string, urls: string[]): void {
  const keep = new Set(urls);
  for (const u of readPostUrls(postId)) if (!keep.has(u)) release(u, postId);
  writePostUrls(
    postId,
    urls.filter((u) => readEntry(u)?.owners.includes(postId)),
  );
}

/** Release every image a removed post owned (files no one else uses go). */
export function releasePackImages(postId: string): void {
  for (const u of readPostUrls(postId)) release(u, postId);
  writePostUrls(postId, []);
}

/**
 * Mark an existing pack-images folder as excluded from backups — at launch,
 * for packs made before the flag existed (new folders are marked as they're
 * created).
 */
export function excludePackImagesFromBackup(): void {
  try {
    getFs().excludeFromBackup?.();
  } catch {
    /* best-effort */
  }
}

/** Delete every pack image file and its bookkeeping. */
export function clearPackImages(): void {
  getFs().removeAll();
  try {
    store.clearAll();
  } catch {
    /* best-effort */
  }
}

/** URLs a post's packed files cover (tests + diagnostics). */
export function packImageUrlsOf(postId: string): string[] {
  return readPostUrls(postId);
}

/** Total bytes of the durable pack image files. */
export function packImagesBytes(): number {
  let n = 0;
  try {
    for (const k of store.getAllKeys()) {
      if (!k.startsWith("f:")) continue;
      n += readEntry(k.slice(2))?.bytes ?? 0;
    }
  } catch {
    /* best-effort */
  }
  return n;
}

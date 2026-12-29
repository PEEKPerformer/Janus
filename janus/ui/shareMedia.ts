import { Image } from "expo-image";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import * as MediaLibrary from "expo-media-library";

import { isOffline } from "../app/offline";
import { packImageFileUri } from "../app/packImages";
import { urlHash } from "./imageAspectCache";
import { present } from "./present";

type ImageExt = "jpg" | "png" | "gif" | "webp" | "avif" | "heic";

const MIME: Record<ImageExt, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
};

/** What an image file is, from its first bytes (null = not one we know). */
export function sniffImageType(b: Uint8Array): ImageExt | null {
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...b.slice(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return "png";
  if (ascii(0, 4) === "GIF8") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (/^avi[fs]$/.test(brand)) return "avif";
    if (/^(hei[cmsx]|hev[cx]|mif1|msf1)$/.test(brand)) return "heic";
  }
  return null;
}

function extensionOf(uri: string): ImageExt | null {
  const ext = /\.(jpe?g|png|gif|webp|avif|heic)$/i.exec(uri)?.[1];
  if (!ext) return null;
  return (/^jpe?g$/i.test(ext) ? "jpg" : ext.toLowerCase()) as ImageExt;
}

interface LocalImage {
  uri: string;
  ext: ImageExt | null;
}

/**
 * The cache names a file after the URL's extension, and an image proxy URL
 * (lemmy.ml's `/image_proxy?url=…`) or `media.redd.it/v1/…` has none. Photos
 * refuses a file without one and the share sheet can't tell what it is, so
 * such a file is copied to a name that says. So is a GIF that calls itself
 * something else: Photos would save its first frame.
 */
function withExtension(uri: string, url: string): LocalImage {
  const named = extensionOf(uri);
  try {
    const src = new File(uri);
    const handle = src.open();
    let type: ImageExt | null;
    try {
      type = sniffImageType(handle.readBytes(16));
    } finally {
      handle.close();
    }
    if (!type || type === named || (named && type !== "gif"))
      return { uri, ext: named };
    const copy = new File(Paths.cache, `janus-${urlHash(url)}.${type}`);
    if (copy.exists) copy.delete();
    src.copy(copy);
    return { uri: copy.uri, ext: type };
  } catch {
    return { uri, ext: named };
  }
}

/**
 * An http(s) image as a local file: expo-image's disk cache (it already holds
 * the bytes of an image on screen, so the prefetch is usually a no-op).
 * Offline, or when that fails, the Plane-mode pack's own copy.
 */
async function localFileFor(url: string): Promise<LocalImage | null> {
  if (!url) return null;
  const packed = packImageFileUri(url);
  if (packed && isOffline()) return withExtension(packed, url);
  let path: string | null = null;
  try {
    await Image.prefetch(url);
    path = await Image.getCachePathAsync(url);
  } catch {
    /* fall back to the pack */
  }
  if (path)
    return withExtension(
      path.startsWith("file://") ? path : `file://${path}`,
      url,
    );
  return packed ? withExtension(packed, url) : null;
}

/**
 * Share the actual image FILE (not a URL) via the native share sheet, so it can
 * be sent straight into a group chat, Messages, etc. Returns false if sharing
 * is unavailable or the bytes can't be resolved, so callers can say so.
 */
export async function shareImage(url: string): Promise<boolean> {
  try {
    if (!url || !(await Sharing.isAvailableAsync())) return false;
    const file = await localFileFor(url);
    if (!file) return false;
    await present(() =>
      Sharing.shareAsync(file.uri, {
        mimeType: file.ext ? MIME[file.ext] : "image/*",
        UTI: "public.image",
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Save the image to the device photo library. Requests add-only permission
 * (writeOnly) so we don't ask for full library access. Returns a status the
 * viewer can surface ("saved" / "denied" / "failed").
 */
export type SaveResult = "saved" | "denied" | "failed";

export async function saveImageToLibrary(url: string): Promise<SaveResult> {
  try {
    const perm = await MediaLibrary.requestPermissionsAsync(true);
    if (!perm.granted) return "denied";
    const file = await localFileFor(url);
    if (!file) return "failed";
    await MediaLibrary.saveToLibraryAsync(file.uri);
    return "saved";
  } catch {
    return "failed";
  }
}

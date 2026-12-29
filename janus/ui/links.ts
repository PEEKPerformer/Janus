import { Linking } from "react-native";
import * as WebBrowser from "expo-web-browser";
import type { Comment, Post } from "../core/model";
import { parseId } from "../core/ids";
import { hnItemUrl } from "../sources/hn/ids";
import { absoluteLinkUrl, parseShareUrl } from "../app/deepLinks";
import { directImageUrl } from "./imageUrls";
import { openImageViewer } from "./imageViewer";
import { hideToast, showToast } from "./components/Toast";
import { present } from "./present";

/**
 * Open an external URL safely. Post/comment bodies are untrusted, so we
 * allowlist http(s)/mailto and never dispatch arbitrary schemes
 * (javascript:, tel:, app deep-links) to Linking. Returns false if the scheme
 * is disallowed or the open fails, so callers can show a fallback toast.
 *
 * Whether links open in an in-app browser (SFSafariViewController, optionally
 * reader mode) or hand off to the system browser is a user preference. Rather
 * than thread settings through every call site (PostCard, PostScreen, markdown
 * links, …), the SettingsProvider pushes the current choice here via
 * {@link setLinkPreferences}; callers may still override per-call.
 */
const ALLOWED_SCHEME = /^(https?|mailto):/i;
const HTTP_SCHEME = /^https?:/i;

interface LinkPreferences {
  linkHandling: "in-app" | "browser";
  readerMode: boolean;
  /** Which app to hand http(s) links to in "browser" mode. */
  externalBrowser: "default" | "chrome" | "firefox";
}

let linkPrefs: LinkPreferences = {
  linkHandling: "in-app",
  readerMode: false,
  externalBrowser: "default",
};

/** Rewrite an http(s) URL into a specific browser's deep-link scheme. */
function browserSchemeUrl(
  browser: LinkPreferences["externalBrowser"],
  url: string,
): string | null {
  if (browser === "chrome")
    return url
      .replace(/^http:/i, "googlechrome:")
      .replace(/^https:/i, "googlechromes:");
  if (browser === "firefox")
    return `firefox://open-url?url=${encodeURIComponent(url)}`;
  return null;
}

/**
 * Whether a specific browser app is installed (Settings shows "Not installed"
 * on its picker option). "default" (Safari) always is. Relies on the schemes
 * declared in LSApplicationQueriesSchemes; any failure reads as installed so
 * the option is never wrongly greyed out.
 */
export async function isBrowserInstalled(
  browser: LinkPreferences["externalBrowser"],
): Promise<boolean> {
  const probe = browserSchemeUrl(browser, "https://example.com");
  if (!probe) return true;
  try {
    return await Linking.canOpenURL(probe);
  } catch {
    return true;
  }
}

/** Synced from settings; defaults are safe before the first sync. */
export function setLinkPreferences(prefs: Partial<LinkPreferences>): void {
  linkPrefs = { ...linkPrefs, ...prefs };
}

/**
 * In-app URL routing (registered by DeepLinkHandler, same pattern as the
 * image-viewer opener): a reddit/lemmy share URL tapped inside a comment
 * should open the post/community/profile screen, not kick you to a browser.
 */
let inAppUrlRouter: ((url: string) => Promise<boolean>) | null = null;

export function setInAppUrlRouter(
  fn: ((url: string) => Promise<boolean>) | null,
): void {
  inAppUrlRouter = fn;
}

/** Links being routed right now: a second tap on one is the same tap. */
const routing = new Set<string>();
/** Say something when finding a link's screen takes longer than this. */
const OPENING_AFTER_MS = 350;

async function routeInApp(url: string): Promise<boolean> {
  if (!inAppUrlRouter) return false;
  routing.add(url);
  // The post or community is fetched before its screen can open, and a tap
  // that shows nothing for a second reads as a miss.
  const opening = { message: "Opening…", durationMs: 15000 };
  let said = false;
  const timer = parseShareUrl(url)
    ? setTimeout(() => {
        said = true;
        showToast(opening);
      }, OPENING_AFTER_MS)
    : undefined;
  try {
    return await inAppUrlRouter(url);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    // Not whatever has been said since: a vote that failed, a new reply.
    if (said) hideToast(opening);
    routing.delete(url);
  }
}

/**
 * Open a link from a post, a comment or a menu: a picture in the image
 * viewer, a Reddit or Lemmy address on its own screen, anything else like any
 * other link. Relative Reddit paths (`/r/pics/wiki`) work. Says so when
 * nothing could open it.
 */
export async function openLink(raw: string): Promise<boolean> {
  const url = absoluteLinkUrl(raw);
  if (routing.has(url)) return true;
  const image = directImageUrl(url);
  if (image && openImageViewer([image])) return true;
  if ((await routeInApp(url)) || (await openExternal(url))) return true;
  showToast({
    message: "Couldn't open that link",
    icon: "alert-circle-outline",
    tone: "warning",
  });
  return false;
}

export async function openExternal(
  url: string,
  override?: Partial<LinkPreferences>,
): Promise<boolean> {
  if (!url || !ALLOWED_SCHEME.test(url.trim())) return false;
  const target = url.trim();
  const prefs = { ...linkPrefs, ...override };
  try {
    // mailto: and other non-http schemes always hand off to the OS.
    if (prefs.linkHandling === "in-app" && HTTP_SCHEME.test(target)) {
      await present(() =>
        WebBrowser.openBrowserAsync(target, {
          readerMode: prefs.readerMode,
          enableBarCollapsing: true,
        }),
      );
      return true;
    }
    // Browser mode with a specific browser: open its scheme directly and fall
    // back to the system browser if it isn't installed. Not gated on
    // canOpenURL — that answers false for any scheme missing from
    // LSApplicationQueriesSchemes (app.config.ts), and openURL rejecting is
    // the reliable "not installed" signal anyway.
    if (
      prefs.linkHandling === "browser" &&
      prefs.externalBrowser !== "default" &&
      HTTP_SCHEME.test(target)
    ) {
      const alt = browserSchemeUrl(prefs.externalBrowser, target);
      if (alt) {
        try {
          await Linking.openURL(alt);
          return true;
        } catch {
          /* browser not installed — fall through to the system browser */
        }
      }
    }
    const ok = await Linking.canOpenURL(target);
    if (!ok) return false;
    await Linking.openURL(target);
    return true;
  } catch {
    return false;
  }
}

export function isHttpUrl(url?: string | null): boolean {
  return !!url && /^https?:\/\/\S+/i.test(url.trim());
}

export function hostname(url: string): string {
  const m = /^https?:\/\/([^/]+)/i.exec(url);
  return m ? m[1].replace(/^www\./, "") : url;
}

/** Canonical, shareable web URL for a post (permalink / Lemmy ap_id). */
export function postShareUrl(post: Post): string {
  if (post.source === "reddit") {
    const permalink = post.permalinkRoute?.params?.permalink;
    return permalink
      ? `https://www.reddit.com${permalink}`
      : `https://www.reddit.com`;
  }
  if (post.source === "hn") return hnItemUrl(parseId(post.id).nativeId);
  // Lemmy: the federation ap_id is the canonical cross-instance URL.
  const apId = post.ext.source === "lemmy" ? post.ext.apId : undefined;
  if (apId) return apId;
  const id = post.permalinkRoute?.params?.id;
  return id
    ? `https://${post.instance}/post/${id}`
    : `https://${post.instance}`;
}

/**
 * Canonical, shareable web URL for a comment: the Reddit comment permalink, or
 * the Lemmy federation ap_id (falling back to the home-instance comment page).
 */
export function commentShareUrl(comment: Comment): string {
  if (comment.source === "reddit") {
    const permalink = comment.permalinkRoute?.params?.permalink;
    return permalink
      ? `https://www.reddit.com${permalink}`
      : `https://www.reddit.com`;
  }
  if (comment.source === "hn") return hnItemUrl(parseId(comment.id).nativeId);
  const apId = comment.ext.source === "lemmy" ? comment.ext.apId : undefined;
  if (apId) return apId;
  let nativeId: string | undefined;
  try {
    nativeId = parseId(comment.id).nativeId;
  } catch {
    nativeId = undefined;
  }
  return nativeId
    ? `https://${comment.instance}/comment/${nativeId}`
    : `https://${comment.instance}`;
}

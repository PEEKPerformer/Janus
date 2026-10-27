import { Platform } from "react-native";

/**
 * The User-Agent every Reddit request and the sign-in WebView send: the
 * exact string Mobile Safari sends on this iOS version.
 *
 * This used to be a randomized "iOS Safari" string lifted from Hydra (an iOS
 * 9-13 version, Version/600-604, a made-up WebKit build), meant to avoid a
 * static fingerprint. A 2026 iPhone claiming to be iOS 9 is itself a
 * fingerprint. Reddit routes cookie traffic with a non-browser UA as Data
 * API traffic, which is NSFW-gated (Apollo-Reborn #889). Hydra froze its UA
 * to an exact Safari string after randomized tokens broke sign-in. A real
 * string also matches what the sign-in WebView sends when Reddit issues the
 * session, so the session is used by the same "browser" that made it.
 *
 * Since iOS 26, Safari freezes the OS token at 18_6 and reports its own
 * major version (`Version/26.0`). Earlier versions report both for real.
 */
export function safariUserAgent(iosVersion: string | number): string {
  const [maj = 18, min = 0] = String(iosVersion)
    .split(".")
    .map((n) => Number(n) || 0);
  const os = maj >= 26 ? "18_6" : `${maj}_${min}`;
  const version = maj >= 26 ? `${maj}.0` : `${maj}.${min}`;
  return (
    `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) ` +
    `AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} ` +
    `Mobile/15E148 Safari/604.1`
  );
}

export const REDDIT_USER_AGENT = safariUserAgent(
  Platform.OS === "ios" ? Platform.Version : "26.0",
);

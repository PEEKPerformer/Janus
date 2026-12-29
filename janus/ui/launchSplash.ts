/**
 * The native launch screen, held until the first real screen is up, so a
 * cold start goes from the splash to your feed without a stop on a blank
 * page with a spinner.
 *
 * `holdSplash` runs once at module scope (entry.tsx): called from a
 * component it would come after iOS had already taken the splash down.
 * `releaseSplash` is called when navigation is ready; whichever comes first,
 * that or the time limit, wins. The limit matters: launching waits for the
 * Keychain and stored accounts, and a hang there must uncover the app's own
 * loading screen, not leave a picture that looks frozen.
 */
import * as SplashScreen from "expo-splash-screen";

/** The longest the splash stays up without a screen to show. */
export const SPLASH_LIMIT_MS = 3000;

let limit: ReturnType<typeof setTimeout> | null = null;

export function holdSplash(): void {
  if (limit) return;
  void SplashScreen.preventAutoHideAsync().catch(() => {});
  limit = setTimeout(releaseSplash, SPLASH_LIMIT_MS);
}

/** Take the splash down. Safe to call again, and without a hold. */
export function releaseSplash(): void {
  if (limit) clearTimeout(limit);
  void SplashScreen.hideAsync().catch(() => {});
}

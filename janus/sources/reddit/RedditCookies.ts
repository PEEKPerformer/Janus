import CookieManager from "@preeternal/react-native-cookie-manager";
import * as SecureStore from "expo-secure-store";

import { sessionAccountId } from "./gql/token";

export default class RedditCookies {
  /**
   * Put `username`'s stored session into the jar; false when none is stored.
   * A jar that already holds this account's session keeps it: Reddit renews
   * the cookie as it's used, so the jar's is at least as new as the copy.
   */
  static async restoreSessionCookies(username: string): Promise<boolean> {
    const redditSession = await SecureStore.getItemAsync(
      `redditSession-${username}`,
    );
    if (!redditSession) return false;
    const current = (await CookieManager.get("https://www.reddit.com"))
      ?.reddit_session?.value;
    const account = sessionAccountId(current);
    if (
      account &&
      account === sessionAccountId(JSON.parse(redditSession).value)
    )
      return true;
    await CookieManager.set(
      "https://www.reddit.com",
      JSON.parse(redditSession),
    );
    return true;
  }

  static async getSessionCookies(username: string) {
    return await SecureStore.getItemAsync(`redditSession-${username}`);
  }

  static async hasSessionCookieBeenSet() {
    const cookies = await CookieManager.get("https://www.reddit.com");
    return !!cookies?.reddit_session?.value;
  }

  /** Store the jar's current session as `username`'s; returns it (or null). */
  static async saveSessionCookies(username: string): Promise<string | null> {
    const cookies = await CookieManager.get("https://www.reddit.com");
    if (!cookies?.reddit_session?.value) return null;
    const raw = JSON.stringify(cookies.reddit_session);
    await SecureStore.setItemAsync(`redditSession-${username}`, raw);
    return raw;
  }

  static async deleteSessionCookies(username: string) {
    await SecureStore.deleteItemAsync(`redditSession-${username}`);
  }

  static async persistSessionCookies() {
    const cookies = await CookieManager.get("https://www.reddit.com");
    if (cookies?.reddit_session && !cookies?.reddit_session?.expires) {
      const newCookies = {
        ...cookies.reddit_session,
        expires: new Date(
          Date.now() + 1000 * 60 * 60 * 24 * 10_000,
        ).toISOString(),
      };
      await CookieManager.set("https://www.reddit.com", newCookies);
    }
  }

  static async clearSessionCookies() {
    // First, invalidate the reddit_session cookie by setting it to expired.
    // This works around a bug in @react-native-cookies/cookies where clearAll(true)
    // triggers a sync FROM WebKit TO HTTP, restoring cookies that were just cleared.
    // See: https://github.com/react-native-cookies/cookies/pull/152
    const staleRedditSessionCookie = {
      name: "reddit_session",
      value: "",
      domain: ".reddit.com",
      path: "/",
      expires: new Date(0).toISOString(),
    };
    await CookieManager.set("https://www.reddit.com", staleRedditSessionCookie);
    await CookieManager.set(
      "https://www.reddit.com",
      staleRedditSessionCookie,
      true,
    );
    await CookieManager.clearAll();
    await CookieManager.clearAll(true);
  }
}

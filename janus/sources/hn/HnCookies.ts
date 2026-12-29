import CookieManager from "@preeternal/react-native-cookie-manager";

import { HN_ORIGIN } from "./ids";
import { nameInCookie } from "./site";

/**
 * The session as the sign-in page leaves it: a `user` cookie, which the web
 * view copies into the shared jar (script on the page can't read it). It only
 * passes through there. The app keeps it in the Keychain and sends it by hand
 * (./site.ts), so the jar's copy is taken out once it's been read.
 */
export default class HnCookies {
  /** The cookie's value, once somebody has signed in. */
  static async session(): Promise<string | null> {
    const value = (await CookieManager.get(HN_ORIGIN))?.user?.value;
    return value && nameInCookie(value) ? value : null;
  }

  static async clear(): Promise<void> {
    await CookieManager.clearByName(HN_ORIGIN, "user");
  }
}

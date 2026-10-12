import * as SecureStore from "expo-secure-store";
import { LEMMY_DIRECTORY } from "./instanceDirectory";

/**
 * Persists the user's chosen Lemmy home instance (Voyager lets you pick/switch
 * instances; the Fediverse has no single home). Stored separately from the
 * session JWT since switching instances invalidates the session.
 */
const KEY = "lemmyInstance";

/**
 * Well-known instances surfaced in the picker: the curated directory's
 * recommended + general instances first, then the rest, by directory order
 * (lemm.ee is gone — it shut down). Derived so the picker and onboarding
 * never disagree about what exists.
 */
export const POPULAR_LEMMY_INSTANCES: readonly string[] = [
  ...LEMMY_DIRECTORY.filter(
    (e) => e.category === "recommended" || e.category === "general",
  ),
  ...LEMMY_DIRECTORY.filter(
    (e) => e.category !== "recommended" && e.category !== "general",
  ),
].map((e) => e.host);

/** Normalize user input ("https://Lemmy.World/") to a bare host ("lemmy.world"). */
export function normalizeInstance(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

const LemmyInstance = {
  async load(): Promise<string | null> {
    return SecureStore.getItemAsync(KEY);
  },
  async save(instance: string): Promise<void> {
    await SecureStore.setItemAsync(KEY, instance);
  },
};

export default LemmyInstance;

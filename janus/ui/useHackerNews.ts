import type { SourceAdapter } from "../core/adapter";
import { useAdapters } from "./AdapterContext";
import { useSettings } from "./SettingsContext";

/**
 * Hacker News, while the reader has it switched on (Settings → Hacker News):
 * for the drawer and search (and "discussed on" lines, which have a switch of
 * their own). Null hides them. What's
 * already open, or linked to, goes through `adapterForEntity` like anything
 * else, and works with it switched off.
 */
export function useHackerNews(): SourceAdapter | null {
  const { adapters } = useAdapters();
  const { settings } = useSettings();
  return settings.hackerNews ? (adapters.hn ?? null) : null;
}

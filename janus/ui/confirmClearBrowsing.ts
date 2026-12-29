import { Alert } from "react-native";

import { browsingCacheStats, clearBrowsingCache } from "../app/browsingCache";
import { listPackedItems, type PackedItem } from "../app/offlinePack";
import { showToast } from "./components/Toast";

/**
 * What recent browsing takes up. Packed comment pages live in the same
 * comments cache, so the pack's text is taken off: it's counted, and
 * cleared, as the pack.
 */
export function browsingBytes(
  items: readonly PackedItem[] = listPackedItems(),
): number {
  const packed = items.reduce((n, i) => n + (i.textBytes ?? 0), 0);
  return Math.max(0, browsingCacheStats().bytes - packed);
}

/** "Clear cached browsing data", from Privacy & Data and from Plane Mode. */
export function confirmClearBrowsing(onDone?: () => void): void {
  Alert.alert(
    "Clear cached browsing data?",
    "Removes saved copies of feeds, threads, profiles and your inbox. Your pack isn't affected.",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: () => {
          clearBrowsingCache();
          onDone?.();
          showToast({
            message: "Cached browsing data cleared",
            icon: "checkmark-circle",
            tone: "success",
          });
        },
      },
    ],
  );
}

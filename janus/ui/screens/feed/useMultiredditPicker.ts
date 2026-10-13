import { useState } from "react";

import { showToast } from "../../components/Toast";
import type { ActionItem } from "../../components/ActionSheet";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community } from "../../../core/model";
import {
  invalidateMultireddits,
  loadMultireddits,
} from "../../../app/communityExtras";

export interface MultiPick {
  title: string;
  items: ActionItem[];
}

/**
 * Second-stage sheet: pick which multireddit to add a community to.
 * `openMultiPicker` is a fresh closure every render (reads this render's
 * Reddit adapter).
 */
export function useMultiredditPicker(reddit: SourceAdapter): {
  multiPick: MultiPick | null;
  openMultiPicker: (c: Pick<Community, "id" | "handle">) => Promise<void>;
  closeMultiPicker: () => void;
} {
  const [multiPick, setMultiPick] = useState<MultiPick | null>(null);
  const openMultiPicker = async (c: Pick<Community, "id" | "handle">) => {
    // Disk-cached per account, so the sheet opens without a round-trip.
    const multis = await loadMultireddits(reddit);
    const items: ActionItem[] = multis.map((m) => ({
      label: m.name,
      icon: "albums-outline",
      onPress: () => {
        void reddit.addToMultireddit?.(m.id, c.id).then(
          () => {
            invalidateMultireddits(reddit);
            showToast({ message: `Added ${c.handle} to ${m.name}` });
          },
          () =>
            showToast({
              message: `Couldn't add ${c.handle} to ${m.name}`,
              tone: "danger",
            }),
        );
      },
    }));
    setMultiPick({
      title: items.length
        ? `Add ${c.handle} to…`
        : "No multireddits yet — create one in the menu.",
      items,
    });
  };
  return {
    multiPick,
    openMultiPicker,
    closeMultiPicker: () => setMultiPick(null),
  };
}

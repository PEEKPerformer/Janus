import { useState } from "react";

import { showToast } from "../../components/Toast";
import type { ActionItem } from "../../components/ActionSheet";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community } from "../../../core/model";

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
    const multis = (await reddit.getMultireddits?.()) ?? [];
    const items: ActionItem[] = multis.map((m) => ({
      label: m.name,
      icon: "albums-outline",
      onPress: () => {
        void reddit.addToMultireddit?.(m.id, c.id).then(
          () => showToast({ message: `Added ${c.handle} to ${m.name}` }),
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

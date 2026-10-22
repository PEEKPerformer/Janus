import React from "react";

import { Banner } from "../../components/Banner";
import { usePackState } from "../../hooks";
import { packingStripMessage } from "../../planeCopy";

/**
 * The feed's strip while a pack you started runs behind it, so leaving Plane
 * Mode mid-pack never looks like the pack stopped. Its own component so
 * progress ticks re-render this strip, not the whole feed. The automatic
 * refresh stays quiet (it isn't something you're waiting on).
 */
export function PackingStrip({ onPress }: { onPress: () => void }) {
  const pack = usePackState();
  if (!pack.packing || pack.source !== "manual") return null;
  return (
    <Banner
      compact
      tone="info"
      icon="airplane"
      message={packingStripMessage(pack.progress)}
      onPress={onPress}
      testID="feed-packing"
    />
  );
}

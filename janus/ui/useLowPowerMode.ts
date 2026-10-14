import { useEffect, useState } from "react";

import { readConditions, subscribeConditions } from "../app/aiLensConditions";

/**
 * Live iOS Low Power Mode. Reuses AI Lens's device-conditions plumbing
 * (app/aiLensConditions.ts: a synchronous ProcessInfo read plus a shared
 * native change subscription), so there's one source of truth for "the user
 * asked the phone to save energy". False where the native read is absent
 * (Jest, old builds).
 */
export function useLowPowerMode(): boolean {
  const [lowPower, setLowPower] = useState(() => readConditions().lowPower);
  useEffect(() => {
    const sync = () => setLowPower(readConditions().lowPower);
    sync();
    return subscribeConditions(sync);
  }, []);
  return lowPower;
}

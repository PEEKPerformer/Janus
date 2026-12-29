/**
 * Data saver — Settings → Media & Links → "Use less data".
 *
 * While it applies, lists and threads draw smaller copies (mediaSize.ts
 * gridSource's `saving`), videos and GIFs wait for a tap, and nothing is
 * fetched ahead. A picture you tap still opens full size. AI Lens is
 * unaffected, and so are Plane Mode packs, which have their own rule for
 * cellular.
 *
 *   useDataSaver()        it applies right now: for what plays or loads by
 *                         itself.
 *   usePictureSaving(row) it applied when this row's picture was chosen: what
 *                         to pass gridSource.
 */
import { useEffect, useRef, useState } from "react";

import {
  initOffline,
  isConnectionKnown,
  isOnCellular,
  subscribeCellular,
} from "../app/offline";
import type { DataSaver } from "../app/settingsStore";
import { useOffline } from "./hooks";
import { useSettings } from "./SettingsContext";

/**
 * Whether `setting` applies on this connection. One that isn't known yet
 * (undefined, as Janus opens) may well be cellular: small pictures first, and
 * a row draws the usual ones a moment later if it's Wi-Fi.
 */
export function savesData(
  setting: DataSaver,
  cellular: boolean | undefined,
): boolean {
  return setting === "always" || (setting === "cellular" && cellular !== false);
}

const readCellular = () => (isConnectionKnown() ? isOnCellular() : undefined);

/** Live: cellular data is the connection (undefined while that's unknown). */
function useOnCellular(): boolean | undefined {
  const [on, setOn] = useState(readCellular);
  useEffect(() => {
    const sync = () => setOn(readCellular());
    initOffline();
    sync();
    return subscribeCellular(sync);
  }, []);
  return on;
}

/** Whether to use less data now. Never offline: there's none to use. */
export function useDataSaver(): boolean {
  const { settings } = useSettings();
  const cellular = useOnCellular();
  const offline = useOffline();
  return !offline && savesData(settings.dataSaver, cellular);
}

/**
 * Whether the picture in `row` (a post's id) is drawn small. Decided when the
 * row takes the post on and kept: a change of connection must not swap the
 * pictures on screen for other copies of themselves. Offline it's true
 * whenever the setting is on at all, as either copy may be the one the phone
 * has.
 */
export function usePictureSaving(row: string): boolean {
  const { settings } = useSettings();
  const cellular = useOnCellular();
  const offline = useOffline();
  const now = offline
    ? settings.dataSaver !== "off"
    : savesData(settings.dataSaver, cellular);
  const key = `${row}|${offline}|${cellular === undefined}`;
  const held = useRef({ key, saving: now });
  if (held.current.key !== key) held.current = { key, saving: now };
  return held.current.saving;
}

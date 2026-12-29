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

/**
 * Whether to use less data now. Losing the connection changes nothing for what
 * is already on screen: "offline" may only be two failed requests on weak
 * cellular, and what waits for a tap must not start by itself there, or once
 * the signal is back. Something first shown offline isn't held back, so a
 * pack's GIFs still play.
 */
export function useDataSaver(): boolean {
  const { settings } = useSettings();
  const cellular = useOnCellular();
  const offline = useOffline();
  const online = useRef(false);
  if (!offline) online.current = savesData(settings.dataSaver, cellular);
  return online.current && settings.dataSaver !== "off";
}

/**
 * Whether the picture in `row` (a post's id) is drawn small. Decided when the
 * row takes the post on and kept: a change of connection must not swap the
 * pictures on screen for other copies of themselves, nor must the moment
 * without one on the way from Wi-Fi to cellular. Changing the setting does,
 * or it would seem not to work. Offline it's true whenever the setting is on
 * at all, as either copy may be the one the phone has.
 */
export function usePictureSaving(row: string): boolean {
  const { settings } = useSettings();
  const cellular = useOnCellular();
  const offline = useOffline();
  const key = `${row}|${settings.dataSaver}|${cellular === undefined}`;
  // Undefined until this row has been online to decide.
  const held = useRef<{ key: string; saving?: boolean }>({ key });
  if (held.current.key !== key) held.current = { key };
  if (offline) return settings.dataSaver !== "off";
  held.current.saving ??= savesData(settings.dataSaver, cellular);
  return held.current.saving;
}

import * as Application from "expo-application";
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

import {
  backupFileName,
  createBackup,
  readBackup,
  type Backup,
} from "../app/backup";
import type { JanusSettings } from "../app/settingsStore";
import { showToast } from "./components/Toast";
import { present } from "./present";

/**
 * Backing up and restoring, from the screens' side (app/backup.ts knows what's
 * in the file). A backup goes out through the share sheet. It comes back three
 * ways: picked in Files, off the clipboard, or shared into Janus
 * (DeepLinkHandler). All three end in {@link openRestore}, which shows what the
 * file holds before anything changes: like ./reportFlow, the shell mounts one
 * `<RestoreBackupHost />` (components/RestoreBackupSheet) to draw that.
 */

/** Far above any backup (each store is capped): something else was picked. */
const MAX_BYTES = 20_000_000;

/**
 * The file picker answers as it starts to close, and iOS drops a sheet that's
 * presented over one on its way out.
 */
const PICKER_CLOSE_MS = 700;

type Host = (backup: Backup) => void;
let host: Host | null = null;

/** The RestoreBackupHost registers itself here (null on unmount). */
export function setRestoreHost(fn: Host | null): void {
  host = fn;
}

const warn = (message: string) =>
  showToast({ message, icon: "alert-circle-outline", tone: "warning" });

/**
 * Write a backup and offer it to the share sheet. False when it couldn't be
 * made or shared.
 */
export async function shareBackup(
  settings: JanusSettings,
  /** The file is made: what's left is up to you and the share sheet. */
  onReady?: () => void,
): Promise<boolean> {
  try {
    if (!(await Sharing.isAvailableAsync())) return false;
    const now = new Date();
    const text = await createBackup(settings, {
      now,
      version: Application.nativeApplicationVersion,
    });
    const file = new File(Paths.cache, backupFileName(now));
    file.write(text);
    onReady?.();
    await Sharing.shareAsync(file.uri, {
      mimeType: "application/json",
      UTI: "public.json",
    });
    return true;
  } catch {
    return false;
  }
}

/** Show what a backup holds, or say what's wrong with `text`. */
export function openRestore(
  text: string,
  notBackup = "That isn't a Janus backup",
): void {
  const read = readBackup(text);
  if (read.ok) host?.(read.backup);
  else
    warn(
      read.reason === "damaged"
        ? "That backup is damaged and can't be read"
        : notBackup,
    );
}

/** Restore from a file: one picked, or one shared into Janus. */
export async function openBackupFile(uri: string): Promise<void> {
  let text = "";
  try {
    const file = new File(uri);
    if (file.size <= MAX_BYTES) text = await file.text();
  } catch {
    /* not text, or gone: it can't be a backup either way */
  }
  openRestore(text, "That file isn't a Janus backup");
}

/** Pick a backup in Files. Closing the picker does nothing. */
export async function pickBackup(): Promise<void> {
  let uri: string;
  try {
    // Any file: a backup sent through another app may not look like JSON.
    const picked = await present(() => File.pickFileAsync());
    uri = (Array.isArray(picked) ? picked[0] : picked).uri;
  } catch (e) {
    if (!/cancel/i.test(String(e))) warn("Couldn't open Files");
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, PICKER_CLOSE_MS));
  await openBackupFile(uri);
}

/** Restore from a backup's text on the clipboard. */
export async function pasteBackup(): Promise<void> {
  const text = await Clipboard.getStringAsync().catch(() => "");
  openRestore(text, "There's no Janus backup on the clipboard");
}

/**
 * RestoreBackupSheet — what a backup holds, before any of it is applied:
 *
 *   Restore a backup
 *   Made Dec 29, 2026 with Janus 0.8.1.
 *   Custom feeds                    3
 *   Mutes and filters         2 muted
 *   …
 *   [ Merge | Replace ]
 *   Adds what's in the backup. Anything you've changed here stays.
 *   [Restore]
 *   Cancel
 *
 * Mount `<RestoreBackupHost />` once (JanusApp, inside ToastProvider); open it
 * with `openRestore` and friends from ../backupFlow. The toast that says how it
 * went waits until the sheet has gone, as it would be behind it.
 */
import React, { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { restoreBackup, type Backup, type RestoreMode } from "../../app/backup";
import { useAdapters } from "../AdapterContext";
import { setRestoreHost } from "../backupFlow";
import { useSettings } from "../SettingsContext";
import { useTheme } from "../theme";
import { Button } from "./Button";
import { JText } from "./JText";
import { ListGroup } from "./ListGroup";
import { ListRow } from "./ListRow";
import { SegmentedControl } from "./SegmentedControl";
import { Sheet } from "./Sheet";
import { showToast } from "./Toast";

const MODES = [
  { id: "merge" as const, label: "Merge" },
  { id: "replace" as const, label: "Replace" },
];

const EXPLAINED: Record<RestoreMode, string> = {
  merge: "Adds what's in the backup. Anything you've changed here stays.",
  replace:
    "Everything listed above becomes what it is in the backup, and what you have there now is gone.",
};

/** When and by what it was made, and what of it won't be restored. */
export function backupNotes(b: Backup): string {
  const day = b.made?.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const made = [day, b.madeWith && `with Janus ${b.madeWith}`].filter(Boolean);
  return [
    made.length ? `Made ${made.join(" ")}.` : "",
    b.newer
      ? "It's from a newer Janus: what this one doesn't know stays out."
      : "",
    b.dropped
      ? `${b.dropped} damaged ${b.dropped === 1 ? "entry" : "entries"} will be left out.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function RestoreBackupSheet({
  backup,
  visible,
  onRestore,
  onClose,
  onDismissed,
}: {
  backup: Backup | null;
  visible: boolean;
  onRestore: (backup: Backup, mode: RestoreMode) => Promise<void>;
  onClose: () => void;
  onDismissed?: () => void;
}) {
  const t = useTheme();
  const [mode, setMode] = useState<RestoreMode>("merge");
  const [busy, setBusy] = useState(false);
  // Another file, another choice.
  useEffect(() => setMode("merge"), [backup]);
  const notes = backup ? backupNotes(backup) : "";
  const pad = { paddingHorizontal: t.spacing.lg };
  return (
    <Sheet
      visible={visible}
      // Not while it's being restored: it would go without saying how it went.
      onClose={busy ? () => {} : onClose}
      onDismissed={onDismissed}
      title="Restore a backup"
      maxHeight={0.9}
      testID="restore-backup"
    >
      {notes ? (
        <JText variant="meta" tone="secondary" style={pad}>
          {notes}
        </JText>
      ) : null}
      <ListGroup style={{ marginTop: t.spacing.md }}>
        {backup?.parts.map((p) => (
          <ListRow
            key={p.id}
            title={p.label}
            value={p.detail}
            titleLines={2}
            // Nothing to tap, so closer together than rows that are: the whole
            // list and the buttons fit on one screen.
            style={{ minHeight: 0, paddingVertical: t.spacing.xs }}
          />
        ))}
      </ListGroup>
      <View style={[pad, { marginTop: t.spacing.lg }]}>
        <SegmentedControl
          label="How to restore"
          options={MODES}
          value={mode}
          onChange={setMode}
          disabled={busy}
          testID="restore-mode"
        />
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginTop: t.spacing.sm }}
        >
          {EXPLAINED[mode]}
        </JText>
        <Button
          title={mode === "merge" ? "Restore" : "Replace"}
          variant={mode === "merge" ? "primary" : "destructive"}
          fullWidth
          haptic={mode === "merge" ? false : "warning"}
          loading={busy}
          onPress={() => {
            if (!backup) return;
            setBusy(true);
            void onRestore(backup, mode).finally(() => setBusy(false));
          }}
          testID="restore-confirm"
          style={{ marginTop: t.spacing.lg }}
        />
        <Button
          title="Cancel"
          variant="ghost"
          fullWidth
          disabled={busy}
          onPress={onClose}
          testID="restore-cancel"
          style={{ marginTop: t.spacing.sm, marginBottom: t.spacing.sm }}
        />
      </View>
    </Sheet>
  );
}

export function RestoreBackupHost() {
  const { set } = useSettings();
  const { reloadGroups } = useAdapters();
  const [backup, setBackup] = useState<Backup | null>(null);
  const [visible, setVisible] = useState(false);
  /** The parts that couldn't be stored, once a restore has run. */
  const outcome = useRef<string[] | null>(null);
  useEffect(() => {
    setRestoreHost((b) => {
      outcome.current = null;
      setBackup(b);
      setVisible(true);
    });
    return () => setRestoreHost(null);
  }, []);

  const restore = async (b: Backup, mode: RestoreMode) => {
    outcome.current = await restoreBackup(b, mode, { setSettings: set });
    // The other stores tell their screens; the custom feeds are held here.
    await reloadGroups();
    setVisible(false);
  };

  const report = () => {
    const failed = outcome.current;
    if (!failed) return;
    outcome.current = null;
    if (failed.length)
      showToast({
        message: `Couldn't restore: ${failed.join(", ")}`,
        icon: "alert-circle-outline",
        tone: "warning",
        haptic: "warning",
      });
    else
      showToast({
        message: "Backup restored",
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
  };

  return (
    <RestoreBackupSheet
      backup={backup}
      visible={visible}
      onRestore={restore}
      onClose={() => setVisible(false)}
      onDismissed={report}
    />
  );
}

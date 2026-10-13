import React from "react";

import { useTheme } from "../../theme";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import type { IoniconName } from "../../components/IconButton";
import { formatBytes } from "../../../app/packPlanner";

export interface PreflightState {
  includeImages: boolean;
  /** The AI Lens pre-scan is switched on in pack options. */
  aiScanWanted: boolean;
  aiReady: boolean;
  /** Free space on the device (null = unknown). */
  freeBytes: number | null;
  /** What the next pack would add. */
  plannedBytes: number;
  outboxCount: number;
}

type Check = "ok" | "warn" | "info";

/** The checklist rows, pure (tests pin which warnings fire). */
export function preflightChecks(
  s: PreflightState,
): { id: string; check: Check; title: string; subtitle?: string }[] {
  const rows: { id: string; check: Check; title: string; subtitle?: string }[] =
    [];
  rows.push(
    s.includeImages
      ? { id: "images", check: "ok", title: "Images included" }
      : {
          id: "images",
          check: "info",
          title: "Text only",
          subtitle: "Pictures won't load offline",
        },
  );
  if (s.aiScanWanted)
    rows.push(
      s.aiReady
        ? { id: "ai", check: "ok", title: "AI Lens will pre-scan the pack" }
        : {
            id: "ai",
            check: "warn",
            title: "AI Lens isn't ready",
            subtitle: "The pre-scan is skipped until the model is set up",
          },
    );
  if (s.freeBytes !== null) {
    const tight = s.freeBytes < s.plannedBytes * 2 + 500 * 1024 * 1024;
    rows.push({
      id: "storage",
      check: tight ? "warn" : "ok",
      title: `${formatBytes(s.freeBytes)} free on this device`,
      subtitle: tight ? "Space is tight — pick a smaller pack size" : undefined,
    });
  }
  if (s.outboxCount > 0)
    rows.push({
      id: "outbox",
      check: "info",
      title: `${s.outboxCount} action${s.outboxCount === 1 ? "" : "s"} waiting to send`,
      subtitle: "They go out when you're online",
    });
  return rows;
}

const ICON: Record<Check, IoniconName> = {
  ok: "checkmark-circle",
  warn: "alert-circle",
  info: "information-circle-outline",
};

/** "Before you fly" — a quiet checklist of what the pack will and won't do. */
export function PreflightChecklist({
  state,
  onOpenAiLens,
}: {
  state: PreflightState;
  onOpenAiLens: () => void;
}) {
  const t = useTheme();
  const tint: Record<Check, string> = {
    ok: t.colors.success,
    warn: t.colors.warning,
    info: t.colors.textSecondary,
  };
  return (
    <SettingsGroup header="Before you fly" testID="pack-preflight">
      {preflightChecks(state).map((row) => (
        <ListRow
          key={row.id}
          title={row.title}
          subtitle={row.subtitle}
          icon={ICON[row.check]}
          iconTint={tint[row.check]}
          accessory={
            row.id === "ai" && row.check === "warn" ? "chevron" : undefined
          }
          onPress={
            row.id === "ai" && row.check === "warn" ? onOpenAiLens : undefined
          }
          accessibilityLabel={`${row.check === "warn" ? "Warning: " : ""}${row.title}${
            row.subtitle ? `. ${row.subtitle}` : ""
          }`}
        />
      ))}
    </SettingsGroup>
  );
}

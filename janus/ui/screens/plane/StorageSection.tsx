import React from "react";
import { Alert, View, StyleSheet } from "react-native";

import { useTheme } from "../../theme";
import { sourceTint } from "../../sourceLook";
import type { SourceKind } from "../../../core/ids";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { ActionRow, SegmentedRow } from "../../components/SettingRows";
import { removePackedGroup, type PackGroup } from "../../../app/offlinePack";
import { formatBytes } from "../../../app/packPlanner";
import { PACK_EXPIRE_DAYS } from "../../../app/packPrefs";

const EXPIRE_OPTIONS = PACK_EXPIRE_DAYS.map((d) => ({
  id: String(d),
  label: d === 0 ? "Never" : `${d} days`,
}));

/** How many breakdown rows show before the long tail is summarized. */
const BREAKDOWN_ROWS = 6;

/**
 * Where the space goes: the pack (by community, each removable), the cached
 * browsing data (clearable separately — neither clear touches the other),
 * when the pack deletes itself, and deleting it now.
 */
export function StorageSection({
  packBytes,
  groups,
  browsingBytes,
  expireDays,
  onExpireDays,
  onClearBrowsing,
  onDeletePack,
  disabled,
}: {
  packBytes: number;
  groups: PackGroup[];
  browsingBytes: number;
  expireDays: number;
  onExpireDays: (d: number) => void;
  onClearBrowsing: () => void;
  onDeletePack: () => void;
  disabled: boolean;
}) {
  const t = useTheme();
  const hasPack = groups.length > 0;
  const shown = groups.slice(0, BREAKDOWN_ROWS);
  const rest = groups.slice(BREAKDOWN_ROWS);
  const confirmRemove = (g: PackGroup) =>
    Alert.alert(
      `Remove ${g.community}?`,
      `Takes its ${g.threads} packed thread${g.threads === 1 ? "" : "s"} out of the pack.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => removePackedGroup(g.key),
        },
      ],
    );
  return (
    <>
      {hasPack ? (
        <SettingsGroup
          header="In your pack"
          footer="Tap a community to take it out of the pack. Sizes are approximate."
          testID="pack-breakdown"
        >
          {shown.map((g) => (
            <ListRow
              key={g.key}
              title={g.community}
              subtitle={`${g.threads} thread${g.threads === 1 ? "" : "s"}`}
              leading={
                <View
                  style={[
                    styles.dot,
                    {
                      borderRadius: t.radius.pill,
                      backgroundColor: sourceTint(
                        t.colors,
                        g.source as SourceKind,
                      ),
                    },
                  ]}
                />
              }
              value={g.bytes > 0 ? formatBytes(g.bytes) : undefined}
              disabled={disabled}
              onPress={() => confirmRemove(g)}
              accessibilityLabel={`${g.community}, ${g.threads} threads${
                g.bytes > 0 ? `, about ${formatBytes(g.bytes)}` : ""
              }`}
              hint="Removes this community from the pack"
            />
          ))}
          {rest.length > 0 ? (
            <ListRow
              title={`${rest.length} more`}
              subtitle={`${rest.reduce((n, g) => n + g.threads, 0)} threads`}
              icon="ellipsis-horizontal"
            />
          ) : null}
        </SettingsGroup>
      ) : null}
      <SettingsGroup
        header="Storage"
        footer="Recent browsing is what Janus kept from feeds, threads, profiles and your inbox — it fills in offline where the pack doesn't. Clearing one never clears the other."
        testID="pack-storage"
      >
        <ListRow
          title="Your pack"
          icon="airplane-outline"
          value={hasPack ? `~${formatBytes(packBytes)}` : "Empty"}
        />
        <ListRow
          title="Recent browsing"
          icon="time-outline"
          value={`~${formatBytes(browsingBytes)}`}
        />
        <ActionRow
          title="Clear cached browsing data"
          icon="trash-outline"
          destructive
          disabled={disabled}
          onPress={onClearBrowsing}
          testID="pack-clear-browsing"
        />
        {hasPack ? (
          <ActionRow
            title="Delete pack"
            icon="trash-outline"
            destructive
            disabled={disabled}
            onPress={onDeletePack}
            testID="pack-delete"
          />
        ) : null}
      </SettingsGroup>
      <SettingsGroup
        header="Delete pack automatically"
        footer={
          expireDays > 0
            ? `Deletes the pack ${expireDays} days after it was packed — only while you're online, so a long trip never loses it.`
            : "Keep the pack until you delete or refresh it."
        }
      >
        <SegmentedRow
          label="Delete after"
          value={String(expireDays)}
          options={EXPIRE_OPTIONS}
          onChange={(v) => onExpireDays(Number(v))}
          disabled={disabled}
          testID="pack-expire"
        />
      </SettingsGroup>
    </>
  );
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8 },
});

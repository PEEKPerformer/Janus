import React from "react";
import { ScrollView, StyleSheet } from "react-native";

import { useTheme } from "../../theme";
import { Chip } from "../../components/Chip";
import type { FlairChip } from "../../flairFilter";
import type { FollowedSeries } from "../../../app/threadSeries";

/** Followed thread series in this community: a quick strip to each edition. */
export function SeriesChips({
  series,
  openingId,
  onOpen,
}: {
  series: FollowedSeries[];
  /** The series whose latest edition is being looked up (shows a spinner). */
  openingId: string | null;
  onOpen: (s: FollowedSeries) => unknown;
}) {
  const t = useTheme();
  return (
    <ScrollView
      horizontal
      // iOS gives the status-bar tap to a list only when it's the one
      // scroll view on screen that wants it.
      scrollsToTop={false}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[
        styles.chipRow,
        { paddingHorizontal: t.spacing.md, gap: t.spacing.sm },
      ]}
    >
      {series.map((s) => (
        <Chip
          key={s.id}
          label={s.label}
          icon="calendar-outline"
          loading={openingId === s.id}
          onPress={() => void onOpen(s)}
          accessibilityLabel={`Open the latest ${s.label}`}
          style={styles.seriesChip}
        />
      ))}
    </ScrollView>
  );
}

/** Flair browsing: tap a flair to scope the community feed to it. */
export function FlairChips({
  chips,
  active: activeFlair,
  onSelect,
}: {
  chips: FlairChip[];
  active: string | null;
  onSelect: (flair: string | null) => void;
}) {
  const t = useTheme();
  return (
    <ScrollView
      horizontal
      // iOS gives the status-bar tap to a list only when it's the one
      // scroll view on screen that wants it.
      scrollsToTop={false}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[
        styles.chipRow,
        { paddingHorizontal: t.spacing.md, gap: t.spacing.sm },
      ]}
    >
      {chips.map((f) => {
        const active = activeFlair === f.text;
        return (
          <Chip
            key={f.text}
            label={f.text}
            count={f.count}
            selected={active}
            onPress={() => onSelect(active ? null : f.text)}
            accessibilityLabel={`Filter by flair ${f.text}`}
          />
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  chipRow: { paddingVertical: 6, alignItems: "center" },
  seriesChip: { maxWidth: 280 },
});

import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme, withAlpha } from "../theme";
import { compactNumber, spokenQuantity } from "../format";
import type { PollData } from "../../core/model";

/**
 * Read-only poll display (Reddit poll_data). Tallies render as proportional
 * bars when available; while a poll is open and you haven't voted, Reddit hides
 * per-option counts, so we show the options without bars. Casting a vote needs
 * Reddit's OAuth GraphQL endpoint, which the cookie transport can't reach — so
 * this is deliberately display-only, with an honest note. When the total is
 * unknown too (the app API hides it with the tallies), no vote count shows.
 */
export function PollView({ poll }: { poll: PollData }) {
  const t = useTheme();
  const counts = poll.options.map((o) => o.voteCount ?? 0);
  const max = Math.max(1, ...counts);
  const haveTallies = poll.options.some((o) => o.voteCount !== undefined);
  const total =
    poll.totalVotes ??
    (haveTallies ? counts.reduce((a, b) => a + b, 0) : undefined);

  const status = poll.closed ? "Final results" : "Open poll";

  return (
    <View
      style={[
        styles.wrap,
        { borderColor: t.colors.border, borderRadius: t.radius.md },
      ]}
    >
      {poll.options.map((o) => {
        const picked = o.id === poll.userSelection;
        const pct =
          haveTallies && total
            ? Math.round(((o.voteCount ?? 0) / total) * 100)
            : undefined;
        return (
          <View
            key={o.id}
            style={styles.option}
            accessible
            accessibilityLabel={[
              o.text,
              pct !== undefined ? `${pct} percent` : null,
              picked ? "your vote" : null,
            ]
              .filter(Boolean)
              .join(", ")}
          >
            {haveTallies ? (
              <View
                style={[
                  styles.bar,
                  {
                    width: `${Math.round(((o.voteCount ?? 0) / max) * 100)}%`,
                    backgroundColor: picked
                      ? withAlpha(t.colors.accent, 0.2)
                      : t.colors.bgElevated,
                    borderRadius: t.radius.sm,
                  },
                ]}
              />
            ) : null}
            <View style={styles.optionRow}>
              {picked ? (
                <Ionicons
                  name="checkmark-circle"
                  size={t.iconSize.sm}
                  color={t.colors.accentText}
                  style={{ marginRight: 6 }}
                />
              ) : null}
              <Text
                style={[
                  picked ? t.type.label : t.type.meta,
                  {
                    color: t.colors.text,
                    flex: 1,
                  },
                ]}
                numberOfLines={2}
              >
                {o.text}
              </Text>
              {pct !== undefined ? (
                <Text
                  style={[
                    t.type.meta,
                    { color: t.colors.textSecondary, marginLeft: 8 },
                  ]}
                >
                  {pct}%
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
      <Text
        style={[t.type.small, { color: t.colors.textTertiary, marginTop: 8 }]}
        accessibilityLabel={
          total === undefined
            ? status
            : `${spokenQuantity(total, "vote")}, ${status}`
        }
      >
        {total === undefined
          ? status
          : `${compactNumber(total)} vote${total === 1 ? "" : "s"} · ${status}`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 12, padding: 12, borderWidth: StyleSheet.hairlineWidth },
  option: { marginBottom: 8, justifyContent: "center", minHeight: 34 },
  bar: { ...StyleSheet.absoluteFillObject, right: undefined, height: "100%" },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
});

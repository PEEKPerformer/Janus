import React from "react";

import { DrawerRow } from "../../components/CommunityRow";
import { IconButton } from "../../components/IconButton";
import { JText } from "../../components/JText";
import { SectionHeader } from "../../components/SectionHeader";
import { useTheme } from "../../theme";

/** Search before anything is typed: what you searched for last. */
export function RecentSearches({
  queries,
  hint,
  onSearch,
  onForget,
  onClear,
}: {
  queries: string[];
  /** Said instead while there are none. */
  hint: string;
  onSearch: (query: string) => void;
  onForget: (query: string) => void;
  onClear: () => void;
}) {
  const t = useTheme();
  if (queries.length === 0)
    return (
      <JText
        variant="meta"
        tone="tertiary"
        style={{
          textAlign: "center",
          marginTop: t.spacing.xxl,
          paddingHorizontal: t.spacing.xl,
        }}
      >
        {hint}
      </JText>
    );
  return (
    <>
      <SectionHeader
        title="Recent"
        first
        action={{ label: "Clear", onPress: onClear }}
      />
      {queries.map((q) => (
        <DrawerRow
          key={q}
          title={q}
          icon="time-outline"
          accessibilityLabel={`Search for ${q}`}
          onPress={() => onSearch(q)}
          trailing={
            <IconButton
              icon="close"
              label={`Remove ${q} from recent searches`}
              size="sm"
              tone="tertiary"
              onPress={() => onForget(q)}
            />
          }
        />
      ))}
    </>
  );
}

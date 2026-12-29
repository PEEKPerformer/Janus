/**
 * SectionHeader — the one uppercase, tracked section label (replaces the ten
 * hand-rolled copies). Write titles in Title Case; the caption style uppercases
 * them visually so VoiceOver reads words, not letters.
 *
 * API:
 *   <SectionHeader
 *     title: string
 *     action?: { label: string; onPress: () => void }   // trailing text button ("Edit", "See all")
 *     first?: boolean        // tighter top margin for the first section on a page
 *     inset?: boolean        // horizontal padding (default true; false when the parent already pads)
 *     testID?, style?
 *   />
 *
 * Renders with accessibilityRole="header", so VoiceOver's headings rotor jumps between sections.
 * Example: <SectionHeader title="Your communities" action={{ label: "Edit", onPress: edit }} />
 */
import React from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { JText } from "./JText";
import { useTheme } from "../theme";
import { useSettingsHighlight } from "./settingsHighlight";

export interface SectionHeaderProps {
  title: string;
  /** `spoken`: for VoiceOver, where "Hide" alone doesn't say what it hides. */
  action?: { label: string; spoken?: string; onPress: () => void };
  first?: boolean;
  inset?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function SectionHeader({
  title,
  action,
  first,
  inset = true,
  testID,
  style,
}: SectionHeaderProps) {
  const t = useTheme();
  // A Settings search hit that names a whole section scrolls to it.
  const hl = useSettingsHighlight(title);
  return (
    <View
      ref={hl.ref}
      onLayout={hl.onLayout}
      testID={testID}
      style={[
        styles.row,
        {
          paddingHorizontal: inset ? t.spacing.lg : 0,
          marginTop: first ? t.spacing.sm : t.spacing.xl,
          paddingBottom: t.spacing.sm,
        },
        style,
      ]}
    >
      <JText
        variant="caption"
        tone={hl.highlighted ? "accent" : "tertiary"}
        accessibilityRole="header"
        style={styles.title}
        numberOfLines={1}
      >
        {title}
      </JText>
      {action ? (
        <Pressable
          onPress={action.onPress}
          accessibilityRole="button"
          accessibilityLabel={action.spoken ?? action.label}
          hitSlop={8}
          style={({ pressed }) => [
            styles.action,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <JText variant="label" tone="accent">
            {action.label}
          </JText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-end" },
  title: { flex: 1 },
  // A bigger target that takes no more room: the margins give it back.
  action: {
    paddingVertical: 6,
    marginVertical: -6,
    paddingHorizontal: 8,
    marginHorizontal: -8,
  },
});

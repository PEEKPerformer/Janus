/**
 * ListGroup (alias SettingsGroup) — an iOS inset-grouped card: optional
 * SectionHeader above, rows clipped to rounded corners, optional footer note.
 *
 * API:
 *   <ListGroup
 *     header?: string                                   // rendered as <SectionHeader>
 *     headerAction?: { label: string; onPress: () => void }
 *     footer?: string | ReactNode                       // small tertiary note under the card
 *     first?: boolean                                   // tighter top margin (first group on a page)
 *     inset?: boolean                                   // horizontal margin (default true)
 *     testID?, style?
 *   >
 *     <ListRow … /> <ListRow … />
 *   </ListGroup>
 *
 * Each direct element child gets `position` ("only" | "first" | "middle" |
 * "last") injected unless it sets one, so ListRows draw inset separators
 * correctly. Custom row components should accept + forward `position`.
 * `null`/`false` children are skipped (conditional rows are fine) and
 * Fragments are unwrapped.
 *
 * Example:
 *   <ListGroup header="Appearance" footer="Applies to every screen.">
 *     <ListRow title="Theme" value="System" accessory="chevron" onPress={…} />
 *     <ListRow title="True black" accessory="toggle" toggleValue={…} onToggle={…} />
 *   </ListGroup>
 */
import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { SectionHeader } from "./SectionHeader";
import { JText } from "./JText";
import type { RowPosition } from "./ListRow";
import { useTheme } from "../theme";

export interface ListGroupProps {
  header?: string;
  headerAction?: { label: string; onPress: () => void };
  footer?: string | React.ReactNode;
  first?: boolean;
  inset?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

type RowElement = React.ReactElement<{ position?: RowPosition }>;

/** Element children, with Fragments unwrapped so each row gets a position. */
function flattenRows(children: React.ReactNode): RowElement[] {
  const out: RowElement[] = [];
  React.Children.toArray(children).forEach((c) => {
    if (!React.isValidElement(c)) return;
    if (c.type === React.Fragment) {
      out.push(
        ...flattenRows((c.props as { children?: React.ReactNode }).children),
      );
    } else {
      out.push(c as RowElement);
    }
  });
  return out;
}

function positionFor(i: number, n: number): RowPosition {
  if (n === 1) return "only";
  if (i === 0) return "first";
  if (i === n - 1) return "last";
  return "middle";
}

export function ListGroup({
  header,
  headerAction,
  footer,
  first,
  inset = true,
  testID,
  style,
  children,
}: ListGroupProps) {
  const t = useTheme();
  const rows = flattenRows(children);
  const n = rows.length;
  const margin = inset ? t.spacing.lg : 0;
  return (
    <View testID={testID} style={[{ marginHorizontal: margin }, style]}>
      {header ? (
        <SectionHeader title={header} action={headerAction} first={first} />
      ) : first ? null : (
        <View style={{ height: t.spacing.xl }} />
      )}
      {n > 0 ? (
        <View
          style={[
            styles.card,
            {
              borderRadius: t.radius.md,
              backgroundColor: t.colors.card,
              borderColor: t.colors.border,
            },
          ]}
        >
          {rows.map((row, i) => (
            // Index keys: unwrapped Fragment children can repeat toArray keys.
            <React.Fragment key={i}>
              {row.props.position
                ? row
                : React.cloneElement(row, { position: positionFor(i, n) })}
            </React.Fragment>
          ))}
        </View>
      ) : null}
      {footer ? (
        typeof footer === "string" ? (
          <JText
            variant="small"
            tone="tertiary"
            style={{
              paddingHorizontal: t.spacing.lg,
              marginTop: t.spacing.sm,
            }}
          >
            {footer}
          </JText>
        ) : (
          footer
        )
      ) : null}
    </View>
  );
}

/** Settings pages use the same inset-grouped card. */
export const SettingsGroup = ListGroup;

const styles = StyleSheet.create({
  card: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
});

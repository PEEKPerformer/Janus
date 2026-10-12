/**
 * CharCounter — a quiet length counter for composers (W9). Renders nothing
 * until the text reaches 80% of `limit`, then "1,234 / 10,000" in the tertiary
 * tone, turning danger once over the limit (callers disable submit then — use
 * {@link overLimit}). VoiceOver reads "N characters left" / "N over the limit".
 *
 * API:
 *   <CharCounter length={text.length} limit={10000} testID? style? />
 *   overLimit(text, limit)  // true when limit is set and text is longer
 */
import React from "react";
import type { StyleProp, TextStyle } from "react-native";
import { JText } from "./JText";

const WARN_AT = 0.8;

export function overLimit(text: string, limit?: number): boolean {
  return limit !== undefined && limit > 0 && text.length > limit;
}

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

export function CharCounter({
  length,
  limit,
  testID,
  style,
}: {
  length: number;
  limit?: number;
  testID?: string;
  style?: StyleProp<TextStyle>;
}) {
  if (!limit || length < limit * WARN_AT) return null;
  const over = length > limit;
  const left = limit - length;
  return (
    <JText
      variant="small"
      tone={over ? "danger" : "tertiary"}
      accessibilityLiveRegion="polite"
      accessibilityLabel={
        over
          ? `${fmt(-left)} characters over the limit`
          : `${fmt(left)} characters left`
      }
      testID={testID ?? "char-counter"}
      style={style}
    >
      {fmt(length)} / {fmt(limit)}
    </JText>
  );
}

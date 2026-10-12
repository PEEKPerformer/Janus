/**
 * CharCounter — a quiet length counter for composers (W9). Renders nothing
 * until the text reaches 80% of `limit`, then "1,234 / 10,000" in the tertiary
 * tone, turning danger once over the limit (callers disable submit then — use
 * {@link overLimit}). VoiceOver reads "N characters left" / "N over the limit".
 * Crossing into the warning range or over the limit is announced once per
 * crossing (iOS has no live regions), not on every keystroke.
 *
 * API:
 *   <CharCounter length={text.length} limit={10000} testID? style? />
 *   overLimit(text, limit)  // true when limit is set and text is longer
 */
import React, { useEffect, useRef } from "react";
import type { StyleProp, TextStyle } from "react-native";
import { JText } from "./JText";
import { announce } from "../a11y";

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
  const bucket: "none" | "near" | "over" =
    !limit || length < limit * WARN_AT
      ? "none"
      : length > limit
        ? "over"
        : "near";
  const prevBucket = useRef(bucket);
  useEffect(() => {
    const prev = prevBucket.current;
    prevBucket.current = bucket;
    if (bucket === prev || bucket === "none" || !limit) return;
    announce(
      bucket === "over"
        ? `Over the character limit by ${fmt(length - limit)}`
        : `${fmt(limit - length)} characters left`,
    );
    // Only bucket crossings speak; the length at that moment is the payload.
  }, [bucket]);
  if (!limit || bucket === "none") return null;
  const over = bucket === "over";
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

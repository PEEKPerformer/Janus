import type React from "react";
import { useCallback, useEffect, useReducer, useRef } from "react";
import type { LayoutChangeEvent } from "react-native";

import { SWAP_TOP_SLOP, type FeedSwapGate } from "./useFeedCache";

/** One card or chip row above the list. */
export interface HeaderPart {
  key: string;
  node: React.ReactElement;
}

/**
 * Keeps the list header still while you read. Its cards come and go with
 * things that happen anywhere in the feed — a source fails on page 6, your
 * inbox is checked, a tip retires — and with FlashList's anchoring off, each
 * one would push the whole list down or up by its height, while the card
 * itself is off screen at the top.
 *
 * - A part that turns up while the list is scrolled waits for the top
 *   (`held` names it meanwhile, so the news can be told another way).
 * - A part that goes away while the header is out of sight keeps its place
 *   until the top. With the header in view it goes at once: that's you
 *   dismissing it.
 *
 * Parts already showing always render their latest node. Re-renders only
 * when something is waiting and the list arrives at the top.
 */
export function useSteadyHeader(
  gate: Pick<FeedSwapGate, "offset" | "onReachTop">,
  wanted: (HeaderPart | null)[],
): {
  parts: HeaderPart[];
  held: ReadonlySet<string>;
  /** Give this to the header view: "out of sight" needs its height. */
  onLayout: (e: LayoutChangeEvent) => void;
} {
  const want = wanted.filter((p): p is HeaderPart => !!p);
  const shown = useRef<HeaderPart[]>([]);
  const height = useRef(0);
  const [, settle] = useReducer((n: number) => n + 1, 0);

  const y = gate.offset();
  let parts = want;
  if (y > SWAP_TOP_SLOP) {
    const latest = new Map(want.map((p) => [p.key, p]));
    const outOfSight = y >= height.current;
    parts = shown.current.flatMap((p) => {
      const now = latest.get(p.key);
      return now ? [now] : outOfSight ? [p] : [];
    });
  }
  shown.current = parts;
  if (parts.length === 0) height.current = 0;

  const showing = new Set(parts.map((p) => p.key));
  const held = new Set(
    want.filter((p) => !showing.has(p.key)).map((p) => p.key),
  );
  const waiting = held.size > 0 || parts.length > want.length;
  const { offset, onReachTop } = gate;
  useEffect(() => {
    if (!waiting) return;
    // A new list (the "N new posts" pill, list ⇄ gallery) starts at its top,
    // but this render still saw how far the old one was scrolled: the gate is
    // reset in an effect before this one, so that arrival has been and gone.
    if (offset() > SWAP_TOP_SLOP) return onReachTop(settle);
    settle();
  }, [waiting, offset, onReachTop]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    height.current = e.nativeEvent.layout.height;
  }, []);
  return { parts, held, onLayout };
}

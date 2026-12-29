import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";
import { Dimensions } from "react-native";
import type { FlashListRef } from "@shopify/flash-list";
import Animated, {
  runOnUI,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import { isReduceMotionOn, SPRING } from "../../motion";

/** One mounted row: how far from its place it starts, and if it's new. */
interface Slot {
  offset: SharedValue<number>;
  fade: SharedValue<number>;
}

export interface FoldMotion {
  /** 1 when a fold begins, sprung to 0; every row moves on it. */
  progress: SharedValue<number>;
  /** A row's cell now shows `key`. Returns the detach. */
  attach: (key: string, slot: Slot) => () => void;
}

/** Where the list goes along with a fold (see {@link useFoldMotion}). */
export interface Landing {
  key: string;
  /** Below the top of the screen. */
  y: number;
  /** How far the list is scrolled now. */
  from: number;
  /** The height of what's above the first row. */
  header: number;
}

/** A row that attaches this long after a fold began still joins it. */
const SETTLED_MS = 450;

function begin(
  progress: SharedValue<number>,
  moves: { slot: Slot; by: number; fresh: boolean }[],
) {
  "worklet";
  // A fold on top of one still running: each row carries on from where it is.
  const left = progress.value;
  for (const { slot, by, fresh } of moves) {
    slot.offset.value = slot.offset.value * left + by;
    slot.fade.value = fresh ? 1 : slot.fade.value * left;
  }
  progress.value = 1;
  progress.value = withSpring(0, SPRING.gentle);
}

/**
 * Folding and unfolding replies, drawn as a move instead of a jump: the rows
 * below slide from where they were to where they are, and unfolded ones fade
 * in. Only transforms, on the UI thread: the list itself lays out at once, so
 * scrolling, tapping or folding again never waits for it.
 *
 * Call `prepare` right before the change and hand `onCommit` to the list
 * (`onCommitLayoutEffect`: laid out, not painted yet). Rows go in a
 * {@link FoldRow}. When the list is about to be moved as well, so that row
 * `key` is `y` below the top, say so: rows then come from where they were on
 * the screen, not from where they were in the list.
 */
export function useFoldMotion<Row>(
  listRef: RefObject<FlashListRef<Row> | null>,
  rows: Row[],
  keyOf: (row: Row) => string,
): {
  motion: FoldMotion;
  prepare: (landing?: Landing) => void;
  onCommit: () => void;
} {
  const progress = useSharedValue(0);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const slots = useRef(new Map<string, Slot>()).current;
  const before = useRef<{
    rows: Row[];
    tops: Map<string, number>;
    landing?: Landing;
  } | null>(null);
  const last = useRef({ at: 0, by: new Map<string, number>() });

  const attach = useCallback(
    (key: string, slot: Slot) => {
      slots.set(key, slot);
      // A cell that comes into view (or is reused) while rows are moving
      // moves with them. At rest there's nothing to set: `progress` is 0.
      const { at, by } = last.current;
      if (Date.now() - at < SETTLED_MS) {
        slot.offset.value = by.get(key) ?? 0;
        slot.fade.value = by.has(key) ? 0 : 1;
      }
      return () => {
        if (slots.get(key) === slot) slots.delete(key);
      };
    },
    [slots],
  );

  const motion = useMemo(() => ({ progress, attach }), [attach]);

  const topOf = useCallback(
    (i: number) => listRef.current?.getLayout?.(i)?.y,
    [listRef],
  );

  const prepare = useCallback(
    (landing?: Landing) => {
      before.current = null;
      if (isReduceMotionOn()) return;
      const tops = new Map<string, number>();
      rowsRef.current.forEach((row, i) => {
        const y = topOf(i);
        if (y !== undefined) tops.set(keyOf(row), y);
      });
      before.current = { rows: rowsRef.current, tops, landing };
    },
    [keyOf, topOf],
  );

  const onCommit = useCallback(() => {
    const was = before.current;
    const now = rowsRef.current;
    // Not ours yet: the list committing something else.
    if (!was || was.rows === now) return;
    before.current = null;
    // Never from further than a screen away: a long thread would streak by.
    const reach = Dimensions.get("window").height;
    const by = new Map<string, number>();
    // How far the list itself is about to move.
    let moved = 0;
    const { landing } = was;
    if (landing) {
      const at = now.findIndex((row) => keyOf(row) === landing.key);
      const top = at < 0 ? undefined : topOf(at);
      if (top !== undefined) {
        // Near the thread's end it stops short: this is as far as it goes.
        const list = listRef.current;
        const all = list?.getChildContainerDimensions?.().height;
        const seen = list?.getWindowSize?.().height;
        const end =
          all === undefined || seen === undefined
            ? Infinity
            : landing.header + all - seen;
        const to = Math.min(landing.header + top - landing.y, end);
        moved = Math.max(0, to) - landing.from;
      }
    }
    now.forEach((row, i) => {
      const from = was.tops.get(keyOf(row));
      const to = topOf(i);
      if (from === undefined || to === undefined) return;
      by.set(keyOf(row), Math.max(-reach, Math.min(reach, from - to + moved)));
    });
    last.current = { at: Date.now(), by };
    runOnUI(begin)(
      motion.progress,
      [...slots].map(([key, slot]) => ({
        slot,
        by: by.get(key) ?? 0,
        fresh: !by.has(key),
      })),
    );
  }, [listRef, keyOf, topOf, slots, motion]);

  return { motion, prepare, onCommit };
}

/** A row that moves when others fold (see {@link useFoldMotion}). */
export function FoldRow({
  rowKey,
  motion,
  children,
}: {
  rowKey: string;
  motion: FoldMotion;
  children: React.ReactNode;
}) {
  const { progress, attach } = motion;
  const offset = useSharedValue(0);
  const fade = useSharedValue(0);
  useLayoutEffect(() => attach(rowKey, { offset, fade }), [rowKey, attach]);
  const style = useAnimatedStyle(() => ({
    opacity: 1 - fade.value * progress.value,
    transform: [{ translateY: offset.value * progress.value }],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

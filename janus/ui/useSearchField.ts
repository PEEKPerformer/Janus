import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { TextInput } from "react-native";

/**
 * An UNCONTROLLED single-line search field whose text drives heavy work
 * (list filtering, a remote search) without ever losing keystrokes.
 *
 * Why: a controlled `<TextInput value={query}>` echoes every render's `value`
 * back to the native field (Fabric pushes it as TextInput state). When the
 * first keystroke of a fast burst kicks off a heavy synchronous render — the
 * drawer swapping its whole list for search results, a remote search starting
 * — that echo can land after UIKit has already accepted the next keys, and the
 * stale text overwrites them: the field keeps only "l" of "linux", caret
 * parked mid-word. An uncontrolled field (`defaultValue`, no `value`) never
 * receives text from JS, so the native side stays the source of truth.
 *
 * - `query` is the SETTLED text: set in a transition (after `debounceMs` of
 *   quiet when > 0), so a keystroke never re-renders the screen synchronously
 *   and React can drop intermediate renders during a burst.
 * - `hasText` (the clear button) settles with it; React skips the re-render
 *   when it doesn't flip.
 * - `clear()` empties the native field through its ref (no `onChangeText`
 *   fires for that) and resets both values at once.
 * - `flush()` settles the live text immediately (Return before the debounce).
 */
export function useSearchField({
  initial = "",
  debounceMs = 0,
}: { initial?: string; debounceMs?: number } = {}) {
  const inputRef = useRef<TextInput>(null);
  /** The live field text (native truth, mirrored from onChangeText). */
  const draft = useRef(initial);
  const [query, setQuery] = useState(initial);
  const [hasText, setHasText] = useState(initial.length > 0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const onChangeText = useCallback(
    (text: string) => {
      draft.current = text;
      const settle = () => {
        timer.current = null;
        startTransition(() => {
          setQuery(draft.current);
          setHasText(draft.current.length > 0);
        });
      };
      cancel();
      if (debounceMs > 0) timer.current = setTimeout(settle, debounceMs);
      else settle();
    },
    [debounceMs, cancel],
  );

  const clear = useCallback(() => {
    cancel();
    draft.current = "";
    inputRef.current?.clear();
    setHasText(false);
    setQuery("");
  }, [cancel]);

  const flush = useCallback(() => {
    cancel();
    setQuery(draft.current);
    setHasText(draft.current.length > 0);
    return draft.current;
  }, [cancel]);

  const focus = useCallback(() => inputRef.current?.focus(), []);

  /** Spread onto the `<TextInput>` (it must NOT also get a `value`). */
  const inputProps = useMemo(
    () => ({ ref: inputRef, defaultValue: initial, onChangeText }),
    // `initial` only seeds the mount; later changes must not reset the field.
    [onChangeText],
  );

  return {
    inputRef,
    inputProps,
    query,
    hasText,
    draft,
    clear,
    flush,
    focus,
  };
}

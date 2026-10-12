import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import type { SourceAdapter } from "../core/adapter";
import type { EditResult, Selection } from "./markdownEditor";
import {
  MENTION_DEBOUNCE_MS,
  MENTION_MIN_QUERY,
  detectMentionToken,
  insertMention,
  searchMentions,
  type MentionKind,
  type MentionSuggestion,
  type MentionToken,
} from "./mentions";

interface Results {
  key: string;
  kind: MentionKind;
  items: MentionSuggestion[];
}

const CACHE_MAX = 40;

function queryKey(t: MentionToken): string {
  return `${t.kind}:${t.query.toLowerCase()}@${(t.host ?? "").toLowerCase()}`;
}

/**
 * The stateful half of W30: watches the text + caret, debounces (200 ms), and
 * queries the OWNING adapter for the token at the caret. Only the latest
 * request may land — earlier ones are aborted and their answers dropped — and
 * results are cached per query so backspacing doesn't refetch. The previous
 * results stay up while the next query loads (no flicker); the strip hides as
 * soon as the caret leaves the token.
 */
export function useMentionAutocomplete({
  adapter,
  text,
  selection,
  enabled = true,
  debounceMs = MENTION_DEBOUNCE_MS,
}: {
  /** The adapter that owns what's being written (W2); null disables. */
  adapter: SourceAdapter | null | undefined;
  text: string;
  selection: Selection;
  enabled?: boolean;
  debounceMs?: number;
}) {
  const source =
    adapter?.source === "reddit" || adapter?.source === "lemmy"
      ? adapter.source
      : undefined;
  const token = useMemo(
    () =>
      enabled && adapter ? detectMentionToken(text, selection, source) : null,
    [enabled, adapter, text, selection.start, selection.end, source],
  );
  const active = !!token && token.query.length >= MENTION_MIN_QUERY;
  const key = active && token ? queryKey(token) : null;

  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false);
  const cache = useRef(new Map<string, MentionSuggestion[]>());
  const seq = useRef(0);
  const ctrl = useRef<AbortController | null>(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  // A different account/instance answers differently.
  useEffect(() => {
    cache.current.clear();
    setResults(null);
  }, [adapter]);

  useEffect(() => {
    if (!key || !adapter) {
      // Left the token: cancel whatever is in flight.
      seq.current++;
      ctrl.current?.abort();
      ctrl.current = null;
      setLoading(false);
      if (!key) setResults(null);
      return;
    }
    const kind = tokenRef.current!.kind;
    const hit = cache.current.get(key);
    if (hit) {
      seq.current++;
      ctrl.current?.abort();
      setLoading(false);
      setResults({ key, kind, items: hit });
      return;
    }
    const timer = setTimeout(() => {
      const tok = tokenRef.current;
      if (!tok) return;
      const req = ++seq.current;
      ctrl.current?.abort();
      const c =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      ctrl.current = c;
      setLoading(true);
      searchMentions(adapter, tok, c?.signal)
        .then((items) => {
          if (req !== seq.current) return;
          cache.current.set(key, items);
          if (cache.current.size > CACHE_MAX) {
            const oldest = cache.current.keys().next().value;
            if (oldest !== undefined) cache.current.delete(oldest);
          }
          setResults({ key, kind, items });
          if (items.length)
            AccessibilityInfo.announceForAccessibility?.(
              `${items.length} suggestion${items.length === 1 ? "" : "s"}`,
            );
        })
        .catch(() => {
          if (req !== seq.current) return;
          setResults({ key, kind, items: [] });
        })
        .finally(() => {
          if (req === seq.current) setLoading(false);
        });
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [key, adapter, debounceMs]);

  useEffect(
    () => () => {
      seq.current++;
      ctrl.current?.abort();
    },
    [],
  );

  // Previous results of the SAME kind stay up while the next query loads.
  const shown = active && results && token && results.kind === token.kind;
  return {
    token: active ? token : null,
    items: shown ? results.items : [],
    /** Results are for an older query (the next one is on its way). */
    stale: !!shown && results.key !== key,
    loading,
    visible: !!shown,
    /** The edit that replaces the token with `item`. */
    select(item: MentionSuggestion): EditResult | null {
      const tok = tokenRef.current;
      if (!tok) return null;
      seq.current++;
      ctrl.current?.abort();
      setResults(null);
      return insertMention(text, tok, item.insert);
    },
  };
}

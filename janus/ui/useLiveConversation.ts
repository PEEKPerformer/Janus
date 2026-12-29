import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import type { SourceAdapter } from "../core/adapter";
import type { JanusId } from "../core/ids";
import type { DirectMessage } from "../core/model";
import { atPriority, type RequestPriority } from "../core/requestBudget";
import { readConditions } from "../app/aiLensConditions";
import { onForeground } from "../app/foregroundClock";
import { onInboxPoll, sameUser } from "./inboxLive";

/**
 * How often an open conversation asks for new messages by itself. Lemmy has
 * room for a conversational pace; Reddit's request budget doesn't.
 */
export const LIVE_DM_MS = { lemmy: 30_000, reddit: 90_000 } as const;
/** Coming back to it doesn't ask again within this long of an answer. */
export const BACK_AFTER_MS = 25_000;
/** After failures it asks half as often each time, down to this. */
const SLOWEST_MS = 10 * 60_000;
/** Most urgent first. */
const URGENCY: RequestPriority[] = ["interactive", "visible", "background"];

interface Focusable {
  isFocused?: () => boolean;
  addListener?: (event: "focus", fn: () => void) => () => void;
}

/**
 * New messages in the conversation you're looking at. The thread itself is
 * read once, newest page first, and pages back from there, so this keeps its
 * own list of what turned up since ({@link messages} is both, by id).
 *
 * It asks for the newest page on a timer, when you come back to the screen or
 * the app after a while, when the inbox poller sees a message from them it
 * doesn't have, and when {@link check} is called. Never while something else
 * is in front: what lands here is marked read.
 */
export function useLiveConversation({
  adapter,
  correspondentId,
  history,
  ready,
  navigation,
}: {
  adapter: SourceAdapter;
  correspondentId: JanusId;
  /** The loaded thread. */
  history: DirectMessage[];
  /** The first page has landed (until then there's nothing to add to). */
  ready: boolean;
  navigation: Focusable;
}): {
  messages: DirectMessage[];
  /** Ask now: how many new ones they wrote. Rejects when it couldn't ask. */
  check: () => Promise<number>;
  checking: boolean;
  /** Ask now, without a word either way. */
  peek: () => void;
} {
  const [since, setSince] = useState<DirectMessage[]>([]);
  const [checking, setChecking] = useState(false);

  const messages = useMemo(() => {
    if (since.length === 0) return history;
    // The newer copy wins: it knows whether they've read it.
    const byId = new Map(history.map((m) => [m.id, m]));
    for (const m of since) byId.set(m.id, m);
    return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
  }, [history, since]);
  const known = useRef(messages);
  known.current = messages;

  const inFlight = useRef<{ urgency: number; asked: Promise<number> } | null>(
    null,
  );
  const answeredAt = useRef(0);
  /** Starts the timer's wait over. */
  const rewind = useRef(() => {});
  const ask = useCallback(
    (priority: RequestPriority): Promise<number> => {
      const urgency = URGENCY.indexOf(priority);
      // Join one that's on its way, unless this one is more urgent: a
      // background request can sit out a low budget for half a minute and
      // then be dropped. Asked again, the budget moves that request up the
      // queue rather than sending a second.
      const now = inFlight.current;
      if (now && now.urgency <= urgency) return now.asked;
      const asked = atPriority(adapter, priority)
        .getMessageThread(correspondentId, { limit: 25 })
        .then(({ items }) => {
          answeredAt.current = Date.now();
          rewind.current();
          const have = new Map(known.current.map((m) => [m.id, m]));
          const news = items.filter((m) => {
            const held = have.get(m.id);
            return !held || held.read !== m.read;
          });
          if (news.length === 0) return 0;
          setSince((prev) => {
            const next = new Map(prev.map((m) => [m.id, m]));
            for (const m of news) next.set(m.id, m);
            return [...next.values()];
          });
          return news.filter((m) => !m.fromMe && !have.has(m.id)).length;
        })
        .finally(() => {
          if (inFlight.current?.asked === asked) inFlight.current = null;
        });
      inFlight.current = { urgency, asked };
      return asked;
    },
    [adapter, correspondentId],
  );

  const check = useCallback(async () => {
    setChecking(true);
    try {
      return await ask("interactive");
    } finally {
      setChecking(false);
    }
  }, [ask]);
  const peek = useCallback(() => {
    ask("visible").catch(() => {});
  }, [ask]);

  const inFront = useCallback(
    () =>
      AppState.currentState !== "background" &&
      AppState.currentState !== "inactive" &&
      (navigation.isFocused?.() ?? true),
    [navigation],
  );

  // The timer, counted from the last answer, whoever asked. A quiet miss
  // (budget low, offline) just waits longer.
  useEffect(() => {
    if (!ready) return;
    const every = LIVE_DM_MS[adapter.source === "reddit" ? "reddit" : "lemmy"];
    let misses = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      const slow = readConditions().lowPower ? 2 : 1;
      timer = setTimeout(
        tick,
        Math.min(SLOWEST_MS, every * slow * 2 ** misses),
      );
    };
    const tick = () => {
      if (!inFront()) return schedule();
      ask("background").catch(() => {
        misses++;
        schedule();
      });
    };
    rewind.current = () => {
      misses = 0;
      schedule();
    };
    // The history has only just landed.
    answeredAt.current = Date.now();
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [ready, adapter, ask, inFront]);

  // Back to the app, or to this screen: they may have written meanwhile. Not
  // if it was read moments ago, and a pull on Control Center isn't leaving.
  useEffect(() => {
    if (!ready) return;
    const back = () => {
      if (inFront() && Date.now() - answeredAt.current >= BACK_AFTER_MS) peek();
    };
    const offForeground = onForeground(back);
    const unfocus = navigation.addListener?.("focus", back);
    return () => {
      offForeground();
      unfocus?.();
    };
  }, [ready, peek, inFront, navigation]);

  // The inbox poller saw one from them that isn't here.
  useEffect(() => {
    if (!ready) return;
    return onInboxPoll((r) => {
      if (!inFront()) return;
      const have = new Set<string>(known.current.map((m) => m.id));
      const missing = r.accounts.some((a) =>
        a.items?.some(
          (n) =>
            n.kind === "privateMessage" &&
            sameUser(n.author?.id, correspondentId) &&
            !have.has(n.id),
        ),
      );
      if (missing) peek();
    });
  }, [ready, peek, inFront, correspondentId]);

  return { messages, check, checking, peek };
}

import { useEffect, useMemo, useState } from "react";
import {
  discussableUrl,
  findHnDiscussion,
  knownHnDiscussion,
} from "../app/hnDiscussion";
import type { Post } from "../core/model";
import { useOffline } from "./hooks";
import { useSettings } from "./SettingsContext";
import { useHackerNews } from "./useHackerNews";

/** Long enough for the thread to open, and for a glance to cost nothing. */
const SETTLE_MS = 700;

/**
 * The Hacker News thread about the link `post` is about, once it's found: the
 * HN post, ready to open or to add to the thread's companions. Null while
 * looking, when there's none, and unless the reader asked for it (Settings →
 * Hacker News → Find discussions of links): it tells HN's search which links
 * they open.
 *
 * One found before is there from the first frame. One that turns up later goes
 * through `whenAtTop` (useThreadNavigation): scrolled at all, it waits until
 * you're back, or appearing above what you're reading it would move it.
 */
export function useHnDiscussion(
  post: Post,
  whenAtTop: (fn: () => void) => () => void,
): Post | null {
  const source = useHackerNews();
  const { settings } = useSettings();
  const hn = settings.hackerNewsLookup ? source : null;
  const offline = useOffline();
  // A search result only learns its link once the whole post is in.
  const url = discussableUrl(post);
  const key = `${post.id} ${url ?? ""}`;
  const known = useMemo(() => (hn ? knownHnDiscussion(post) : null), [hn, key]);
  const [found, setFound] = useState<{ of: string; post: Post | null }>();
  useEffect(() => {
    if (!hn || known !== undefined) return;
    let alive = true;
    const timer = setTimeout(() => {
      void findHnDiscussion(hn, post, { offline }).then((hit) => {
        if (alive) setFound({ of: key, post: hit });
      });
    }, SETTLE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [hn, key, known, offline]);
  const hit = !hn ? null : (known ?? (found?.of === key ? found.post : null));
  const [shown, setShown] = useState(hit);
  useEffect(
    () => (hit ? whenAtTop(() => setShown(hit)) : setShown(null)),
    [hit, whenAtTop],
  );
  return shown;
}

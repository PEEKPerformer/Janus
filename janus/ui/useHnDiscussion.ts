import { useEffect, useState } from "react";
import { findHnDiscussion } from "../app/hnDiscussion";
import type { Post } from "../core/model";
import { useOffline } from "./hooks";
import { useHackerNews } from "./useHackerNews";

/** Long enough for the thread to open, and for a glance to cost nothing. */
const SETTLE_MS = 700;

/**
 * The Hacker News thread about the link `post` is about, once it's found: the
 * HN post, ready to open or to add to the thread's companions. Null while
 * looking, when there's none, and when Hacker News is switched off.
 */
export function useHnDiscussion(post: Post): Post | null {
  const hn = useHackerNews();
  const offline = useOffline();
  const [found, setFound] = useState<{ of: string; post: Post | null }>();
  useEffect(() => {
    if (!hn) return;
    let alive = true;
    const timer = setTimeout(() => {
      void findHnDiscussion(hn, post, { offline }).then((hit) => {
        if (alive) setFound({ of: post.id, post: hit });
      });
    }, SETTLE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [hn, post.id, offline]);
  return hn && found?.of === post.id ? found.post : null;
}

import { useEffect, useRef, useState } from "react";
import type { CommunityRef } from "../core/model";
import {
  communityOrigin,
  peekCommunityIcon,
  requestCommunityIcon,
} from "../app/communityIcons";
import { useOptionalAdapters } from "./AdapterContext";
import { isHttpUrl } from "./links";

/**
 * The icon to show for a community ref: its own icon when it carries one,
 * else the shared resolver's cached answer, else (when `resolve`) a batched
 * lookup through the adapter that owns the community — re-rendering when it
 * lands. Returns undefined while unknown or when the community has no icon.
 *
 * `resolve: false` is cache-only (no network): for surfaces whose data is
 * normally complete (feed cards), where a missing icon almost always means
 * the community really has none.
 */
export function useCommunityIcon(
  community: Pick<CommunityRef, "id" | "icon"> | undefined,
  resolve = true,
): string | undefined {
  const own = isHttpUrl(community?.icon) ? community!.icon : undefined;
  const id = own ? undefined : community?.id;
  // Via a ref: the context value is re-memoized on unrelated changes (feed
  // scope…), which must not cancel and re-issue an in-flight lookup.
  const adapters = useOptionalAdapters();
  const adaptersRef = useRef(adapters);
  adaptersRef.current = adapters;
  const hasAdapters = adapters !== null;
  const [resolved, setResolved] = useState<{ id: string; icon?: string }>();

  useEffect(() => {
    const ctx = adaptersRef.current;
    if (!id || !resolve || !ctx) return;
    if (peekCommunityIcon(id)) return; // already known (fresh)
    let adapter;
    try {
      adapter = ctx.adapterForEntity(communityOrigin(id));
    } catch {
      return; // malformed id / no adapter for that origin
    }
    return requestCommunityIcon(adapter, id, (icon) =>
      setResolved({ id, icon }),
    );
  }, [id, resolve, hasAdapters]);

  if (own) return own;
  if (!id) return undefined;
  if (resolved?.id === id && resolved.icon) return resolved.icon;
  return peekCommunityIcon(id)?.icon;
}

import { useCallback, useRef } from "react";
import type { Community, CommunityRef } from "../core/model";
import type { SourceAdapter } from "../core/adapter";
import { buildId, parseId, type JanusId, type SourceKind } from "../core/ids";
import { cachedCommunity } from "../app/communityAbout";

export const REDDIT_INSTANCE = "www.reddit.com";

/** A subreddit by name alone: on Reddit the name is the id. */
export function redditCommunityRef(name: string): CommunityRef {
  return {
    id: buildId({
      source: "reddit",
      instance: REDDIT_INSTANCE,
      kind: "community",
      nativeId: name,
    }),
    name,
    handle: `r/${name}`,
  };
}

/**
 * Resolve the lightweight CommunityRef carried on every post into the full
 * Community the feed pin needs (capabilities, subscription state, sidebar
 * fields). One getCommunity call, routed to whichever adapter owns the id —
 * tapping "r/churning" on a card works the same as tapping a Lemmy handle.
 */
export async function resolveCommunityRef(
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter,
  ref: Pick<CommunityRef, "id">,
): Promise<Community | null> {
  try {
    const parts = parseId(ref.id as JanusId);
    const adapter = adapterForEntity({
      source: parts.source as SourceKind,
      instance: parts.instance,
    });
    return await adapter.getCommunity(ref.id as JanusId);
  } catch {
    return null;
  }
}

/**
 * A Community made from a ref alone: enough to name it and read its posts.
 * Everything a lookup adds (subscription, counts, NSFW when the ref didn't
 * say) stays undefined, so nothing downstream takes "unknown" for "no"; the
 * feed fills it in once it's open ({@link isCommunitySnapshot}).
 */
export function communitySnapshot(ref: CommunityRef): Community {
  const { source, instance } = parseId(ref.id);
  return {
    id: ref.id,
    source,
    instance,
    name: ref.name,
    handle: ref.handle,
    icon: ref.icon,
    isNSFW: ref.nsfw,
  } as unknown as Community;
}

/** True until the full community has been looked up. */
export function isCommunitySnapshot(c: Community): boolean {
  return (c as Partial<Community>).subscription === undefined;
}

/** What to open for a ref right now: the stored full copy, else a snapshot. */
export function openableCommunity(ref: CommunityRef): Community {
  return cachedCommunity(ref.id) ?? communitySnapshot(ref);
}

/** The slice of a stack navigation prop that {@link usePushCommunity} needs. */
export interface CommunityPushNav {
  push(name: "Community", params: { community: Community }): void;
  /** Absent on test doubles — treated as focused. */
  isFocused?: () => boolean;
}

/** A second tap on the same name within this long is the same tap. */
const DOUBLE_TAP_MS = 1000;

/**
 * Tap-a-community handler shared by every screen that pushes the Community
 * route (X2). The screen opens at once, on what the tapped row already knows
 * (offline too, so a packed community is a tap away), and looks up the rest
 * itself. `push` (unlike the old re-scope) is not idempotent, so a double tap
 * and a tap on a screen that's already covered are dropped.
 */
export function usePushCommunity(
  navigation: CommunityPushNav,
): (ref: CommunityRef) => void {
  const latest = useRef(navigation);
  latest.current = navigation;
  const last = useRef<{ id: string; at: number } | null>(null);
  return useCallback((ref: CommunityRef) => {
    const nav = latest.current;
    if (nav.isFocused && !nav.isFocused()) return;
    const at = Date.now();
    if (last.current?.id === ref.id && at - last.current.at < DOUBLE_TAP_MS)
      return;
    last.current = { id: ref.id, at };
    nav.push("Community", { community: openableCommunity(ref) });
  }, []);
}

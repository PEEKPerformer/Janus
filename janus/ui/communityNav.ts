import { useCallback, useRef } from "react";
import type { Community, CommunityRef } from "../core/model";
import type { SourceAdapter } from "../core/adapter";
import { parseId, type JanusId, type SourceKind } from "../core/ids";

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
  ref: CommunityRef,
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

/** The slice of a stack navigation prop that {@link usePushCommunity} needs. */
export interface CommunityPushNav {
  push(name: "Community", params: { community: Community }): void;
  /** Absent on test doubles — treated as focused. */
  isFocused?: () => boolean;
}

/**
 * Tap-a-community handler shared by every screen that pushes the Community
 * route (X2). Resolving the ref is a network round-trip, and `push` (unlike the
 * old re-scope) is not idempotent, so:
 *  - an in-flight guard drops repeat taps until the first resolves, so a
 *    double-tap can't stack two identical Community screens;
 *  - the push is skipped if this screen lost focus meanwhile (the user opened
 *    a post), so the community never lands on top of an unrelated screen.
 */
export function usePushCommunity(
  navigation: CommunityPushNav,
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter,
): (ref: CommunityRef) => void {
  const resolvingRef = useRef(false);
  const latest = useRef({ navigation, adapterForEntity });
  latest.current = { navigation, adapterForEntity };
  return useCallback((ref: CommunityRef) => {
    if (resolvingRef.current) return;
    resolvingRef.current = true;
    void resolveCommunityRef(latest.current.adapterForEntity, ref).then(
      (full) => {
        resolvingRef.current = false;
        const nav = latest.current.navigation;
        if (!full || (nav.isFocused && !nav.isFocused())) return;
        nav.push("Community", { community: full });
      },
    );
  }, []);
}

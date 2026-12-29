import { useCallback, useEffect, useRef, useState } from "react";

import { buildId, type JanusId, type SourceKind } from "../core/ids";
import type { SourceAdapter } from "../core/adapter";
import type { CommunityRef } from "../core/model";
import { jumpName, type JumpTarget } from "../app/jumpTarget";
import { useAdapters } from "./AdapterContext";
import { showToast } from "./components/Toast";
import { redditCommunityRef, REDDIT_INSTANCE } from "./communityNav";
import { openLink } from "./links";

/** Where a {@link JumpTarget} leads, for the caller to open its own way. */
export type JumpPlace =
  | { kind: "community"; ref: CommunityRef }
  | { kind: "user"; userId: JanusId; source: SourceKind; handle: string }
  /** A link: already opened, in Janus when it's ours, else the browser. */
  | { kind: "opened" };

/**
 * Turn a typed address into somewhere to go. On Reddit the name IS the id, so
 * that takes no request; a Lemmy address is resolved by the instance you're
 * browsing, else (it may not know the other server, or not ask it for a
 * guest) by the community's own. Null when nobody could find it.
 */
export async function resolveJump(
  target: JumpTarget,
  ctx: {
    lemmy: SourceAdapter;
    adapterForEntity: (e: {
      source: SourceKind;
      instance: string;
    }) => SourceAdapter;
  },
): Promise<JumpPlace | null> {
  if (target.kind === "link")
    return (await openLink(target.url)) ? { kind: "opened" } : null;
  if (target.source === "reddit")
    return target.kind === "community"
      ? { kind: "community", ref: redditCommunityRef(target.name) }
      : {
          kind: "user",
          userId: buildId({
            source: "reddit",
            instance: REDDIT_INSTANCE,
            kind: "user",
            nativeId: target.name,
          }),
          source: "reddit",
          handle: `u/${target.name}`,
        };

  const { name, host } = target;
  const url = `https://${host}/${target.kind === "user" ? "u" : "c"}/${name}`;
  const home = () => ctx.adapterForEntity({ source: "lemmy", instance: host });
  for (const pick of ctx.lemmy.instance === host
    ? [() => ctx.lemmy]
    : [() => ctx.lemmy, home]) {
    try {
      const adapter = pick();
      const found = await adapter.resolveRemoteUrl(url);
      if (found.kind !== target.kind) continue;
      // Local names are bare; anyone else's carry their server.
      const handle = adapter.instance === host ? name : `${name}@${host}`;
      return target.kind === "community"
        ? { kind: "community", ref: { id: found.id, name, handle } }
        : { kind: "user", userId: found.id, source: "lemmy", handle };
    } catch {
      /* ask the next one */
    }
  }
  return null;
}

/**
 * Go to a typed address: `busy` while it's being found, and a toast when it
 * can't be. A second tap while busy is dropped. `open` gets the place (links
 * have already opened by then) and decides how to show it. `cancel` when the
 * text changes: what was asked for is no longer wanted.
 */
export function useJump(open: (place: JumpPlace) => void): {
  busy: boolean;
  go: (target: JumpTarget) => void;
  /** Stable. */
  cancel: () => void;
} {
  const { adapters, adapterForEntity } = useAdapters();
  const [busy, setBusy] = useState(false);
  /** The search under way; a new object is a new one, null is none. */
  const running = useRef<object | null>(null);
  const cancel = useCallback(() => {
    if (!running.current) return;
    running.current = null;
    setBusy(false);
  }, []);
  useEffect(
    () => () => {
      running.current = null;
    },
    [],
  );
  const go = async (target: JumpTarget) => {
    if (running.current) return;
    const mine = {};
    running.current = mine;
    setBusy(true);
    const place = await resolveJump(target, {
      lemmy: adapters.lemmy,
      adapterForEntity,
    });
    if (running.current !== mine) return;
    running.current = null;
    setBusy(false);
    if (place) open(place);
    else
      showToast({
        message:
          target.kind === "link"
            ? "Couldn't open that link"
            : `Couldn't find ${jumpName(target)}`,
        tone: "danger",
      });
  };
  return { busy, go: (target) => void go(target), cancel };
}

import { useEffect, useRef } from "react";
import * as Linking from "expo-linking";
import {
  StackActions,
  type NavigationContainerRefWithCurrent,
} from "@react-navigation/native";

import type { RootStackParamList } from "./types";
import { useAdapters } from "./AdapterContext";
import { parseShareUrl } from "../app/deepLinks";
import { setInAppUrlRouter } from "./links";
import { showToast } from "./components/Toast";
import { buildId } from "../core/ids";
import type { Community } from "../core/model";

const REDDIT_INSTANCE = "www.reddit.com";

/**
 * A community link opens the Community route on top of the current screen
 * (X2), so back returns to whatever you were reading.
 */
function pushCommunity(
  navRef: NavigationContainerRefWithCurrent<RootStackParamList>,
  community: Community,
): void {
  navRef.dispatch(StackActions.push("Community", { community }));
}

/**
 * The launch URL is handled at most once per process. iOS keeps returning the
 * cold-start URL from getInitialURL() for the whole session, so re-reading it
 * (e.g. on a remount) would push the same Community screen again.
 */
let initialUrlClaimed = false;

/** Test-only: forget that the launch URL was handled. */
export function __resetInitialUrlForTests(): void {
  initialUrlClaimed = false;
}

/**
 * Resolves once the navigation container can take actions. A cold-start link
 * can arrive before the navigator has mounted; instead of dropping it, wait
 * for the container's one-shot "ready" event.
 */
function whenNavReady(
  navRef: NavigationContainerRefWithCurrent<RootStackParamList>,
): Promise<void> {
  if (navRef.isReady()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = navRef.addListener("ready", () => {
      unsubscribe();
      resolve();
    });
  });
}

/**
 * Routes incoming Reddit/Lemmy share URLs (cold-start or while running) to the
 * right screen across both networks. Communities resolve reliably on both
 * sources; Lemmy posts/users use the adapter's federation resolve. A share
 * link we recognise but can't resolve shows a toast (A36) instead of failing
 * silently; the in-app router's callers fall back to the browser themselves.
 */
export function DeepLinkHandler({
  navRef,
}: {
  navRef: NavigationContainerRefWithCurrent<RootStackParamList>;
}) {
  const { manager, adapters } = useAdapters();
  // Read through a ref: the context value (and `adapters` with it) is rebuilt
  // on every scope/login/account change, and re-running the effect below on
  // each of those used to re-read the launch URL and push another screen.
  const adaptersRef = useRef({ manager, adapters });
  adaptersRef.current = { manager, adapters };

  useEffect(() => {
    // Returns true when the URL resolved to an in-app screen — also serves as
    // the tap-a-link-in-a-comment router (registered via setInAppUrlRouter).
    const handle = async (url: string): Promise<boolean> => {
      const target = parseShareUrl(url);
      if (!target) return false;
      await whenNavReady(navRef);
      try {
        if (target.source === "reddit") {
          const reddit = adaptersRef.current.manager.reddit();
          if (target.kind === "community") {
            const id = buildId({
              source: "reddit",
              instance: REDDIT_INSTANCE,
              kind: "community",
              nativeId: target.name,
            });
            pushCommunity(navRef, await reddit.getCommunity(id));
          } else if (target.kind === "post") {
            const id = buildId({
              source: "reddit",
              instance: REDDIT_INSTANCE,
              kind: "post",
              nativeId: target.postId,
            });
            navRef.navigate("Post", { post: await reddit.getPost(id) });
          } else {
            navRef.navigate("Profile", {
              userId: buildId({
                source: "reddit",
                instance: REDDIT_INSTANCE,
                kind: "user",
                nativeId: target.name,
              }),
              source: "reddit",
              handle: `u/${target.name}`,
            });
          }
          return true;
        }

        // Lemmy: resolve the URL on the focused instance (federation-aware).
        const lemmy = adaptersRef.current.adapters.lemmy;
        const resolved = await lemmy.resolveRemoteUrl(url);
        if (resolved.kind === "community") {
          pushCommunity(navRef, await lemmy.getCommunity(resolved.id));
        } else if (resolved.kind === "post") {
          navRef.navigate("Post", { post: await lemmy.getPost(resolved.id) });
        } else if (resolved.kind === "user") {
          navRef.navigate("Profile", {
            userId: resolved.id,
            source: "lemmy",
            handle: target.kind === "user" ? target.name : "",
          });
        } else {
          return false;
        }
        return true;
      } catch {
        /* unresolvable link — ignore */
      }
      return false;
    };

    // Incoming (OS-delivered) links have no fallback, so say when one of
    // ours couldn't be opened. Unrecognised URLs (OAuth callbacks…) stay quiet.
    const handleIncoming = async (url: string) => {
      const ok = await handle(url);
      if (!ok && parseShareUrl(url))
        showToast({
          message: "Couldn't open that link",
          icon: "alert-circle-outline",
          tone: "warning",
        });
    };
    if (!initialUrlClaimed) {
      // Claimed synchronously so a remount racing the promise can't double up.
      initialUrlClaimed = true;
      void Linking.getInitialURL().then((u) => {
        if (u) void handleIncoming(u);
      });
    }
    const sub = Linking.addEventListener(
      "url",
      (e) => void handleIncoming(e.url),
    );
    setInAppUrlRouter(handle);
    return () => {
      sub.remove();
      setInAppUrlRouter(null);
    };
  }, [navRef]);

  return null;
}

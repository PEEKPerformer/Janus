import { useEffect, useRef } from "react";
import * as Linking from "expo-linking";
import {
  StackActions,
  type NavigationContainerRefWithCurrent,
} from "@react-navigation/native";

import type { RootStackParamList } from "./types";
import { useAdapters } from "./AdapterContext";
import {
  parseAppUrl,
  parseShareUrl,
  type AppLinkTarget,
  type DeepLinkTarget,
} from "../app/deepLinks";
import { planShare, takeSharedItems } from "../app/shareInto";
import { patchInboxReadState } from "../app/userCaches";
import { subscribeNotificationTaps } from "../app/notify/present";
import { setInAppUrlRouter } from "./links";
import { openableCommunity, redditCommunityRef } from "./communityNav";
import { showToast } from "./components/Toast";
import { openBackupFile, openRestore } from "./backupFlow";
import { buildId, parseId, type EntityKind, type JanusId } from "../core/ids";
import type { SourceAdapter } from "../core/adapter";
import type { Community } from "../core/model";
import { directoryEntry } from "../sources/lemmy/instanceDirectory";
import { hnId } from "../sources/hn/ids";

const REDDIT_INSTANCE = "www.reddit.com";

const redditId = (kind: EntityKind, nativeId: string): JanusId =>
  buildId({ source: "reddit", instance: REDDIT_INSTANCE, kind, nativeId });

/**
 * A subreddit by name alone, for screens that look up whatever else they
 * show (About, Wiki, in-community search), so they open without waiting.
 */
function subreddit(name: string): Community {
  return {
    id: redditId("community", name),
    source: "reddit",
    instance: REDDIT_INSTANCE,
    name,
    handle: `r/${name}`,
  } as Community;
}

/**
 * Open a route on top of the current screen (X2), so back returns to
 * whatever you were reading. Never `navigate`, which would swap the open
 * post for the linked one in place.
 */
type Push = <K extends keyof RootStackParamList>(
  name: K,
  params: RootStackParamList[K],
) => void;

/**
 * How long a tapped Lemmy link may look for its screen before the browser
 * gets it: in all, per instance asked, and for a site nothing says is Lemmy.
 * Plenty aren't (any blog's `/post/12` looks like one), and a dead site
 * would hold the link for as long as a feed waits on a slow one.
 */
const LEMMY_TAP_MS = 8000;
const LEMMY_TRY_MS = 5000;
const UNKNOWN_SITE_MS = 3000;

/**
 * `open`, given up on after `ms`. That counts as not opened, and what it
 * finds later stays unopened too.
 */
async function openWithin(
  ms: number,
  push: Push,
  open: (push: Push) => Promise<boolean>,
): Promise<boolean> {
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      late = true;
      resolve(false);
    }, ms);
  });
  try {
    return await Promise.race([
      open((name, params) => {
        if (!late) push(name, params);
      }),
      tooLong,
    ]);
  } finally {
    clearTimeout(timer);
  }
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
 * Route a `janus://` URL from code that has no navigation of its own (the
 * inbox poller's toast). False when no handler is mounted or the URL isn't
 * one of ours.
 */
let appUrlRouter: ((url: string) => void) | null = null;
export function routeAppUrl(url: string): boolean {
  if (!appUrlRouter || !parseAppUrl(url)) return false;
  appUrlRouter(url);
  return true;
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
 * Routes incoming Reddit/Lemmy/Hacker News share URLs (cold-start or while
 * running) to the right screen across the networks: posts (at the linked comment),
 * communities, people, Reddit wikis and searches. Lemmy links use the
 * adapter's federation resolve, Reddit's `/s/` share links the adapter's
 * redirect lookup. A share link we recognise but can't resolve shows a toast
 * (A36) instead of failing silently; the in-app router's callers fall back
 * to the browser themselves.
 *
 * Also the one router for Janus's own `janus://` links (deepLinks.ts
 * parseAppUrl): home-screen quick actions (New post, Inbox, Search, Pack for a
 * flight), tapped inbox notifications (open the thread at the comment or the
 * conversation, marking the item read), and the share extension's
 * `janus://expo-sharing` hand-off (shareInto.ts), a backup's file included.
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
    /** Open a parsed Reddit link. False when it leads nowhere we can show. */
    const openReddit = async (
      target: Extract<DeepLinkTarget, { source: "reddit" }>,
      push: Push,
    ): Promise<boolean> => {
      const reddit = adaptersRef.current.manager.reddit();
      switch (target.kind) {
        case "community": {
          if (target.about)
            push("CommunityAbout", { community: subreddit(target.name) });
          else
            // At once, like a name tapped on a card: the feed looks up the
            // rest, and a packed community opens offline.
            push("Community", {
              community: openableCommunity(redditCommunityRef(target.name)),
            });
          return true;
        }
        case "post": {
          const post = await reddit.getPost(redditId("post", target.postId));
          push("Post", {
            post,
            ...(target.commentId
              ? {
                  focusCommentId: redditId("comment", `t1_${target.commentId}`),
                }
              : null),
          });
          return true;
        }
        case "share": {
          const url = await reddit.resolveShareLink?.(target.url);
          const next = url ? parseShareUrl(url) : null;
          if (next?.source !== "reddit" || next.kind === "share") return false;
          return openReddit(next, push);
        }
        case "wiki":
          push("Wiki", {
            community: subreddit(target.community),
            page: target.page,
          });
          return true;
        case "search":
          push("Search", {
            community: subreddit(target.community),
            query: target.query,
          });
          return true;
        case "user":
          push("Profile", {
            userId: redditId("user", target.name),
            source: "reddit",
            handle: `u/${target.name}`,
          });
          return true;
      }
    };

    /** Open a Hacker News link: a thread (at a comment), a person, a section. */
    const openHn = async (
      { link }: Extract<DeepLinkTarget, { source: "hn" }>,
      url: string,
      push: Push,
    ): Promise<boolean> => {
      const hn = adaptersRef.current.manager.hn();
      if (!hn) return false;
      if (link.kind === "user") {
        push("Profile", {
          userId: hnId("user", link.name),
          source: "hn",
          handle: link.name,
        });
        return true;
      }
      if (link.kind === "section") {
        push("Community", {
          community: await hn.getCommunity(hnId("community", link.id)),
        });
        return true;
      }
      // The address doesn't say whether it's a post or a comment.
      const found = await hn.resolveRemoteUrl(url);
      const comment = found.kind === "comment";
      if (comment && !found.postId) return false;
      push("Post", {
        post: await hn.getPost(comment ? found.postId! : found.id),
        ...(comment ? { focusCommentId: found.id } : null),
      });
      return true;
    };

    /** Open a Lemmy link through one adapter; throws when it can't resolve. */
    const openLemmyWith = async (
      lemmy: SourceAdapter,
      target: Extract<DeepLinkTarget, { source: "lemmy" }>,
      url: string,
      push: Push,
    ): Promise<boolean> => {
      // The address on its home instance, which is the one that federates:
      // lemmy.world/c/memes@lemmy.ml is lemmy.ml/c/memes, and a comment is
      // known by its own address, not the one it has under its post.
      const home =
        target.kind === "community" || target.kind === "user"
          ? `https://${target.instance}/${target.kind === "user" ? "u" : "c"}/${target.name}`
          : target.kind === "comment"
            ? `https://${target.instance}/comment/${target.commentId}`
            : url;
      const resolved = await lemmy.resolveRemoteUrl(home);
      switch (resolved.kind) {
        case "community":
          push("Community", {
            community: await lemmy.getCommunity(resolved.id),
          });
          return true;
        case "post":
          push("Post", { post: await lemmy.getPost(resolved.id) });
          return true;
        case "comment":
          if (!resolved.postId) return false;
          push("Post", {
            post: await lemmy.getPost(resolved.postId),
            focusCommentId: resolved.id,
          });
          return true;
        case "user":
          push("Profile", {
            userId: resolved.id,
            source: "lemmy",
            handle:
              target.kind === "user"
                ? target.instance === lemmy.instance
                  ? target.name
                  : `${target.name}@${target.instance}`
                : "",
          });
          return true;
      }
    };

    /**
     * The focused instance opens a Lemmy link, so you can vote and reply
     * there; an account you have where the link points goes first. What
     * neither knows (a guest can only look up what's already federated) is
     * read as a guest on the link's own instance. A tapped link gets only so
     * long, since the browser can still open it; one from outside has no
     * such fallback, so it takes what it needs.
     */
    const openLemmy = async (
      target: Extract<DeepLinkTarget, { source: "lemmy" }>,
      url: string,
      push: Push,
      tapped: boolean,
    ): Promise<boolean> => {
      const { manager, adapters } = adaptersRef.current;
      const known =
        !!directoryEntry(target.instance) ||
        manager.lemmyAdapters().some((a) => a.instance === target.instance);
      const deadline = Date.now() + LEMMY_TAP_MS;
      const account = manager
        .signedInAdapters()
        .find((a) => a.source === "lemmy" && a.instance === target.instance);
      const tried = new Set<SourceAdapter>();
      const attempts = [
        () => account,
        () => adapters.lemmy,
        // Last, since this sets up a guest session for an unknown instance.
        () => manager.adapterForEntity(target),
      ];
      for (const pick of attempts) {
        const lemmy = pick();
        if (!lemmy || tried.has(lemmy)) continue;
        tried.add(lemmy);
        const attempt = (go: Push) => openLemmyWith(lemmy, target, url, go);
        const limit =
          known || lemmy.instance !== target.instance
            ? LEMMY_TRY_MS
            : UNKNOWN_SITE_MS;
        const ms = Math.min(limit, deadline - Date.now());
        if (tapped && ms <= 0) return false;
        try {
          if (await (tapped ? openWithin(ms, push, attempt) : attempt(push)))
            return true;
        } catch {
          /* not known there: ask the next one */
        }
      }
      return false;
    };

    // Returns true when the URL resolved to an in-app screen — also serves as
    // the tap-a-link-in-a-comment router (registered via setInAppUrlRouter).
    const handle = async (url: string, tapped = false): Promise<boolean> => {
      const target = parseShareUrl(url);
      if (!target) return false;
      await whenNavReady(navRef);
      // Links stack on what you were reading, so back returns to it. If you
      // moved on while a tapped one was loading, it stays unopened rather
      // than landing on top of something else.
      const screen = () => navRef.getCurrentRoute?.()?.key;
      const from = tapped ? screen() : undefined;
      const movedOn = () => !!from && screen() !== from;
      const push: Push = (name, params) => {
        if (movedOn()) return;
        navRef.dispatch(StackActions.push(name, params));
      };
      let opened = false;
      try {
        opened =
          target.source === "reddit"
            ? await openReddit(target, push)
            : target.source === "hn"
              ? await openHn(target, url, push)
              : await openLemmy(target, url, push, tapped);
      } catch {
        /* couldn't be loaded */
      }
      // The browser is what a tapped link falls back to, and it shouldn't
      // slide up over another screen either.
      return opened || movedOn();
    };

    // Incoming (OS-delivered) links have no fallback, so say when one of
    // ours couldn't be opened. Unrecognised URLs (OAuth callbacks…) stay quiet.
    const handleWeb = async (url: string) => {
      const ok = await handle(url);
      if (!ok && parseShareUrl(url))
        showToast({
          message: "Couldn't open that link",
          icon: "alert-circle-outline",
          tone: "warning",
        });
    };

    const compose = (shared?: {
      url?: string;
      title?: string;
      text?: string;
    }) => {
      const prefill = {
        ...(shared?.url ? { url: shared.url } : null),
        ...(shared?.title ? { title: shared.title } : null),
        ...(shared?.text ? { text: shared.text } : null),
      };
      const empty = Object.keys(prefill).length === 0;
      // "New post" while you're writing one goes back to it.
      const open = navRef.getCurrentRoute?.();
      if (
        empty &&
        open?.name === "Compose" &&
        !(open.params as RootStackParamList["Compose"])?.editPost
      )
        return;
      navRef.navigate("Compose", empty ? undefined : { shared: prefill });
    };

    // Shared into Janus: a Reddit/Lemmy link opens here (falling back to a
    // Link post if it won't resolve); a backup shows what it holds; anything
    // else prefills Compose.
    const handleShared = async () => {
      const action = planShare(takeSharedItems());
      if (!action) return;
      if (action.kind === "backup") return openRestore(action.text);
      if (action.kind === "file") return openBackupFile(action.uri);
      if (action.kind === "open") {
        if (!(await handle(action.url))) compose({ url: action.url });
        return;
      }
      compose(action);
    };

    // A tapped inbox notification: mark it read (best effort), then open the
    // conversation, or the thread at the comment; the Inbox as a fallback.
    const openNotification = async (
      t: Extract<AppLinkTarget, { kind: "notification" }>,
    ) => {
      const { manager } = adaptersRef.current;
      const account = t.accountId?.toLowerCase();
      const owner = account
        ? manager
            .signedInAdapters()
            .find((a) => a.account.id.toLowerCase() === account)
        : undefined;
      if (owner && t.notificationId) {
        const id = t.notificationId as JanusId;
        void owner
          .markRead(id, true)
          .then(() =>
            patchInboxReadState([id], true, -1, {
              accounts: [owner.account.id],
            }),
          )
          .catch(() => {});
      }
      try {
        if (t.correspondentId && owner) {
          navRef.navigate("MessageThread", {
            correspondentId: t.correspondentId as JanusId,
            source: owner.source,
            instance: owner.instance,
            handle: t.handle ?? "",
          });
          return;
        }
        if (t.postId) {
          const postId = t.postId as JanusId;
          const adapter = owner ?? manager.adapterForEntity(parseId(postId));
          const post = await adapter.getPost(postId);
          navRef.navigate("Post", { post, focusCommentId: t.commentId });
          return;
        }
      } catch {
        showToast({
          message: "Couldn't open — it may have been deleted",
          icon: "alert-circle-outline",
          tone: "warning",
        });
      }
      navRef.navigate("Inbox");
    };

    const handleApp = async (target: AppLinkTarget) => {
      await whenNavReady(navRef);
      switch (target.kind) {
        case "compose":
          compose(target);
          return;
        case "inbox":
          navRef.navigate("Inbox");
          return;
        case "messages":
          navRef.navigate("Messages");
          return;
        case "search":
          navRef.navigate(
            "Search",
            target.query ? { query: target.query } : undefined,
          );
          return;
        case "plane":
          navRef.navigate(
            "PlaneMode",
            target.pack ? { startPack: true } : undefined,
          );
          return;
        case "notificationSettings":
          navRef.dispatch(
            StackActions.push("SettingsPage", { page: "notifications" }),
          );
          return;
        case "shared":
          await handleShared();
          return;
        case "web":
          await handleWeb(target.url);
          return;
        case "notification":
          await openNotification(target);
          return;
      }
    };

    const handleIncoming = async (url: string) => {
      const app = parseAppUrl(url);
      if (app) await handleApp(app);
      else await handleWeb(url);
    };
    appUrlRouter = (url) => void handleIncoming(url);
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
    setInAppUrlRouter((url) => handle(url, true));
    // Notification taps (the one that launched the app, then every later
    // one) carry a janus://inbox/open… URL.
    const unsubscribeTaps = subscribeNotificationTaps(
      (u) => void handleIncoming(u),
    );
    return () => {
      sub.remove();
      unsubscribeTaps();
      setInAppUrlRouter(null);
      appUrlRouter = null;
    };
  }, [navRef]);

  return null;
}

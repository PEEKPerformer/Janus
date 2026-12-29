/**
 * Holds the live AccountManager (the adapter registry) and the UI's view state.
 *
 * Adapters are still INJECTED — the app entry builds a real {@link AccountManager};
 * tests pass a plain {reddit, lemmy} map which we wrap with
 * AccountManager.fromAdapters. This module never imports a concrete client, so
 * the whole UI tree stays unit-testable in node.
 *
 * Back-compat: the single-source surfaces (account button, single-source feed,
 * compose) keep reading `adapter`/`adapters.{reddit,lemmy}`. Multi-account
 * surfaces (the merged feed, scope picker, settings) use the new fields:
 * `accounts`, `lemmyAdapters`, and crucially `adapterForEntity(e)` — which routes
 * any read/write to the adapter that OWNS that entity's origin.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { SourceAdapter } from "../core/adapter";
import {
  parseId,
  sourceName,
  type AccountSource,
  type JanusId,
  type SourceKind,
} from "../core/ids";
import {
  AccountManager,
  adapterKey,
  type RedditAccountEntry,
  type RedditSwitchResult,
} from "../app/AccountManager";
import { setOutboxAccountResolver } from "../app/outbox";
import {
  setViewerAccountResolver,
  viewerAccountsChanged,
} from "../app/viewerPosts";
import { loadGroupsStrict, type FeedGroup } from "../app/feedGroups";
import { getFirstRun, updateFirstRun } from "../app/firstRun";
import { reconcileStarterPicks } from "../app/firstRunFeed";
import { normalizeInstance } from "../sources/lemmy/LemmyInstance";

export interface AdapterMap {
  reddit: SourceAdapter;
  lemmy: SourceAdapter;
  /**
   * Hacker News, for opening what's from there. Whether to SHOW it is the
   * reader's choice: see useHackerNews. Absent only in tests.
   */
  hn?: SourceAdapter;
}

/**
 * Which feed the user is looking at: the merged stream, or one source.
 * Hacker News has no scope of its own; its sections open like communities.
 */
export type FeedScope = "all" | AccountSource;

interface AdapterContextValue {
  /** The adapter registry / account store. */
  manager: AccountManager;
  /** Back-compat single-source view: reddit + the focused Lemmy instance. */
  adapters: AdapterMap;
  activeSource: AccountSource;
  setActiveSource: (s: AccountSource) => void;
  adapter: SourceAdapter;
  /** Route any read/write to the adapter that owns the entity's origin. */
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter;
  /**
   * Every signed-in identity: the ACTIVE Reddit account, one per Lemmy
   * instance, and Hacker News'.
   */
  accounts: ReturnType<AccountManager["accounts"]>;
  /** Every stored Reddit account (one active), in switcher order. */
  redditAccounts: RedditAccountEntry[];
  /**
   * Make another stored Reddit account the active one (a serial cookie-jar
   * swap — AccountManager.switchReddit), then refresh every screen.
   */
  switchReddit: (idOrUsername: string) => Promise<RedditSwitchResult>;
  /** All Lemmy adapters (one per known instance), signed-in or guest. */
  lemmyAdapters: SourceAdapter[];
  /** "all" = unified feed; otherwise scoped to one source. */
  feedScope: FeedScope;
  setFeedScope: (s: FeedScope) => void;
  loginSource: SourceKind | null;
  /** Where a Lemmy sign-in was asked for; undefined is the focused server. */
  loginInstance: string | undefined;
  /**
   * Open the login for a network. For Lemmy, `instance` opens it on that
   * server; nothing else about the app changes unless the login succeeds.
   * Something refused for want of a session passes the server that refused:
   * the password typed next goes to whichever one the login opens on.
   */
  requestLogin: (s: SourceKind, instance?: string) => void;
  /**
   * Open the Lemmy login to add an account: on the focused server, or on a
   * listed one you're still a guest on when you're already signed in there.
   */
  addLemmyAccount: () => void;
  clearLogin: () => void;
  /** Counts changes of who is signed in; what was read as them is reread. */
  accountVersion: number;
  bumpAccountVersion: () => void;
  /**
   * Something about an account is new (its picture, a lock) but not who is
   * signed in: `accounts` and `redditAccounts` are read again, feeds aren't.
   */
  refreshAccounts: () => void;
  /** Current Lemmy home instance (the focused one) + a switcher. */
  lemmyInstance: string;
  changeLemmyInstance: (instance: string) => void;
  /** User-defined cross-source feed groups (shared between feed + settings). */
  groups: FeedGroup[];
  /** False until the stored groups have been read once (starter home seeding). */
  groupsLoaded: boolean;
  reloadGroups: () => Promise<void>;
}

const AdapterContext = createContext<AdapterContextValue | null>(null);

export function AdapterProvider({
  manager: managerProp,
  adapters: adaptersProp,
  initialSource = "lemmy",
  initialScope = "all",
  children,
}: {
  /** Real app path: a fully-built (and init()'d) AccountManager. */
  manager?: AccountManager;
  /** Test path: a plain {reddit, lemmy} map, wrapped synchronously. */
  adapters?: AdapterMap;
  initialSource?: AccountSource;
  initialScope?: FeedScope;
  children: React.ReactNode;
}) {
  const manager = useMemo(() => {
    if (managerProp) return managerProp;
    if (adaptersProp) return AccountManager.fromAdapters(adaptersProp);
    throw new Error("AdapterProvider needs either `manager` or `adapters`");
  }, [managerProp, adaptersProp]);

  const [activeSource, setActiveSource] =
    useState<AccountSource>(initialSource);
  const [feedScope, setFeedScopeState] = useState<FeedScope>(initialScope);
  const [login, setLogin] = useState<{
    source: SourceKind;
    instance?: string;
  } | null>(null);
  const [accountVersion, setAccountVersion] = useState(0);
  const [accountDetails, setAccountDetails] = useState(0);
  const [focusedLemmy, setFocusedLemmy] = useState<string>(
    () => manager.primaryLemmy()?.instance ?? manager.defaultLemmy,
  );
  const [groups, setGroups] = useState<FeedGroup[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);

  const reloadGroups = useCallback(async () => {
    let list: FeedGroup[];
    let readOk = true;
    try {
      list = await loadGroupsStrict();
    } catch {
      list = []; // a Keychain error shows no groups this time
      readOk = false;
    }
    // Keep onboarding's MMKV picks (the starter home's pre-load seed) in step
    // with the stored starter group — edited, emptied or deleted — so the
    // next cold launch's first fetch isn't of stale picks.
    if (readOk) {
      const picks = reconcileStarterPicks({
        picks: getFirstRun().choices.picks,
        groups: list,
      });
      if (picks) updateFirstRun({ choices: { picks } });
    }
    setGroups(list);
    setGroupsLoaded(true);
  }, []);
  useEffect(() => {
    void reloadGroups();
  }, [reloadGroups]);

  // Selecting a single-source scope also makes it the active source, so the
  // account button / login target follow what the user is viewing. "All" keeps
  // whatever single source was last active for those source-specific affordances.
  const setFeedScope = useCallback((s: FeedScope) => {
    setFeedScopeState(s);
    if (s !== "all") setActiveSource(s);
  }, []);

  // Switching instance now just changes which Lemmy adapter is "focused" — every
  // instance keeps its own independent account, so this never logs anyone out.
  const changeLemmyInstance = useCallback(
    (raw: string) => {
      const instance = normalizeInstance(raw);
      if (!instance) return;
      // A CHOSEN adapter (home, browse list, account) is already persisted:
      // just focus it. Anything else (new, or only transient) is added to
      // the browse list. Onboarding relies on this: focusing a just-set home
      // mustn't list it, or the next home change would keep it around.
      const chosen = manager
        .lemmyAdapters()
        .some((a) => a.instance.toLowerCase() === instance);
      // The focused name can outlive its adapter (a home change dropped it):
      // only a no-op when it's still there.
      if (instance === focusedLemmy && chosen) return;
      if (!chosen) manager.ensureLemmyInstance(instance);
      setFocusedLemmy(instance);
      setAccountVersion((v) => v + 1);
    },
    [manager, focusedLemmy],
  );

  // Queued (offline) actions record who queued them, so one queued as
  // u/alice never sends while the app browses as u/bob.
  useEffect(() => {
    setOutboxAccountResolver((routeId) => {
      const p = parseId(routeId as JanusId);
      const a = manager.get(adapterKey(p.source, p.instance));
      if (!a || a.account.isGuest) return null;
      const { source, username, instance } = a.account;
      return {
        id: a.account.id,
        label:
          source === "reddit"
            ? `u/${username}`
            : source === "hn"
              ? `${username} on ${sourceName(source)}`
              : `${username}@${instance}`,
      };
    });
    return () => setOutboxAccountResolver(null);
  }, [manager]);

  // Votes and saves are kept per account, so switching one shows its own.
  useEffect(() => {
    setViewerAccountResolver((postId) => {
      const p = parseId(postId as JanusId);
      return manager.get(adapterKey(p.source, p.instance))?.account.id ?? null;
    });
    return () => setViewerAccountResolver(null);
  }, [manager]);
  useEffect(() => viewerAccountsChanged(), [accountVersion]);

  const switchReddit = useCallback(
    async (idOrUsername: string) => {
      try {
        return await manager.switchReddit(idOrUsername);
      } finally {
        // Success or not, who Reddit browses as may have changed.
        setAccountVersion((v) => v + 1);
      }
    },
    [manager],
  );

  const value = useMemo<AdapterContextValue>(() => {
    const reddit = manager.reddit();
    const lemmy = manager.primaryLemmy(focusedLemmy);
    return {
      manager,
      adapters: { reddit, lemmy, hn: manager.hn() },
      activeSource,
      setActiveSource,
      adapter: activeSource === "reddit" ? reddit : lemmy,
      adapterForEntity: (e) => manager.adapterForEntity(e),
      accounts: manager.accounts(),
      redditAccounts: manager.redditAccounts(),
      switchReddit,
      lemmyAdapters: manager.lemmyAdapters(),
      feedScope,
      setFeedScope,
      loginSource: login?.source ?? null,
      loginInstance: login?.instance,
      requestLogin: (source, instance) => setLogin({ source, instance }),
      addLemmyAccount: () => {
        const guest = [lemmy, ...manager.lemmyAdapters()].find(
          (a) => a?.account.isGuest,
        );
        setLogin({ source: "lemmy", instance: guest?.instance });
      },
      clearLogin: () => setLogin(null),
      accountVersion,
      bumpAccountVersion: () => setAccountVersion((v) => v + 1),
      refreshAccounts: () => setAccountDetails((v) => v + 1),
      lemmyInstance: lemmy?.instance ?? focusedLemmy,
      changeLemmyInstance,
      groups,
      groupsLoaded,
      reloadGroups,
    };
    // accountVersion is included so post-login/instance-switch re-derives the
    // registry-backed views (accounts, lemmyAdapters, focused adapter), and
    // accountDetails for the accounts alone.
  }, [
    manager,
    activeSource,
    feedScope,
    setFeedScope,
    login,
    accountVersion,
    accountDetails,
    focusedLemmy,
    changeLemmyInstance,
    groups,
    groupsLoaded,
    reloadGroups,
    switchReddit,
  ]);

  return (
    <AdapterContext.Provider value={value}>{children}</AdapterContext.Provider>
  );
}

export function useAdapters(): AdapterContextValue {
  const ctx = useContext(AdapterContext);
  if (!ctx)
    throw new Error("useAdapters must be used within an AdapterProvider");
  return ctx;
}

/** Like {@link useAdapters}, but null outside a provider (leaf components). */
export function useOptionalAdapters(): AdapterContextValue | null {
  return useContext(AdapterContext);
}

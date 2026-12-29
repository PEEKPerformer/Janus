import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, useWindowDimensions, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { KeyboardProvider } from "react-native-keyboard-controller";
import {
  NavigationContainer,
  createNavigationContainerRef,
  DarkTheme,
  DefaultTheme,
  type Theme as NavTheme,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";

import { AdapterProvider, useAdapters } from "./AdapterContext";
import { BackgroundPackService } from "./backgroundPack";
import { FeedScreen } from "./screens/FeedScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SettingsPageScreen } from "./screens/settings/SettingsPageScreen";
import { accountHandle } from "./screens/settings/AccountsPage";
import { PostScreen } from "./screens/PostScreen";
import { ProfileScreen } from "./screens/ProfileScreen";
import { ComposeScreen } from "./screens/ComposeScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { InboxScreen } from "./screens/InboxScreen";
import { MessagesScreen } from "./screens/MessagesScreen";
import { MessageThreadScreen } from "./screens/MessageThreadScreen";
import { ImageViewerScreen } from "./screens/ImageViewerScreen";
import { ReelScreen } from "./screens/ReelScreen";
import { CommunityAboutScreen } from "./screens/CommunityAboutScreen";
import { WikiScreen } from "./screens/WikiScreen";
import { StatsScreen } from "./screens/StatsScreen";
import { HistoryScreen } from "./screens/HistoryScreen";
import { ReadLaterScreen } from "./screens/ReadLaterScreen";
import { WatchesScreen } from "./screens/WatchesScreen";
import { PlaneModeScreen } from "./screens/PlaneModeScreen";
import { BriefingScreen } from "./screens/BriefingScreen";
import { AiLensScreen } from "./screens/AiLensScreen";
import { warmAiLens } from "../app/aiLensService";
import { getAiLensPolicy } from "../app/aiLensPolicy";
import { sweepVerdictCache } from "../app/aiLens";
import { getPangramState } from "../app/pangramModel";
import { createPangramFs } from "../app/pangramFs";
import { excludePackImagesFromBackup } from "../app/packImages";
import { WatchResultsScreen } from "./screens/WatchResultsScreen";
import { MergedDiscussionScreen } from "./screens/MergedDiscussionScreen";
import { DeepLinkHandler } from "./DeepLinkHandler";
import { stacksOnItself } from "./stackRouter";
import { InboxPollerService } from "./InboxPollerService";
import { markNotifyReady } from "../app/notify/runtime";
import { AiAutoMuteBridge } from "./AiAutoMuteBridge";
import { HistoryAffinityService } from "./HistoryAffinityService";
import { UsageStatsService } from "./UsageStatsService";
import { RedditBrowserHost } from "./RedditBrowserHost";
import { AccountRestrictionNotice } from "./accountRestriction";
import { RedditLoginModal } from "./components/RedditLoginModal";
import { LemmyLoginModal } from "./components/LemmyLoginModal";
import { HnLoginModal } from "./components/HnLoginModal";
import { adapterKey, type AccountManager } from "../app/AccountManager";
import type { AccountRef } from "../core/adapter";
import type { RootStackParamList } from "./types";
import { applyOverrides, palettes, ThemeProvider, useTheme } from "./theme";
import { ToastProvider, showToast } from "./components/Toast";
import { ReportSheetHost } from "./components/ReportSheet";
import { RestoreBackupHost } from "./components/RestoreBackupSheet";
import { SettingsProvider, useSettings } from "./SettingsContext";
import { useAppliedAppearance, useSystemScheme } from "./systemScheme";
import { releaseSplash } from "./launchSplash";
import { setImageViewerOpener } from "./imageViewer";
import { swipeSides } from "./swipeVote";
import { trackScreen } from "../app/analytics";
import { OnboardingScreen } from "./screens/onboarding/OnboardingScreen";
import {
  gatherFirstRunEvidence,
  initFirstRun,
  needsFirstRunEvidence,
  shouldShowOnboarding,
} from "../app/firstRun";
import {
  hasLegacyKeychainSettings,
  hasPriorSettings,
  readSettingsSync,
} from "../app/settingsStore";
import { loadAccounts } from "../app/accountStore";
import { hasPriorUseTraces } from "../app/priorUse";

/**
 * Launch order matters: first-run evidence (MMKV settings, the legacy
 * Keychain settings key, stored accounts, and an earlier build's usage
 * traces — priorUse.ts) is read BEFORE AccountManager.init() runs
 * migrateLegacyIfNeeded (writes the accounts store), before SettingsProvider
 * runs migrateSettings (writes the MMKV marker), and before any screen or
 * service mounts (they write the caches/history the traces look for) —
 * otherwise a fresh install would look like an existing one, or vice versa.
 * Exported for tests; never throws.
 */
export async function prepareLaunch(
  manager: Pick<AccountManager, "init">,
  opts: { demo?: boolean } = {},
): Promise<void> {
  try {
    const evidence = needsFirstRunEvidence()
      ? await gatherFirstRunEvidence({
          priorSettings: hasPriorSettings,
          legacyKeychainSettings: hasLegacyKeychainSettings,
          storedAccounts: loadAccounts,
          priorUse: hasPriorUseTraces,
        })
      : null;
    initFirstRun(evidence, opts);
  } catch {
    /* first-run bookkeeping must never block launch */
  }
  await manager.init().catch(() => {});
}

/** Screen-view analytics: route names only, never params (params carry ids). */
function reportCurrentScreen() {
  const name = navRef.isReady() ? navRef.getCurrentRoute()?.name : undefined;
  if (name) trackScreen(name);
}

type NavState = NonNullable<
  Parameters<
    NonNullable<
      React.ComponentProps<typeof NavigationContainer>["onStateChange"]
    >
  >[0]
>;

const Stack = createNativeStackNavigator<RootStackParamList>();
const navRef = createNavigationContainerRef<RootStackParamList>();

/**
 * Renders whichever login flow was requested and feeds the result into the
 * AccountManager, which persists it as one of N accounts. Reddit's session
 * cookie is read back out of the jar to form the stored secret. Exported for
 * tests.
 */
export function LoginHost() {
  const { loginSource, manager, clearLogin, bumpAccountVersion } =
    useAdapters();
  /** Who this login signed in, once it has. */
  const added = useRef<string | null>(null);

  if (loginSource === "reddit") {
    const signedIn = (account: AccountRef) => {
      bumpAccountVersion();
      showToast({
        message: `Now browsing as u/${account.username}`,
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
    };
    // Adding a Reddit account (first or another): the manager empties the
    // jar first, stores the new session and makes it the active account; a
    // cancelled login puts the previous account back.
    return (
      <RedditLoginModal
        prepare={() => {
          added.current = null;
          return manager.prepareRedditLogin();
        }}
        complete={async (input) => {
          const account = await manager.completeRedditLogin(input);
          added.current = account.id;
          return account;
        }}
        onClose={async () => {
          clearLogin();
          const now = await manager.cancelRedditLogin().catch(() => null);
          // Closed too late to stop it, and there's no going back to anyone.
          if (now && now.id === added.current) signedIn(now);
          else bumpAccountVersion();
        }}
        onSuccess={(account) => {
          clearLogin();
          signedIn(account);
        }}
      />
    );
  }
  if (loginSource === "lemmy") return <LemmyLoginHost />;
  const hn = loginSource === "hn" ? manager.hn() : undefined;
  if (hn)
    return (
      <HnLoginModal
        complete={async (cookie) => {
          const { account, secret } = await hn.completeLogin({
            mode: "webview",
            capturedCookie: cookie,
          });
          await manager.onLoginSuccess(account, secret);
          return account;
        }}
        onClose={clearLogin}
        onSuccess={(account) => {
          clearLogin();
          bumpAccountVersion();
          showToast({
            message: `Signed in to Hacker News as ${account.username}`,
            icon: "checkmark-circle",
            tone: "success",
            haptic: "success",
          });
        }}
      />
    );
  return null;
}

/**
 * The Lemmy login: on the server it was asked for, else the one you browse
 * from. The server picked in the login stays here until the login succeeds:
 * it goes through an adapter that is in no list (adapterForEntity), so
 * closing the login leaves your feeds and the focused instance as they were.
 */
function LemmyLoginHost() {
  const {
    loginInstance,
    adapters,
    manager,
    clearLogin,
    bumpAccountVersion,
    changeLemmyInstance,
  } = useAdapters();
  const [instance, setInstance] = useState(
    loginInstance ?? adapters.lemmy.instance,
  );
  const adapter = manager.adapterForEntity({ source: "lemmy", instance });
  return (
    <LemmyLoginModal
      adapter={adapter}
      onClose={clearLogin}
      onChangeInstance={setInstance}
      onSuccess={async (account, jwt) => {
        await manager.onLoginSuccess(account, { source: "lemmy", jwt });
        changeLemmyInstance(account.instance); // focus what you logged into
        clearLogin();
        bumpAccountVersion();
        showToast({
          message: `Signed in as ${account.username}@${account.instance}`,
          icon: "checkmark-circle",
          tone: "success",
          haptic: "success",
        });
      }}
    />
  );
}

/**
 * Launch signs in from the stored identities without waiting for any server.
 * Ask them now, once, behind the UI; an account whose session is over goes
 * back to guest, with a word about it and the way back in. Exported for
 * tests.
 */
export function SessionCheck() {
  const { manager, bumpAccountVersion, refreshAccounts, requestLogin } =
    useAdapters();
  useEffect(() => {
    let live = true;
    const ended: AccountRef[] = [];
    void manager.confirmSessions((news, account) => {
      if (!live) return;
      // Someone is reading by now: a new picture mustn't reload the feed.
      if (news === "details") refreshAccounts();
      else bumpAccountVersion();
      if (news !== "ended") return;
      ended.push(account);
      // A toast takes the last one's place, so it speaks for every account
      // that ended and that nobody has signed in for since.
      const gone = ended.filter(
        (a) => manager.get(adapterKey(a.source, a.instance))?.account.isGuest,
      );
      const [first] = gone;
      showToast({
        message:
          gone.length > 2
            ? `${gone.length} accounts were signed out`
            : `${gone.map(accountHandle).join(" and ")} ${
                gone.length > 1 ? "were" : "was"
              } signed out`,
        icon: "log-out-outline",
        action: {
          label: "Sign in",
          onPress: () => {
            if (gone.length === 1) requestLogin(first.source, first.instance);
            else if (navRef.isReady())
              navRef.navigate("SettingsPage", { page: "accounts" });
          },
        },
      });
    });
    return () => {
      live = false;
    };
  }, [manager]);
  return null;
}

/**
 * The navigation tree, themed from the user's appearance preference. Split out
 * so it can read {@link useSettings} (which only exists inside SettingsProvider)
 * to resolve the active colour scheme and font scale.
 */
function ThemedNavigation({ manager }: { manager: AccountManager }) {
  const { settings, ready } = useSettings();

  // Let navigation-free renderers (markdown images) open the image viewer.
  useEffect(() => {
    setImageViewerOpener((images, index, placeholders, labels) => {
      if (navRef.isReady())
        navRef.navigate("ImageViewer", { images, index, placeholders, labels });
    });
    return () => setImageViewerOpener(null);
  }, []);

  // AI Lens warmup: when automatic checks are on, load the model session
  // shortly after launch (off the critical path) so the first verdict —
  // and the feed's "ahead" prefetching — doesn't pay the 1.4GB session
  // load, and Settings knows its backend immediately.
  useEffect(() => {
    if (getAiLensPolicy().auto === "off") return;
    const id = setTimeout(() => void warmAiLens(), 2500);
    return () => clearTimeout(id);
  }, []);
  // The verdict cache is bounded: purge an old model revision's verdicts
  // (unreachable once the model changed) and, daily, expired / over-cap
  // entries. Off the launch path; a no-op when nothing's cached.
  // Also: keep the big re-downloadable folders in Documents (the pack's
  // images, the AI Lens model) out of iCloud backups — folders made by
  // builds before the flag existed get it here.
  useEffect(() => {
    const id = setTimeout(() => {
      sweepVerdictCache(getPangramState().sha);
      excludePackImagesFromBackup();
      try {
        createPangramFs().excludeFromBackup?.();
      } catch {
        /* best-effort */
      }
    }, 6000);
    return () => clearTimeout(id);
  }, []);
  const system = useSystemScheme();
  const scheme =
    settings.appearance === "system" ? system : settings.appearance;
  // The keyboard, alerts and sheets iOS draws follow the setting as well.
  useAppliedAppearance(settings.appearance);

  // Only for the pre-ready splash; everything inside ThemeProvider reads
  // useTheme() so OLED black + a custom accent are respected (X10).
  const colors = applyOverrides(
    scheme === "light" ? palettes.light : palettes.dark,
    scheme,
    settings.themeAccent,
    settings.oledBlack,
  );

  // Hold the tree until persisted settings load, so screens that seed local
  // state from a preference (default feed/sort/layout) mount with the real
  // value rather than transiently with defaults.
  if (!ready) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.bg,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <StatusBar style={scheme === "light" ? "dark" : "light"} />
        <ActivityIndicator
          color={colors.accentText}
          accessibilityLabel="Loading Janus"
        />
      </View>
    );
  }
  return (
    <ThemeProvider
      appearance={settings.appearance}
      fontScale={settings.fontScale}
      accent={settings.themeAccent}
      oledBlack={settings.oledBlack}
    >
      <StatusBar style={scheme === "light" ? "dark" : "light"} />
      <AdapterProvider
        manager={manager}
        initialSource={settings.defaultScope === "reddit" ? "reddit" : "lemmy"}
        initialScope={settings.defaultScope}
      >
        <BackgroundPackService
          onReviewOutbox={() => {
            if (navRef.isReady()) navRef.navigate("PlaneMode");
          }}
        />
        <HistoryAffinityService />
        <UsageStatsService />
        <RedditBrowserHost />
        <ToastProvider>
          {/* Inbox polling while open: toast, digest, badge (notify/). */}
          <InboxPollerService navRef={navRef}>
            <NavShell />
            <LoginHost />
            <SessionCheck />
            <AccountRestrictionNotice />
            <DeepLinkHandler navRef={navRef} />
            <AiAutoMuteBridge
              onReview={() => {
                if (navRef.isReady())
                  navRef.navigate("SettingsPage", { page: "aiAutoMute" });
              }}
            />
            <ReportSheetHost />
            <RestoreBackupHost />
          </InboxPollerService>
        </ToastProvider>
      </AdapterProvider>
    </ThemeProvider>
  );
}

/**
 * The navigator, themed from {@link useTheme} — i.e. AFTER applyOverrides — so
 * native headers (Post/Profile/Compose), the stack's content background (seen
 * during transitions and overscroll) and the nav theme all match OLED black and
 * a custom accent instead of the raw palette (X10).
 */
function NavShell() {
  const t = useTheme();
  const colors = t.colors;
  const navTheme = useMemo<NavTheme>(() => {
    const base = t.scheme === "light" ? DefaultTheme : DarkTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.bg,
        card: colors.bgElevated,
        text: colors.text,
        border: colors.border,
        primary: colors.accentText,
      },
    };
  }, [t.scheme, colors]);
  const screenOptions = useMemo(
    () => ({
      headerStyle: { backgroundColor: colors.bgElevated },
      headerTintColor: colors.text,
      headerShadowVisible: false,
      contentStyle: { backgroundColor: colors.bg },
    }),
    [colors],
  );
  // Since iOS 26 a swipe back starts anywhere on the screen, not just at its
  // edge, and it claims the drag before a row does: react-native-screens only
  // makes it wait for a list that scrolls sideways. Where rows act on a swipe
  // to the right (vote, mark as read), back stays at the edge, which the rows
  // leave free. With those swipes set to nothing, it's from anywhere again
  // (and in a community whose rows don't swipe: feed/useSwipeBack.ts).
  const { settings } = useSettings();
  const rowScreen = (swipesRight: boolean) => ({
    headerShown: false,
    fullScreenGestureEnabled: !swipesRight,
  });
  // Live iOS Dynamic Type changes (Settings → Text Size while Janus is open):
  // Fabric re-measures text natively, but React's next commit clones its own
  // stale, already-measured shadow nodes for every subtree whose props didn't
  // change, so text keeps its old frame at the new font size and clips to
  // fragments until relaunch. Remounting the navigator (keyed by the OS
  // fontScale, which `useWindowDimensions` reports on a size-category change)
  // rebuilds every node at the new scale; the last navigation state is
  // restored so the user stays on the same screen.
  const { fontScale } = useWindowDimensions();
  const navState = useRef<NavState | undefined>(undefined);
  // Fresh installs (and a resumed, half-finished flow) open on Onboarding;
  // frozen for the session so finishing it can't re-route the navigator.
  const [initialRoute] = useState<"Onboarding" | "Feed">(() =>
    shouldShowOnboarding() ? "Onboarding" : "Feed",
  );
  return (
    <NavigationContainer
      key={`font-${fontScale}`}
      ref={navRef}
      theme={navTheme}
      initialState={navState.current}
      onReady={() => {
        requestAnimationFrame(releaseSplash);
        reportCurrentScreen();
      }}
      onStateChange={(state) => {
        navState.current = state;
        reportCurrentScreen();
      }}
    >
      <Stack.Navigator
        screenOptions={screenOptions}
        initialRouteName={initialRoute}
        UNSTABLE_router={stacksOnItself}
      >
        <Stack.Screen
          name="Onboarding"
          component={OnboardingScreen}
          options={{
            headerShown: false,
            gestureEnabled: false,
            animation: "fade",
          }}
        />
        <Stack.Screen
          name="Feed"
          component={FeedScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Community"
          component={FeedScreen}
          options={rowScreen(swipeSides(settings.swipe).right)}
        />
        <Stack.Screen
          name="Post"
          component={PostScreen}
          options={rowScreen(swipeSides(settings.commentSwipe).right)}
        />
        <Stack.Screen
          name="Profile"
          component={ProfileScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Compose"
          component={ComposeScreen}
          options={{ title: "New post", presentation: "modal" }}
        />
        <Stack.Screen
          name="Search"
          component={SearchScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Inbox"
          component={InboxScreen}
          options={rowScreen(true)}
        />
        <Stack.Screen
          name="Messages"
          component={MessagesScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="MessageThread"
          component={MessageThreadScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Settings"
          component={SettingsScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="SettingsPage"
          component={SettingsPageScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Stats"
          component={StatsScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="History"
          component={HistoryScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="ReadLater"
          component={ReadLaterScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Watches"
          component={WatchesScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Briefing"
          component={BriefingScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="AiLens"
          component={AiLensScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="PlaneMode"
          component={PlaneModeScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="WatchResults"
          component={WatchResultsScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="MergedDiscussion"
          component={MergedDiscussionScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="ImageViewer"
          component={ImageViewerScreen}
          options={{
            headerShown: false,
            presentation: "transparentModal",
            animation: "fade",
          }}
        />
        <Stack.Screen
          name="Reel"
          component={ReelScreen}
          options={{
            headerShown: false,
            presentation: "fullScreenModal",
            animation: "slide_from_bottom",
          }}
        />
        <Stack.Screen
          name="CommunityAbout"
          component={CommunityAboutScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Wiki"
          component={WikiScreen}
          options={{ headerShown: false }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

export function JanusRoot({ manager }: { manager: AccountManager }) {
  // What's behind the splash (and shows if launching takes long) is already
  // in the user's theme. Null before the settings were ever migrated.
  const system = useSystemScheme();
  const [stored] = useState(readSettingsSync);
  const scheme =
    !stored || stored.appearance === "system" ? system : stored.appearance;
  const [ready, setReady] = useState(false);

  // Restore every stored account (Reddit + each Lemmy instance) before mounting
  // the tree, so AdapterProvider sees the populated registry.
  useEffect(() => {
    let cancelled = false;
    void prepareLaunch(manager, {
      demo: process.env.EXPO_PUBLIC_DEMO === "1",
    }).finally(() => {
      // Accounts are restored: a waiting background inbox check can run.
      markNotifyReady();
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [manager]);

  if (!ready) {
    const colors = applyOverrides(
      scheme === "light" ? palettes.light : palettes.dark,
      scheme,
      stored?.themeAccent,
      stored?.oledBlack,
    );
    return (
      <SafeAreaProvider>
        <StatusBar style={scheme === "light" ? "dark" : "light"} />
        <View
          testID="janus-loading"
          style={{
            flex: 1,
            backgroundColor: colors.bg,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ActivityIndicator
            color={colors.accentText}
            accessibilityLabel="Loading Janus"
          />
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* Frame-synced keyboard tracking (incl. interactive dismissal) for the
          composers, the DM thread, Compose and keyboard-aware sheets. */}
      <KeyboardProvider>
        <SafeAreaProvider>
          <SettingsProvider>
            <ThemedNavigation manager={manager} />
          </SettingsProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

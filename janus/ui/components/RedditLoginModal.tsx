import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import CookieManager from "@preeternal/react-native-cookie-manager";
import { SafeAreaView } from "react-native-safe-area-context";

import type { AccountRef, LoginInput } from "../../core/adapter";
import { isConnectivityError } from "../../core/errors";
import { track } from "../../app/analytics";
import {
  IDENTITY_SCRIPT,
  LOGIN_URL,
  OPENER_SHIM,
  POPUP_CLOSED,
  POPUP_SHIM,
  parseLoginMessage,
  relayToPage,
} from "../../app/redditLogin";
import {
  SessionUnconfirmedError,
  isRedditSignedOut,
} from "../../sources/reddit/identity";
import RedditCookies from "../../sources/reddit/RedditCookies";
import { REDDIT_USER_AGENT } from "../../sources/reddit/userAgent";
import { useTheme } from "../theme";
import { announce, focusOn, useAnnounce } from "../a11y";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { JText } from "./JText";
import { ScreenHeader } from "./ScreenHeader";

/** How often the jar is checked for a session, and the page asked its name. */
const POLL_MS = 500;
const ASK_EVERY_MS = 800;
/** How long the page gets to say who signed in before Janus asks alone. */
const ASK_FOR_MS = 5000;
const PAGE_GONE_MS = 150;

type PageWho = { username: string; accountId?: string };

/**
 * - preparing: emptying the jar;
 * - web: the user is on Reddit's page;
 * - asking: a session arrived, the page (still up) is asked whose it is;
 * - checking: the page is gone, Janus confirms and stores the account;
 * - failed.
 */
type Phase = "preparing" | "web" | "asking" | "checking" | "failed";

interface Failure {
  title: string;
  message: string;
  /** What each route answered, small print for a bug report. */
  detail?: string;
  /** The session is in the jar: asking again may be all it takes. */
  retry: boolean;
}

function explain(e: unknown): Failure {
  if (e instanceof SessionUnconfirmedError)
    return {
      title: "Reddit wouldn't say who you are",
      message:
        "You're signed in on reddit.com, but it didn't tell Janus which account that is. This often clears up in a minute.",
      detail: e.trace,
      retry: true,
    };
  if (isConnectivityError(e))
    return {
      title: "Couldn't reach Reddit",
      message: "You're signed in. Janus just needs a connection to finish.",
      retry: true,
    };
  if (isRedditSignedOut(e))
    return {
      title: "Sign-in didn't stick",
      message: "Reddit ended the session right away. Sign in once more.",
      retry: false,
    };
  return {
    title: "Couldn't sign in",
    message: e instanceof Error ? e.message : "Something went wrong.",
    retry: true,
  };
}

const outcomeOf = (e: unknown) =>
  e instanceof SessionUnconfirmedError
    ? "unconfirmed"
    : isConnectivityError(e)
      ? "offline"
      : isRedditSignedOut(e)
        ? "signed_out"
        : "error";

const hostOf = (url: string) => /^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? "";

/**
 * Reddit login via WebView. The user signs in on Reddit's own page (we never
 * see the password); on success Reddit sets `reddit_session` in the shared
 * cookie jar, which the adapter's transport then sends automatically. That
 * cookie is the only sign of success: a page that navigates away from /login
 * may just be on its way to Google, a policy page or a human check.
 *
 * Once it's there, the page is asked who signed in (app/redditLogin.ts)
 * while it is still up, then taken down BEFORE Janus asks for itself: the
 * WebView copies its whole cookie store into the shared jar on every change,
 * which would put the signed-out token back while a new one is minted.
 *
 * Adding a SECOND Reddit account: `prepare` runs first and must empty the jar
 * (saving the current account's session) — otherwise Reddit's /login sees
 * the current session and redirects straight back in as that account, and
 * the cookie poll fires at once. The WebView only mounts once it's done.
 */
export function RedditLoginModal({
  prepare,
  complete,
  onSuccess,
  onClose,
}: {
  /** Empty the jar before the WebView opens (see above). */
  prepare?: () => Promise<void>;
  /** Validate + store the session the WebView left in the jar. */
  complete: (input: LoginInput) => Promise<AccountRef>;
  onSuccess: (account: AccountRef) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [phase, setPhase] = useState<Phase>(prepare ? "preparing" : "web");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [popupUrl, setPopupUrl] = useState<string | null>(null);
  const [host, setHost] = useState("www.reddit.com");
  const [progress, setProgress] = useState(0);
  /** The page didn't load at all (offline, a DNS failure). */
  const [pageError, setPageError] = useState(false);
  /** Bumped to load the sign-in page from scratch. */
  const [attempt, setAttempt] = useState(0);
  const page = useRef<WebView>(null);
  const titleRef = useRef<View | Text>(null);
  const live = useRef(true);
  const who = useRef<PageWho | undefined>(undefined);
  /** Settles askPage(): the page answered, with or without a name. */
  const answered = useRef<(() => void) | null>(null);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const fail = useCallback((f: Failure) => {
    setFailure(f);
    setPhase("failed");
  }, []);

  const start = useCallback(async () => {
    setFailure(null);
    setPopupUrl(null);
    setPageError(false);
    who.current = undefined;
    if (prepare) {
      setPhase("preparing");
      try {
        await prepare();
      } catch {
        if (live.current)
          fail({
            title: "Couldn't get ready to sign in",
            message: "Reddit is still answering earlier requests. Try again.",
            retry: false,
          });
        return;
      }
    }
    if (!live.current) return;
    setAttempt((n) => n + 1);
    setPhase("web");
  }, [prepare, fail]);

  useEffect(() => {
    if (prepare) void start();
  }, []); // once per opening

  // VoiceOver: land on the title when the overlay opens (A3) and speak a
  // failure — iOS ignores role="alert" (A2).
  useEffect(() => focusOn(titleRef), []);
  useAnnounce(failure ? `${failure.title}. ${failure.message}` : null);

  /** Confirm the jar's session and store it. */
  const check = async () => {
    // Give the native view time to go too: until it has, it still writes
    // its cookies into the jar.
    await new Promise((r) => setTimeout(r, PAGE_GONE_MS));
    if (!live.current) return;
    try {
      const cookies = await CookieManager.get("https://www.reddit.com");
      const account = await complete({
        mode: "webview",
        capturedCookie: cookies?.reddit_session?.value ?? "",
        page: who.current,
      });
      track("reddit_signin", { outcome: "ok", page: !!who.current });
      if (live.current) onSuccess(account);
    } catch (e) {
      track("reddit_signin", {
        outcome: outcomeOf(e),
        page: !!who.current,
        code:
          e instanceof SessionUnconfirmedError
            ? e.trace.slice(0, 40)
            : undefined,
      });
      if (live.current) fail(explain(e));
    }
  };
  // In an effect, so the page has left the tree by the time it runs.
  useEffect(() => {
    if (phase === "checking") void check();
  }, [phase]); // once each time it's entered

  // The session cookie is what says the user is through.
  useEffect(() => {
    if (phase !== "web") return;
    const id = setInterval(async () => {
      const has = await RedditCookies.hasSessionCookieBeenSet().catch(
        () => false,
      );
      if (has && live.current) {
        clearInterval(id);
        setPopupUrl(null);
        setPhase("asking");
        announce("Finishing sign-in");
      }
    }, POLL_MS);
    return () => clearInterval(id);
  }, [phase, attempt]);

  // Ask the page whose session it is. It may be mid-navigation, where an
  // injected script is lost, so ask until it answers or time is up.
  useEffect(() => {
    if (phase !== "asking") return;
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      clearInterval(ask);
      clearTimeout(limit);
      answered.current = null;
      if (live.current) setPhase("checking");
    };
    answered.current = done;
    const inject = () => page.current?.injectJavaScript(IDENTITY_SCRIPT);
    const ask = setInterval(inject, ASK_EVERY_MS);
    const limit = setTimeout(done, ASK_FOR_MS);
    inject();
    return () => {
      over = true;
      clearInterval(ask);
      clearTimeout(limit);
      answered.current = null;
    };
  }, [phase]);

  const closePopup = () => {
    setPopupUrl(null);
    page.current?.injectJavaScript(POPUP_CLOSED);
  };

  const onMessage = (raw: string, from: string) => {
    const m = parseLoginMessage(raw, from);
    if (!m) return;
    if (m.type === "popupOpen") setPopupUrl(m.url);
    else if (m.type === "popupClose") closePopup();
    else if (m.type === "popupMessage")
      page.current?.injectJavaScript(relayToPage(m.data));
    else {
      if (m.username)
        who.current = { username: m.username, accountId: m.accountId };
      answered.current?.();
    }
  };

  const close = () => {
    if (popupUrl) {
      closePopup();
      return;
    }
    track("reddit_signin", {
      outcome: phase === "failed" ? "gave_up" : "cancelled",
      page: !!who.current,
    });
    onClose();
  };

  const showPage = phase === "web" || phase === "asking";
  const busy = phase === "asking" || phase === "checking";
  const provider = popupUrl?.includes("apple") ? "Apple" : "Google";

  return (
    // A full-screen overlay (not an RN Modal): trap VoiceOver inside it and
    // let the escape gesture (two-finger Z) cancel.
    <View
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: t.colors.bg, zIndex: 100 },
      ]}
      accessibilityViewIsModal
      onAccessibilityEscape={close}
      testID="reddit-login"
    >
      <ScreenHeader
        title={popupUrl ? `Sign in with ${provider}` : "Log in to Reddit"}
        subtitle={
          showPage ? `${popupUrl ? hostOf(popupUrl) : host}` : undefined
        }
        titleRef={titleRef}
        back={false}
        actions={[
          {
            icon: "close",
            label: popupUrl ? `Close ${provider} sign-in` : "Cancel login",
            onPress: close,
          },
        ]}
      />
      <SafeAreaView style={styles.fill} edges={["bottom", "left", "right"]}>
        {/* I10: a readable column on iPad, full width on a phone. */}
        <View style={[styles.fill, styles.column]}>
          {phase === "failed" && failure ? (
            <View
              style={[styles.center, { padding: t.spacing.xl }]}
              testID="reddit-login-failed"
            >
              <Icon
                name="alert-circle-outline"
                size={36}
                color={t.colors.danger}
              />
              <JText
                variant="headline"
                accessibilityRole="header"
                style={[styles.centered, { marginTop: t.spacing.md }]}
              >
                {failure.title}
              </JText>
              <JText
                tone="secondary"
                style={[styles.centered, { marginTop: t.spacing.sm }]}
              >
                {failure.message}
              </JText>
              <View style={[styles.actions, { marginTop: t.spacing.xl }]}>
                {failure.retry ? (
                  <Button
                    title="Try again"
                    icon="refresh"
                    fullWidth
                    onPress={() => {
                      setFailure(null);
                      setPhase("checking");
                    }}
                    testID="reddit-login-retry"
                  />
                ) : null}
                <Button
                  title="Sign in again"
                  variant={failure.retry ? "secondary" : "primary"}
                  fullWidth
                  onPress={() => void start()}
                  style={
                    failure.retry ? { marginTop: t.spacing.md } : undefined
                  }
                  testID="reddit-login-restart"
                />
              </View>
              {failure.detail ? (
                <JText
                  variant="caption"
                  tone="tertiary"
                  selectable
                  style={[styles.centered, { marginTop: t.spacing.xl }]}
                >
                  {failure.detail}
                </JText>
              ) : null}
            </View>
          ) : null}
          {phase === "preparing" ? (
            <View style={styles.center}>
              <ActivityIndicator color={t.colors.accentText} />
            </View>
          ) : null}
          {showPage ? (
            <View style={styles.fill}>
              <WebView
                key={attempt}
                ref={page}
                source={{ uri: LOGIN_URL }}
                sharedCookiesEnabled
                thirdPartyCookiesEnabled
                // The same Safari UA the app's Reddit requests send, so the
                // session is issued to the "browser" that will use it.
                userAgent={REDDIT_USER_AGENT}
                injectedJavaScriptBeforeContentLoaded={POPUP_SHIM}
                onMessage={(e) =>
                  onMessage(e.nativeEvent.data, e.nativeEvent.url)
                }
                onNavigationStateChange={(s) => {
                  if (hostOf(s.url)) setHost(hostOf(s.url));
                }}
                onLoadStart={() => setPageError(false)}
                onLoadProgress={(e) => setProgress(e.nativeEvent.progress)}
                onError={() => setPageError(true)}
                onContentProcessDidTerminate={() => page.current?.reload()}
                allowsBackForwardNavigationGestures
                style={styles.fill}
                testID="reddit-login-page"
              />
              {progress < 1 && !pageError ? (
                <View
                  pointerEvents="none"
                  style={[
                    styles.progress,
                    {
                      backgroundColor: t.colors.accent,
                      width: `${Math.max(5, progress * 100)}%`,
                    },
                  ]}
                />
              ) : null}
              {pageError ? (
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    styles.center,
                    { backgroundColor: t.colors.bg, padding: t.spacing.xl },
                  ]}
                >
                  <Icon
                    name="cloud-offline-outline"
                    size={36}
                    color={t.colors.textSecondary}
                  />
                  <JText
                    variant="headline"
                    style={[styles.centered, { marginTop: t.spacing.md }]}
                  >
                    Reddit didn't load
                  </JText>
                  <Button
                    title="Try again"
                    icon="refresh"
                    onPress={() => {
                      setPageError(false);
                      setAttempt((n) => n + 1);
                    }}
                    style={{ marginTop: t.spacing.lg }}
                    testID="reddit-login-reload"
                  />
                </View>
              ) : null}
              {popupUrl ? (
                <WebView
                  source={{ uri: popupUrl }}
                  // `style` only reaches the inner native view.
                  containerStyle={StyleSheet.absoluteFill}
                  sharedCookiesEnabled
                  thirdPartyCookiesEnabled
                  userAgent={REDDIT_USER_AGENT}
                  injectedJavaScriptBeforeContentLoaded={OPENER_SHIM}
                  onMessage={(e) =>
                    onMessage(e.nativeEvent.data, e.nativeEvent.url)
                  }
                  testID="reddit-login-popup"
                />
              ) : null}
            </View>
          ) : null}
          {phase === "web" && !popupUrl ? (
            <JText
              variant="caption"
              tone="secondary"
              style={[
                styles.centered,
                {
                  paddingHorizontal: t.spacing.lg,
                  paddingVertical: t.spacing.sm,
                },
              ]}
            >
              You're on Reddit's own page: Janus never sees your password. If
              the Google or Apple button won't work, use your username and
              password.
            </JText>
          ) : null}
        </View>
        {busy ? (
          <View
            style={[styles.overlay, { backgroundColor: t.colors.scrim }]}
            accessibilityRole="progressbar"
            accessibilityLabel="Finishing sign-in"
          >
            <ActivityIndicator color={t.colors.onMedia} />
            <JText
              variant="meta"
              tone="onMedia"
              style={{ marginTop: t.spacing.md }}
            >
              Finishing sign-in…
            </JText>
          </View>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 560, alignSelf: "center" },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  centered: { textAlign: "center" },
  actions: { alignSelf: "stretch", maxWidth: 340, width: "100%" },
  progress: { position: "absolute", top: 0, left: 0, height: 2 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});

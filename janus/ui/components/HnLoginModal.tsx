import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { SafeAreaView } from "react-native-safe-area-context";

import type { AccountRef } from "../../core/adapter";
import { isConnectivityError, NotAuthenticatedError } from "../../core/errors";
import { track } from "../../app/analytics";
import { HN_INSTANCE, HN_LOGIN_URL } from "../../sources/hn/ids";
import HnCookies from "../../sources/hn/HnCookies";
import { useTheme } from "../theme";
import { announce, focusOn, useAnnounce } from "../a11y";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { JText } from "./JText";
import { ScreenHeader } from "./ScreenHeader";

/** How often the jar is looked at for a session. */
const POLL_MS = 400;
/** Until the native view has gone, it still writes its cookies to the jar. */
const PAGE_GONE_MS = 150;

/**
 * The site's page is bare HTML: text at a size where iOS zooms in on a tapped
 * field and cuts off the rest, and white whatever the theme. Only its looks
 * are touched.
 */
const pageStyle = (dark: boolean) => `
(() => {
  const s = document.createElement("style");
  s.textContent = ${JSON.stringify(
    `:root{color-scheme:${dark ? "dark" : "light"}}` +
      "body{font:16px -apple-system,sans-serif;margin:20px}" +
      "input{font:inherit;padding:8px 10px;margin:4px 0;box-sizing:border-box}" +
      "input:not([type=submit]){width:100%;max-width:220px}",
  )};
  document.head.appendChild(s);
})();
true;`;

type Phase = "preparing" | "web" | "checking" | "failed";

interface Failure {
  title: string;
  message: string;
  /** The session is good for another try; no need to type a password. */
  retry: boolean;
}

function explain(e: unknown): Failure {
  if (e instanceof NotAuthenticatedError)
    return {
      title: "Sign-in didn't stick",
      message: "Hacker News ended the session right away. Sign in once more.",
      retry: false,
    };
  if (isConnectivityError(e))
    return {
      title: "Couldn't reach Hacker News",
      message: "You're signed in. Janus just needs a connection to finish.",
      retry: true,
    };
  return {
    title: "Couldn't finish signing in",
    message: e instanceof Error ? e.message : "Something went wrong.",
    retry: true,
  };
}

/**
 * Hacker News sign-in, on the site's own page: Janus never sees the password.
 * Success is its `user` cookie turning up. The web view keeps nothing of its
 * own (`incognito`), so it always starts signed out and leaves no session
 * behind.
 */
export function HnLoginModal({
  complete,
  onSuccess,
  onClose,
}: {
  /** Confirm the session `cookie` stands for, and store the account. */
  complete: (cookie: string) => Promise<AccountRef>;
  onSuccess: (account: AccountRef) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [phase, setPhase] = useState<Phase>("preparing");
  const [failure, setFailure] = useState<Failure | null>(null);
  /** The page didn't load at all (offline, say). */
  const [pageError, setPageError] = useState(false);
  /** Bumped to load the page from scratch. */
  const [attempt, setAttempt] = useState(0);
  const titleRef = useRef<View | Text>(null);
  const live = useRef(true);
  const session = useRef<string | null>(null);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const start = useCallback(async () => {
    setFailure(null);
    setPageError(false);
    setPhase("preparing");
    session.current = null;
    // One left by a sign-in that was cut short would be taken for this one's.
    await HnCookies.clear().catch(() => {});
    if (!live.current) return;
    setAttempt((n) => n + 1);
    setPhase("web");
  }, []);
  useEffect(() => void start(), [start]);

  useEffect(() => focusOn(titleRef), []);
  useAnnounce(failure ? `${failure.title}. ${failure.message}` : null);

  useEffect(() => {
    if (phase !== "web") return;
    const id = setInterval(async () => {
      const found = await HnCookies.session().catch(() => null);
      if (!found || !live.current || session.current) return;
      clearInterval(id);
      session.current = found;
      setPhase("checking");
      announce("Finishing sign-in");
    }, POLL_MS);
    return () => clearInterval(id);
  }, [phase, attempt]);

  const check = async () => {
    await new Promise((r) => setTimeout(r, PAGE_GONE_MS));
    await HnCookies.clear().catch(() => {});
    if (!live.current || !session.current) return;
    try {
      const account = await complete(session.current);
      track("hn_account", { op: "sign_in", outcome: "ok" });
      // Also when it was closed on this last step: they are signed in.
      onSuccess(account);
    } catch (e) {
      track("hn_account", {
        op: "sign_in",
        outcome: "failed",
        code: e instanceof Error ? e.name : "",
      });
      if (!live.current) return;
      setFailure(explain(e));
      setPhase("failed");
    }
  };
  // In an effect, so the page has left the tree by the time it runs.
  useEffect(() => {
    if (phase === "checking") void check();
  }, [phase]); // once each time it's entered

  return (
    // A full-screen overlay (not an RN Modal): trap VoiceOver inside it and
    // let the escape gesture (two-finger Z) cancel.
    <View
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: t.colors.bg, zIndex: 100 },
      ]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      testID="hn-login"
    >
      <ScreenHeader
        title="Log in to Hacker News"
        subtitle={phase === "web" ? HN_INSTANCE : undefined}
        titleRef={titleRef}
        back={false}
        actions={[{ icon: "close", label: "Cancel login", onPress: onClose }]}
      />
      <SafeAreaView style={styles.fill} edges={["bottom", "left", "right"]}>
        <View style={[styles.fill, styles.column]}>
          {phase === "web" && !pageError ? (
            <>
              <WebView
                key={attempt}
                source={{ uri: HN_LOGIN_URL }}
                incognito
                // How the cookie gets out: the native side copies the page's
                // into the shared jar.
                sharedCookiesEnabled
                injectedJavaScript={pageStyle(t.scheme === "dark")}
                // Without a listener iOS doesn't run the line above.
                onMessage={() => {}}
                startInLoadingState
                renderLoading={() => (
                  <View
                    style={[
                      StyleSheet.absoluteFill,
                      styles.center,
                      { backgroundColor: t.colors.bg },
                    ]}
                  >
                    <ActivityIndicator color={t.colors.accentText} />
                  </View>
                )}
                onError={() => setPageError(true)}
                allowsBackForwardNavigationGestures
                style={styles.fill}
                testID="hn-login-page"
              />
              <JText
                variant="small"
                tone="secondary"
                style={[
                  styles.centered,
                  {
                    paddingHorizontal: t.spacing.lg,
                    paddingVertical: t.spacing.sm,
                  },
                ]}
              >
                You&apos;re on Hacker News&apos; own page: Janus never sees your
                password. Signing in lets you upvote and reply.
              </JText>
            </>
          ) : phase === "failed" || pageError ? (
            <View
              style={[styles.center, { padding: t.spacing.xl }]}
              testID="hn-login-failed"
            >
              <Icon
                name={
                  pageError ? "cloud-offline-outline" : "alert-circle-outline"
                }
                size={36}
                color={pageError ? t.colors.textSecondary : t.colors.danger}
              />
              <JText
                variant="headline"
                accessibilityRole="header"
                style={[styles.centered, { marginTop: t.spacing.md }]}
              >
                {pageError ? "Hacker News didn't load" : failure?.title}
              </JText>
              {failure ? (
                <JText
                  tone="secondary"
                  style={[styles.centered, { marginTop: t.spacing.sm }]}
                >
                  {failure.message}
                </JText>
              ) : null}
              <Button
                title={
                  pageError || failure?.retry ? "Try again" : "Sign in again"
                }
                icon="refresh"
                onPress={() => {
                  if (!pageError && failure?.retry) {
                    setFailure(null);
                    setPhase("checking");
                  } else void start();
                }}
                style={{ marginTop: t.spacing.xl }}
                testID="hn-login-retry"
              />
            </View>
          ) : (
            <View
              style={styles.center}
              accessibilityRole="progressbar"
              accessibilityLabel={
                phase === "checking" ? "Finishing sign-in" : "Loading"
              }
            >
              <ActivityIndicator color={t.colors.accentText} />
              {phase === "checking" ? (
                <JText
                  variant="meta"
                  tone="secondary"
                  style={{ marginTop: t.spacing.md }}
                >
                  Finishing sign-in…
                </JText>
              ) : null}
            </View>
          )}
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 560, alignSelf: "center" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  centered: { textAlign: "center" },
});

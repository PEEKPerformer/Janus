import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import CookieManager from "@preeternal/react-native-cookie-manager";
import { SafeAreaView } from "react-native-safe-area-context";

import type { AccountRef, LoginInput } from "../../core/adapter";
import { REDDIT_USER_AGENT } from "../../sources/reddit/userAgent";
import { useTheme } from "../theme";
import { announce, focusOn, useAnnounce } from "../a11y";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { JText } from "./JText";
import { ScreenHeader } from "./ScreenHeader";
import RedditCookies from "../../sources/reddit/RedditCookies";

// While the WebView is on one of these, the user hasn't logged in yet. Once it
// navigates anywhere else (the post-login redirect), login has completed.
const ALLOWED_URLS = [
  "reddit.com/login",
  "redditinc.com/policies",
  "reddit.com/policies",
];

/**
 * Reddit login via WebView. The user signs in on Reddit's own page (we never
 * see the password); on success Reddit sets `reddit_session` in the shared
 * cookie jar, which the adapter's transport then sends automatically. We detect
 * completion two ways (per Hydra): a navigation away from the login/policy
 * pages, and a 500ms poll for the session cookie.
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState(!prepare);
  const finished = useRef(false);
  const titleRef = useRef<View | Text>(null);

  useEffect(() => {
    if (!prepare) return;
    let live = true;
    prepare().then(
      () => live && setReady(true),
      () =>
        live &&
        setError("Janus couldn't get Reddit ready to sign in. Try again."),
    );
    return () => {
      live = false;
    };
  }, []); // once per opening

  // VoiceOver: land on the title when the overlay opens (A3) and speak a
  // failure — iOS ignores role="alert" (A2).
  useEffect(() => focusOn(titleRef), []);
  useAnnounce(error ? `Couldn't log in. ${error}` : null);

  const finish = async () => {
    if (finished.current) return;
    finished.current = true;
    setBusy(true);
    announce("Finishing sign-in");
    try {
      const cookies = await CookieManager.get("https://www.reddit.com");
      const sessionCookie = cookies?.reddit_session?.value ?? "";
      const account = await complete({
        mode: "webview",
        capturedCookie: sessionCookie,
      });
      onSuccess(account);
    } catch (e) {
      finished.current = false;
      setBusy(false);
      setError(
        e instanceof Error ? e.message : "Login failed. Please try again.",
      );
    }
  };

  useEffect(() => {
    if (!ready) return;
    const id = setInterval(async () => {
      if (await RedditCookies.hasSessionCookieBeenSet()) finish();
    }, 500);
    return () => clearInterval(id);
  }, [ready]);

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
      testID="reddit-login"
    >
      <ScreenHeader
        title="Log in to Reddit"
        titleRef={titleRef}
        back={false}
        actions={[{ icon: "close", label: "Cancel login", onPress: onClose }]}
      />
      <SafeAreaView style={styles.fill} edges={["bottom", "left", "right"]}>
        {/* I10: a readable column on iPad, full width on a phone. */}
        <View style={[styles.fill, styles.column]}>
          {error ? (
            <View style={[styles.center, { padding: t.spacing.xl }]}>
              <Icon
                name="alert-circle-outline"
                size={36}
                color={t.colors.danger}
              />
              <JText
                accessibilityRole="alert"
                style={[styles.errorText, { marginTop: t.spacing.md }]}
              >
                {error}
              </JText>
              <Button
                title="Close"
                onPress={onClose}
                style={{ marginTop: t.spacing.xl }}
              />
            </View>
          ) : !ready ? (
            <View style={styles.center}>
              <ActivityIndicator color={t.colors.accentText} />
            </View>
          ) : (
            <WebView
              source={{
                uri: "https://www.reddit.com/login?dest=https://www.reddit.com/",
              }}
              sharedCookiesEnabled
              thirdPartyCookiesEnabled
              // The same Safari UA the app's Reddit requests send, so the
              // session is issued to the "browser" that will use it.
              userAgent={REDDIT_USER_AGENT}
              onLoadStart={(e) => {
                const url = e.nativeEvent.url;
                if (!ALLOWED_URLS.some((u) => url.includes(u))) finish();
              }}
              onMessage={() => {}}
              style={styles.fill}
            />
          )}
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
  errorText: { textAlign: "center", maxWidth: 300 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});

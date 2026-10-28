import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { WebView as WebViewClass } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";

import {
  BRIDGE_SCRIPT,
  isRedditUrl,
  notifyBrowserEvent,
  receiveBrowserMessage,
  registerBrowserHost,
} from "../app/redditBrowser";
import { REDDIT_USER_AGENT } from "../sources/reddit/userAgent";

/**
 * Hosts the browser engine's page (app/redditBrowser.ts): a WKWebView on
 * www.reddit.com that requests run inside.
 *
 * The view must stay ATTACHED and count as visible. A detached or hidden
 * WKWebView reports `document.visibilityState === "hidden"`, and Reddit
 * answers a hidden page with reCAPTCHA (Apollo-Reborn PR #926). So it sits
 * in the window like any view, but:
 *  - 2×2 pt in the bottom-left corner, under the app (the navigator and every
 *    overlay mount after it, so they draw on top),
 *  - at alpha 0.011: just above UIKit's 0.01 cut-off below which a view
 *    counts as hidden, and invisible to the eye,
 *  - `pointerEvents="none"`, scrolling and link previews off, so it can never
 *    take a touch,
 *  - hidden from VoiceOver.
 *
 * Lazy: nothing is mounted until the engine asks for a page, and the engine
 * unloads it again after a few idle minutes. Each load remounts the WebView
 * (a fresh key), which also recovers from a crashed web process.
 *
 * Navigation policy: the top frame may only be on Reddit's own hosts;
 * subframes may load any https page. This is done in
 * `onShouldStartLoadWithRequest` with `originWhitelist={["*"]}` on purpose:
 * react-native-webview hands any URL that fails `originWhitelist` to
 * `Linking.openURL`, so a Reddit-only whitelist would pop Safari (or the
 * Reddit app, for a `reddit://` link) out of a hidden page the moment it
 * loaded a reCAPTCHA iframe.
 *
 * Mount once, beside the other background services.
 */

let WebViewImpl: typeof WebViewClass | undefined;

/**
 * react-native-webview, loaded on the first page load rather than at app
 * start: most sessions never need the engine, and the module looks up its
 * native TurboModule the moment it's imported.
 */
function webView(): typeof WebViewClass {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  WebViewImpl ??= require("react-native-webview")
    .WebView as typeof WebViewClass;
  return WebViewImpl;
}

export function RedditBrowserHost(): React.JSX.Element | null {
  const [page, setPage] = useState<{ url: string; n: number } | null>(null);
  const ref = useRef<WebViewClass>(null);

  useEffect(
    () =>
      registerBrowserHost({
        load: (url) => setPage((p) => ({ url, n: (p?.n ?? 0) + 1 })),
        unload: () => setPage(null),
        inject: (js) => {
          if (!ref.current) throw new Error("The page isn't loaded.");
          ref.current.injectJavaScript(js);
        },
      }),
    [],
  );

  if (!page) return null;
  const WebView = webView();
  return (
    <View
      style={styles.frame}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID="reddit-browser-host"
    >
      <WebView
        key={page.n}
        ref={ref}
        source={{ uri: page.url }}
        style={styles.web}
        // The app's cookie jar (the signed-in session) and a persistent,
        // non-incognito website data store, like Safari.
        sharedCookiesEnabled
        userAgent={REDDIT_USER_AGENT}
        javaScriptEnabled
        originWhitelist={ALL_ORIGINS}
        onShouldStartLoadWithRequest={allowNavigation}
        // The bridge goes in before the page's own scripts and again at
        // document end (it installs once per document), and once more on
        // load end through evaluateJavaScript, which reaches documents user
        // scripts may skip (robots.txt is text/plain).
        injectedJavaScriptBeforeContentLoaded={BRIDGE_SCRIPT}
        injectedJavaScript={BRIDGE_SCRIPT}
        onLoadEnd={() => ref.current?.injectJavaScript(BRIDGE_SCRIPT)}
        onMessage={(e) =>
          receiveBrowserMessage(e.nativeEvent.data, e.nativeEvent.url)
        }
        onLoadStart={(e) =>
          notifyBrowserEvent({ kind: "loadStart", url: e.nativeEvent.url })
        }
        onError={(e) =>
          notifyBrowserEvent({
            kind: "loadError",
            code: e.nativeEvent.code,
            description: e.nativeEvent.description,
            url: e.nativeEvent.url,
          })
        }
        onHttpError={(e) =>
          notifyBrowserEvent({
            kind: "httpError",
            status: e.nativeEvent.statusCode,
            url: e.nativeEvent.url,
          })
        }
        onContentProcessDidTerminate={() =>
          notifyBrowserEvent({ kind: "terminated" })
        }
        // Popups go nowhere (instead of replacing the page).
        onOpenWindow={() => {}}
        javaScriptCanOpenWindowsAutomatically={false}
        // A page focusing an input must never raise the keyboard.
        keyboardDisplayRequiresUserAction
        mediaPlaybackRequiresUserAction
        allowsInlineMediaPlayback={false}
        allowsAirPlayForMediaPlayback={false}
        allowsLinkPreview={false}
        allowsBackForwardNavigationGestures={false}
        scrollEnabled={false}
        bounces={false}
        dataDetectorTypes="none"
        textInteractionEnabled={false}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        setSupportMultipleWindows={false}
        webviewDebuggingEnabled={__DEV__}
      />
    </View>
  );
}

const ALL_ORIGINS = ["*"];

/** Top frame: Reddit only. Subframes: any https page (and about:blank). */
function allowNavigation(req: ShouldStartLoadRequest): boolean {
  if (req.isTopFrame === false) {
    return /^(https:|about:)/i.test(req.url);
  }
  return isRedditUrl(req.url);
}

const styles = StyleSheet.create({
  frame: {
    position: "absolute",
    left: 0,
    bottom: 0,
    width: 2,
    height: 2,
    opacity: 0.011,
    overflow: "hidden",
  },
  web: { width: 2, height: 2, backgroundColor: "transparent" },
});

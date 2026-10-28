import React from "react";
import { act, render } from "@testing-library/react-native";

import { RedditBrowserHost } from "../RedditBrowserHost";
import {
  BRIDGE_PREFIX,
  BROWSER_HOME,
  __resetRedditBrowser,
  browserDiagnostics,
  browserFetch,
} from "../../app/redditBrowser";

// The native WebView, as a recording stub: the last props it rendered with,
// and the JS injected through its ref.
const webview: { props?: any; injected: string[] } = { injected: [] };
jest.mock("react-native-webview", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  const WebView = React.forwardRef((props: any, ref: any) => {
    React.useImperativeHandle(ref, () => ({
      injectJavaScript: (js: string) => webview.injected.push(js),
    }));
    webview.props = props;
    return React.createElement(View, { testID: "webview" });
  });
  return { WebView };
});

beforeEach(() => {
  __resetRedditBrowser();
  webview.props = undefined;
  webview.injected = [];
});

const home = BROWSER_HOME["https://www.reddit.com"];
// The host is hidden from VoiceOver, so RNTL's default queries can't see it.
const hidden = { includeHiddenElements: true };
const message = (data: unknown, url = home) => ({
  nativeEvent: { data: BRIDGE_PREFIX + JSON.stringify(data), url },
});

it("mounts nothing until a request, then an attached, hidden, inert page", async () => {
  const ui = render(<RedditBrowserHost />);
  expect(ui.queryByTestId("webview", hidden)).toBeNull();

  let p!: Promise<unknown>;
  await act(async () => {
    p = browserFetch("/svc/shreddit/x");
  });
  expect(ui.getByTestId("webview", hidden)).toBeTruthy();
  // Not reachable by assistive tech at all.
  expect(ui.queryByTestId("reddit-browser-host")).toBeNull();
  const frame = ui.getByTestId("reddit-browser-host", hidden);
  expect(frame.props.pointerEvents).toBe("none");
  expect(frame.props.accessibilityElementsHidden).toBe(true);
  expect(frame.props.importantForAccessibility).toBe("no-hide-descendants");
  expect(frame.props.style).toMatchObject({ opacity: 0.011 });
  expect(webview.props).toMatchObject({
    source: { uri: home },
    sharedCookiesEnabled: true,
    javaScriptEnabled: true,
    keyboardDisplayRequiresUserAction: true,
  });
  expect(webview.props.userAgent).toMatch(/Safari/);

  // Navigation policy: top frame Reddit only; never handed to Linking.
  const allow = webview.props.onShouldStartLoadWithRequest;
  expect(allow({ url: home, isTopFrame: true })).toBe(true);
  expect(allow({ url: "https://evil.com/", isTopFrame: true })).toBe(false);
  expect(allow({ url: "reddit://x", isTopFrame: true })).toBe(false);
  expect(
    allow({ url: "https://www.google.com/recaptcha/x", isTopFrame: false }),
  ).toBe(true);
  expect(webview.props.originWhitelist).toEqual(["*"]);

  // The page reports in, the request runs through the ref, the reply resolves.
  act(() => webview.props.onMessage(message({ t: "page", href: home })));
  const cmd = webview.injected.find((js) => js.includes('"kind":"fetch"'));
  expect(cmd).toBeDefined();
  const id = /"id":"(\d+)"/.exec(cmd!)![1];
  act(() =>
    webview.props.onMessage(
      message({ t: "res", id, i: 0, n: 1, status: 200, url: home, d: "ok" }),
    ),
  );
  await expect(p).resolves.toMatchObject({ status: 200, text: "ok" });
  expect(browserDiagnostics()).toMatchObject({ state: "ready", served: 1 });

  // Load events reach the engine: a crash with nothing pending unloads.
  act(() => webview.props.onContentProcessDidTerminate({ nativeEvent: {} }));
  expect(ui.queryByTestId("webview", hidden)).toBeNull();
  expect(browserDiagnostics().state).toBe("idle");

  ui.unmount();
  await expect(browserFetch("/x")).rejects.toMatchObject({
    reason: "unavailable",
  });
});

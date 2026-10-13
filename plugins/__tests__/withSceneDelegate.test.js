/* eslint-disable @typescript-eslint/no-require-imports */
/* global describe, it, expect, __dirname */
const fs = require("fs");
const path = require("path");
const { patchAppDelegate } = require("../withSceneDelegate");

// The parts of Expo SDK 55's AppDelegate.swift template the patch anchors on.
const TEMPLATE = `internal import Expo
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Linking API
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    return super.application(app, open: url, options: options) || RCTLinkingManager.application(app, open: url, options: options)
  }
}
`;

describe("patchAppDelegate", () => {
  it("moves React Native startup to the scene and adds a headless fetch start", () => {
    const out = patchAppDelegate(TEMPLATE);
    expect(out).not.toContain("factory.startReactNative(");
    expect(out).toContain("appLaunchOptions = launchOptions");
    expect(out).toContain("var reactRootViewController: UIViewController?");
    // Background fetch: start RN headless (scene-less launch), not when locked.
    const fetch = out.indexOf(
      "performFetchWithCompletionHandler completionHandler",
    );
    expect(fetch).toBeGreaterThan(-1);
    expect(out.indexOf("isProtectedDataAvailable", fetch)).toBeGreaterThan(
      fetch,
    );
    expect(out).toContain("startReactNativeHeadlessIfNeeded()");
    expect(out).toContain("factory.rootViewFactory.view(");
    // Inserted before the Linking override, indentation preserved.
    expect(
      out.indexOf(
        "  public override func application(\n    _ application: UIApplication,\n    performFetch",
      ),
    ).toBeGreaterThan(-1);
    expect(fetch).toBeLessThan(out.indexOf("// Linking API"));
  });

  it("is idempotent and fails loudly on an unknown template", () => {
    const once = patchAppDelegate(TEMPLATE);
    expect(patchAppDelegate(once)).toBe(once);
    expect(() =>
      patchAppDelegate(TEMPLATE.replace("// Linking API", "")),
    ).toThrow(/does not match the Expo SDK 55 template/);
  });

  it("the SceneDelegate template routes quick actions as deep links", () => {
    const swift = fs.readFileSync(
      path.join(__dirname, "..", "SceneDelegate.swift"),
      "utf8",
    );
    expect(swift).toContain("connectionOptions.shortcutItem");
    expect(swift).toContain('shortcutItem.userInfo?["url"]');
    expect(swift).toMatch(
      /performActionFor shortcutItem[\s\S]*SceneDelegate\.url\(for: shortcutItem\)/,
    );
  });
});

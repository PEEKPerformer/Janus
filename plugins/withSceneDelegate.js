// Adopts the UIScene lifecycle on iOS.
//
// Apps linked against the iOS 27 SDK that still use the app-delegate-only
// lifecycle crash at launch on iOS 27 with EXC_BREAKPOINT in
// _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption. Through
// Xcode 26 this was only a console warning. Expo SDK 55's ExpoAppDelegate has
// no scene support yet, so this plugin:
//   1. adds UIApplicationSceneManifest to Info.plist, pointing at SceneDelegate
//   2. copies plugins/SceneDelegate.swift into the app target
//   3. patches AppDelegate.swift so didFinishLaunching no longer creates the
//      window or starts React Native. SceneDelegate does both once UIKit
//      connects the window scene, and it reads the factory, launch options and
//      root view controller it needs from the AppDelegate.
//
// Every step is idempotent, and the plugin throws if the AppDelegate template
// changes shape, so a future SDK bump fails loudly instead of shipping an app
// that launches to a black window.

// Config plugins are loaded by Node as CommonJS.
/* eslint-disable @typescript-eslint/no-require-imports */
/* global __dirname */
const fs = require("fs");
const path = require("path");
const {
  IOSConfig,
  withAppDelegate,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

const SCENE_DELEGATE_FILE = "SceneDelegate.swift";
const TEMPLATE_PATH = path.join(__dirname, SCENE_DELEGATE_FILE);
const MARKER = "plugins/withSceneDelegate.js";

const SCENE_MANIFEST = {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      {
        UISceneConfigurationName: "Default Configuration",
        UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
      },
    ],
  },
};

function withSceneManifest(config) {
  return withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = SCENE_MANIFEST;
    return cfg;
  });
}

function withSceneDelegateSource(config) {
  return withXcodeProject(config, (cfg) => {
    const { projectName, platformProjectRoot } = cfg.modRequest;
    const project = cfg.modResults;

    fs.copyFileSync(
      TEMPLATE_PATH,
      path.join(platformProjectRoot, projectName, SCENE_DELEGATE_FILE),
    );

    const filepath = `${projectName}/${SCENE_DELEGATE_FILE}`;
    if (!project.hasFile(filepath)) {
      const target = IOSConfig.XcodeUtils.getApplicationNativeTarget({
        project,
        projectName,
      });
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: projectName,
        project,
        targetUuid: target.uuid,
      });
    }
    return cfg;
  });
}

// The window + startReactNative block Expo's SDK 55 template puts in
// didFinishLaunchingWithOptions.
const START_BLOCK =
  /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\(\s*withModuleName: "main",\s*in: window,\s*launchOptions: launchOptions\)\n#endif\n/;
const FACTORY_PROPERTY =
  /(\n(\s*)var reactNativeFactory: RCTReactNativeFactory\?\n)/;

function patchAppDelegate(contents) {
  if (contents.includes(MARKER)) return contents;

  if (!START_BLOCK.test(contents) || !FACTORY_PROPERTY.test(contents)) {
    throw new Error(
      "[withSceneDelegate] AppDelegate.swift does not match the Expo SDK 55 template " +
        "(window creation + factory.startReactNative in didFinishLaunching). " +
        "Update plugins/withSceneDelegate.js for the new template. Without it, " +
        "iOS 27 builds crash at launch or show a black window.",
    );
  }

  return contents
    .replace(
      FACTORY_PROPERTY,
      `$1
$2// UIScene lifecycle (${MARKER}): SceneDelegate creates the window and
$2// starts React Native when UIKit connects the scene. These hold what it needs.
$2var appLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?
$2var reactRootViewController: UIViewController?
`,
    )
    .replace(
      START_BLOCK,
      `
    // React Native is started by SceneDelegate (${MARKER}).
    appLaunchOptions = launchOptions
`,
    );
}

function withSceneDelegateAppDelegate(config) {
  return withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language !== "swift") {
      throw new Error(
        `[withSceneDelegate] Expected a Swift AppDelegate, got ${cfg.modResults.language}.`,
      );
    }
    cfg.modResults.contents = patchAppDelegate(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = function withSceneDelegate(config) {
  config = withSceneManifest(config);
  config = withSceneDelegateSource(config);
  config = withSceneDelegateAppDelegate(config);
  return config;
};

module.exports.patchAppDelegate = patchAppDelegate;

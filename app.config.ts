import packageJson from './package.json';

const IS_DEV = process.env.APP_VARIANT === 'development';

/** One static UIApplicationShortcutItem (see `ios.infoPlist` below). */
function quickAction(type: string, title: string, symbol: string, url: string) {
  return {
    UIApplicationShortcutItemType: `com.janus.client.${type}`,
    UIApplicationShortcutItemTitle: title,
    UIApplicationShortcutItemIconSymbolName: symbol,
    UIApplicationShortcutItemUserInfo: { url },
  };
}

module.exports = {
  expo: {
    name: "Janus",
    slug: "janus",
    version: packageJson.version,
    runtimeVersion: {
      policy: 'appVersion',
    },
    icon: "./assets/images/icon.png",
    scheme: "janus",
    userInterfaceStyle: "automatic",
    splash: {
      image: "./assets/images/splash.png",
      resizeMode: "contain",
      backgroundColor: "#140f2b"
    },
    assetBundlePatterns: [
      "**/*"
    ],
    ios: {
      // "Threshold" (docs/icon-options/v2): light / dark / tinted variants for
      // iOS 18+ appearance-aware icons.
      icon: {
        light: "./assets/images/icon.png",
        dark: "./assets/images/icon-dark.png",
        tinted: "./assets/images/icon-tinted.png",
      },
      supportsTablet: true,
      bundleIdentifier: "com.janus.client",
      infoPlist: {
        ITSAppUsesNonExemptEncryption: false,
        // Settings → Media & Links → Browser: lets Linking.canOpenURL see
        // whether Chrome/Firefox are installed (iOS answers false for any
        // scheme not declared here). Needs a native rebuild.
        LSApplicationQueriesSchemes: ["googlechrome", "googlechromes", "firefox"],
        // Home-screen quick actions (long-press the icon). Static, so they
        // exist before the first launch. Each carries a janus:// deep link:
        // plugins/SceneDelegate.swift turns the tap into that URL (cold start
        // and while running) and DeepLinkHandler routes it, so
        // `xcrun simctl openurl <udid> janus://inbox` exercises the same path.
        UIApplicationShortcutItems: [
          quickAction("compose", "New post", "square.and.pencil", "janus://compose"),
          quickAction("inbox", "Inbox", "bell", "janus://inbox"),
          quickAction("search", "Search", "magnifyingglass", "janus://search"),
          quickAction("plane", "Pack for a flight", "airplane", "janus://plane?pack=1"),
        ],
      },
      // Required-reason API declarations for the app's own code. CocoaPods'
      // privacy-manifest aggregation (pod install) merges every pod's
      // manifest into this file on top of these.
      privacyManifests: {
        NSPrivacyTracking: false,
        NSPrivacyCollectedDataTypes: [],
        NSPrivacyAccessedAPITypes: [
          {
            NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
            NSPrivacyAccessedAPITypeReasons: ["C617.1", "0A2A.1", "3B52.1"],
          },
          {
            NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
            NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
          },
          {
            NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategorySystemBootTime",
            NSPrivacyAccessedAPITypeReasons: ["35F9.1"],
          },
          {
            NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace",
            NSPrivacyAccessedAPITypeReasons: ["E174.1", "85F4.1"],
          },
        ],
      },
    },
    android: {
      package: "com.janus.client",
      adaptiveIcon: {
        foregroundImage: "./assets/images/adaptive-icon.png",
        backgroundColor: "#140f2b"
      }
    },
    web: {
      bundler: "metro",
      favicon: "./assets/images/favicon.png"
    },
    plugins: [
      // iOS 17.0 for the app, the share extension and every pod: Xcode 27
      // rejects older pod targets, and this replaces the old xcodebuild
      // IPHONEOS_DEPLOYMENT_TARGET=17.0 override. Must stay FIRST: mods run in
      // reverse plugin order, so this runs after expo-sharing has added its
      // extension target (hardcoded to 15.1).
      ["./plugins/withIosDeploymentTarget", { deploymentTarget: "17.0" }],
      // Local notifications only: strip the aps-environment entitlement the
      // expo-notifications plugin adds (no remote push; free-team signing
      // and LiveContainer can't use it). Listed before expo-notifications so
      // it runs after it.
      "./plugins/withoutPushEntitlement",
      [
        'expo-media-library', {
          savePhotosPermission: 'Allow $(PRODUCT_NAME) to save photos and videos to your library.',
        }
      ],
      [
        'expo-image-picker', {
          "photosPermission": "$(PRODUCT_NAME) accesses your photos to upload images.",
        }
      ],
      "expo-notifications",
      // Inbox checks in the background (janus/app/notify/background.ts).
      // The legacy fetch API on purpose: it's app-refresh semantics and only
      // needs UIBackgroundModes "fetch", which LiveContainer's host declares;
      // expo-background-task schedules BGProcessingTasks (idle/charging).
      "expo-background-fetch",
      "expo-task-manager",
      [
        "expo-sharing",
        {
          "ios": {
            "enabled": true,
            // A link (Reddit/Lemmy → opened in Janus, else a Link post) or
            // plain text (a text post). See janus/app/shareInto.ts.
            "activationRule": {
              "supportsWebUrlWithMaxCount": 1,
              "supportsText": true,
            }
          },
        }
      ],
      [
        "expo-screen-orientation",
        {
          "initialOrientation": "DEFAULT"
        }
      ],
      "expo-font",
      "expo-image",
      "onnxruntime-react-native",
      "expo-secure-store",
      "expo-sqlite",
      "expo-video",
      "expo-web-browser",
      // UIScene lifecycle: required by the iOS 27 SDK (apps without it crash at launch).
      "./plugins/withSceneDelegate",
      // Reproducible `npx expo prebuild` (see docs/RELEASE.md): these encode
      // what used to be hand edits in ios/.
      // MARKETING_VERSION on every target = package.json version.
      "./plugins/withAppVersion",
      // ios/.xcode.env.local that survives Homebrew node upgrades.
      "./plugins/withXcodeEnvLocal",
    ],
  }
}

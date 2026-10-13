import packageJson from './package.json';

const IS_DEV = process.env.APP_VARIANT === 'development';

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
      [
        "expo-sharing",
        {
          "ios": {
            "enabled": true,
            "activationRule": {
              "supportsWebUrlWithMaxCount": 1,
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

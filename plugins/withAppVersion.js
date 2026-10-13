// Stamps the app version (app.config.ts `version`, which comes from
// package.json) into MARKETING_VERSION on every target in the Xcode project.
//
// Expo writes the version straight into Info.plist, but the app target's
// MARKETING_VERSION stays at the template's 1.0 while the expo-sharing
// extension gets the real version. Keeping the build setting in sync means
// `xcodebuild -showBuildSettings`, Xcode's UI and every target agree, and the
// release script never has to hand-edit project.pbxproj.

// Config plugins are loaded by Node as CommonJS.
/* eslint-disable @typescript-eslint/no-require-imports */
const { withXcodeProject } = require("expo/config-plugins");

module.exports = function withAppVersion(config) {
  return withXcodeProject(config, (cfg) => {
    const version = cfg.version;
    if (!version) {
      throw new Error("[withAppVersion] app config has no `version`.");
    }
    const buildNumber = cfg.ios?.buildNumber ?? "1";
    const configurations = cfg.modResults.pbxXCBuildConfigurationSection();
    for (const [key, entry] of Object.entries(configurations)) {
      if (key.endsWith("_comment") || !entry.buildSettings) continue;
      // Target-level configurations carry a bundle identifier; the
      // project-level ones do not and should not get a version.
      if (entry.buildSettings.PRODUCT_BUNDLE_IDENTIFIER === undefined) continue;
      entry.buildSettings.MARKETING_VERSION = version;
      entry.buildSettings.CURRENT_PROJECT_VERSION = buildNumber;
    }
    return cfg;
  });
};

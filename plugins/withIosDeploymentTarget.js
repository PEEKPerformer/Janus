// Raises the iOS deployment target for the app, its extensions and every pod.
//
// Xcode 27 refuses to build pod targets whose podspecs still declare iOS
// 9/11/12, and the Expo default of 15.1 breaks expo-router (iOS 16 APIs).
// Before this plugin every build had to pass IPHONEOS_DEPLOYMENT_TARGET=17.0
// on the xcodebuild command line. This plugin bakes the same value into the
// generated project so a plain `npx expo prebuild` + `pod install` builds:
//   1. Podfile.properties.json `ios.deploymentTarget` (the Podfile `platform`)
//   2. IPHONEOS_DEPLOYMENT_TARGET on every build configuration in the app
//      project (app target, expo-sharing extension, project level)
//   3. a Podfile post_install block that lifts any pod target below the
//      target up to it (pods that already require more are left alone)

// Config plugins are loaded by Node as CommonJS.
/* eslint-disable @typescript-eslint/no-require-imports */
const {
  withPodfile,
  withPodfileProperties,
  withXcodeProject,
} = require("expo/config-plugins");

const DEFAULT_TARGET = "17.0";

function withPodfileDeploymentTarget(config, target) {
  return withPodfileProperties(config, (cfg) => {
    cfg.modResults["ios.deploymentTarget"] = target;
    return cfg;
  });
}

function withProjectDeploymentTarget(config, target) {
  return withXcodeProject(config, (cfg) => {
    const configurations = cfg.modResults.pbxXCBuildConfigurationSection();
    for (const [key, entry] of Object.entries(configurations)) {
      if (key.endsWith("_comment") || !entry.buildSettings) continue;
      if (entry.buildSettings.IPHONEOS_DEPLOYMENT_TARGET !== undefined) {
        entry.buildSettings.IPHONEOS_DEPLOYMENT_TARGET = target;
      }
    }
    return cfg;
  });
}

const BEGIN =
  "    # @generated begin janus-ios-deployment-target (plugins/withIosDeploymentTarget.js)";
const END = "    # @generated end janus-ios-deployment-target";

function postInstallSnippet(target) {
  return [
    BEGIN,
    `    # Xcode 27 rejects pod targets that still declare iOS 9-12.`,
    `    installer.pods_project.targets.each do |pod_target|`,
    `      pod_target.build_configurations.each do |build_config|`,
    `        current = build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']`,
    `        if current.nil? || Gem::Version.new(current) < Gem::Version.new('${target}')`,
    `          build_config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${target}'`,
    `        end`,
    `      end`,
    `    end`,
    END,
  ].join("\n");
}

// The whole multi-line `react_native_post_install(...)` call. The snippet goes
// after it so nothing React Native's post-install does can undo the bump.
const RN_POST_INSTALL =
  /^[ \t]*react_native_post_install\([\s\S]*?^[ \t]*\)[ \t]*$/m;

function addPodsDeploymentTarget(contents, target) {
  const existing = contents.indexOf(BEGIN);
  if (existing !== -1) {
    const endIndex = contents.indexOf(END, existing);
    if (endIndex === -1) {
      throw new Error(
        "[withIosDeploymentTarget] Unterminated generated block in Podfile.",
      );
    }
    return (
      contents.slice(0, existing) +
      postInstallSnippet(target) +
      contents.slice(endIndex + END.length)
    );
  }
  const match = contents.match(RN_POST_INSTALL);
  if (!match) {
    throw new Error(
      "[withIosDeploymentTarget] Could not find react_native_post_install(...) in the Podfile. " +
        "Update plugins/withIosDeploymentTarget.js for the new Podfile template.",
    );
  }
  const at = match.index + match[0].length;
  return (
    contents.slice(0, at) +
    "\n" +
    postInstallSnippet(target) +
    contents.slice(at)
  );
}

function withPodsDeploymentTarget(config, target) {
  return withPodfile(config, (cfg) => {
    cfg.modResults.contents = addPodsDeploymentTarget(
      cfg.modResults.contents,
      target,
    );
    return cfg;
  });
}

module.exports = function withIosDeploymentTarget(config, props = {}) {
  const target = props.deploymentTarget ?? DEFAULT_TARGET;
  config = withPodfileDeploymentTarget(config, target);
  config = withProjectDeploymentTarget(config, target);
  config = withPodsDeploymentTarget(config, target);
  return config;
};

module.exports.addPodsDeploymentTarget = addPodsDeploymentTarget;

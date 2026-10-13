// Drops the aps-environment entitlement that the expo-notifications plugin
// always adds.
//
// Janus posts LOCAL notifications only (the inbox poller, see
// janus/app/notify). Remote push needs a paid developer account and a
// profile with the Push capability; a free personal team can't sign an app
// that asks for it, and LiveContainer never applies a guest's entitlements
// anyway. Set JANUS_PUSH=1 at prebuild time to keep it (a future paid,
// standalone build with APNs).
//
// Mods run in reverse plugin order, so this must be listed BEFORE
// "expo-notifications" in app.config.ts to run after it.

/* eslint-disable @typescript-eslint/no-require-imports */
const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = function withoutPushEntitlement(config) {
  return withEntitlementsPlist(config, (cfg) => {
    if (process.env.JANUS_PUSH !== "1") {
      delete cfg.modResults["aps-environment"];
    }
    return cfg;
  });
};

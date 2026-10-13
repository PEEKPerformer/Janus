// Metro config is loaded by Node as CommonJS.
/* eslint-disable @typescript-eslint/no-require-imports */
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

config.resolver.sourceExts.push("sql");

// AI Lens bundles a weight-free ONNX graph as an asset (see
// scripts/export_pangram_graph.py + janus/app/pangramGraphAsset.ts).
config.resolver.assetExts.push("onnx", "mlmodel");

// Janus keeps read-only reference clones (Hydra/Voyager), the dependency spike,
// and design docs inside the repo. Those dirs contain their own RN/web projects
// and node_modules, which would otherwise collide with Metro's Haste map
// (duplicate package names, duplicate react-native, etc.). Exclude them.
// Modern Metro accepts a RegExp[] for blockList directly.
config.resolver.blockList = [
  /.*\/\.reference\/.*/,
  /.*\/\.spike\/.*/,
  /.*\/\.design\/.*/,
];

module.exports = config;

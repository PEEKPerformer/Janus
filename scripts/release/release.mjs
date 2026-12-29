#!/usr/bin/env node
// Janus release builder: version bump -> isolated snapshot -> clean prebuild
// -> unsigned Release device build -> bundle verification -> IPA on ~/Desktop.
//
// Usage (see docs/RELEASE.md):
//   npm run release -- patch|minor|major|X.Y.Z [options]
//   npm run release -- --no-bump [options]
//
// It never pushes, tags or creates GitHub releases. It prints a hint instead.

import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const DEVELOPER_DIR =
  process.env.DEVELOPER_DIR ?? "/Applications/Xcode.app/Contents/Developer";
const SMOKE_UDID = "A30589BB-E1DB-4EA0-A77D-4237559D9349"; // iPhone 17 Pro (iOS 27)
const SMOKE_FLOWS = "onboarding,launch-feed,drawer-jump,post-community";
const BUNDLE_ID = "com.janus.client";
// Plain strings from the JS source that must survive into the Hermes bundle.
const BUNDLE_STRINGS = [
  "github.com/PEEKPerformer/Janus",
  "AI Lens",
  "lemmy.ml",
];
const HERMES_MAGIC = Buffer.from([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);

const HELP = `Usage: npm run release -- <patch|minor|major|X.Y.Z> [options]
       npm run release -- --no-bump [options]

Options:
  --no-bump          build the current package.json version (no commit)
  --dry-run          run the preflight checks and print the plan; change nothing
  --smoke            also build for the iOS 27 simulator and run the smoke flows
                     (${SMOKE_FLOWS}) before the device build
  --udid <udid>      simulator for --smoke (default ${SMOKE_UDID})
  --suffix <text>    appended to the IPA name, e.g. --suffix releasetest
  --allow-dirty      snapshot a dirty working tree (testing only; the IPA then
                     contains uncommitted changes)
  --no-prebuild      reuse the snapshot's existing ios/ instead of a clean
                     \`expo prebuild\` + \`pod install\`
  --keep-snapshot    leave /private/tmp/janus-release-<version> in place
  -h, --help         show this help`;

// ----------------------------------------------------------------------------- args

function parseArgs(argv) {
  const opts = {
    bump: null,
    noBump: false,
    dryRun: false,
    smoke: false,
    udid: SMOKE_UDID,
    suffix: "",
    allowDirty: false,
    prebuild: true,
    keepSnapshot: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (a === "--no-bump") opts.noBump = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--smoke") opts.smoke = true;
    else if (a === "--allow-dirty") opts.allowDirty = true;
    else if (a === "--no-prebuild") opts.prebuild = false;
    else if (a === "--keep-snapshot") opts.keepSnapshot = true;
    else if (a === "--udid") opts.udid = need(argv, ++i, a);
    else if (a === "--suffix")
      opts.suffix = need(argv, ++i, a).replace(/^-+/, "");
    else if (a.startsWith("-")) die(`Unknown option ${a}\n\n${HELP}`);
    else if (opts.bump) die(`Unexpected argument ${a}`);
    else opts.bump = a;
  }
  if (opts.noBump && opts.bump)
    die("Pass either a version/bump type or --no-bump, not both.");
  if (!opts.noBump && !opts.bump) die(`Missing version.\n\n${HELP}`);
  if (opts.suffix && !/^[A-Za-z0-9._-]+$/.test(opts.suffix))
    die(`Bad --suffix ${opts.suffix}`);
  return opts;
}

function need(argv, i, flag) {
  if (argv[i] === undefined) die(`${flag} needs a value`);
  return argv[i];
}

// ----------------------------------------------------------------------------- helpers

function die(msg) {
  console.error(`\nrelease: ${msg}`);
  process.exit(1);
}

function step(msg) {
  console.log(`\n==> ${msg}`);
}

function sh(
  cmd,
  args,
  { cwd = REPO, env, capture = false, allowFail = false } = {},
) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (res.error) die(`${cmd} failed to start: ${res.error.message}`);
  if (res.status !== 0 && !allowFail) {
    const detail = capture
      ? `\n${(res.stderr || res.stdout || "").trim().slice(-2000)}`
      : "";
    die(`${cmd} ${args.join(" ")} exited ${res.status}${detail}`);
  }
  return res;
}

function out(cmd, args, opts = {}) {
  return sh(cmd, args, { ...opts, capture: true }).stdout.trim();
}

// Long xcodebuild runs: full log to a file, only the outcome on the console.
function xcodebuild(args, { cwd, logFile, env }) {
  console.log(`    xcodebuild ${args.join(" ")}`);
  console.log(`    log: ${logFile}`);
  const fd = fs.openSync(logFile, "w");
  const res = spawnSync("xcodebuild", args, {
    cwd,
    env: { ...process.env, DEVELOPER_DIR, ...env },
    stdio: ["ignore", fd, fd],
  });
  fs.closeSync(fd);
  if (res.status !== 0) {
    const log = fs.readFileSync(logFile, "utf8").split("\n");
    if (log.some((l) => /No space left on device|is out of space/.test(l))) {
      die(
        `xcodebuild failed: the disk is full. Free space and rerun. Log: ${logFile}`,
      );
    }
    // Distinct error lines, then xcodebuild's own "failed commands" summary.
    const errors = [...new Set(log.filter((l) => /\berror:/.test(l)))].slice(
      0,
      20,
    );
    const summary = log.slice(log.findIndex((l) => l.includes("BUILD FAILED")));
    die(
      `xcodebuild failed (exit ${res.status}). Log: ${logFile}\n` +
        [...errors, ...summary].join("\n").slice(0, 6000),
    );
  }
}

function plistJson(file) {
  return JSON.parse(out("plutil", ["-convert", "json", "-o", "-", file]));
}

function semverBump(current, kind) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!m) die(`package.json version ${current} is not X.Y.Z`);
  const [maj, min, pat] = m.slice(1).map(Number);
  if (kind === "major") return `${maj + 1}.0.0`;
  if (kind === "minor") return `${maj}.${min + 1}.0`;
  if (kind === "patch") return `${maj}.${min}.${pat + 1}`;
  if (/^\d+\.\d+\.\d+$/.test(kind)) return kind;
  die(`Version must be patch, minor, major or X.Y.Z (got ${kind}).`);
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function humanSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ----------------------------------------------------------------------------- steps

function preflight(opts) {
  step("Preflight");
  for (const tool of ["git", "xcodebuild", "pod", "plutil", "zip", "ditto"]) {
    if (
      sh("/usr/bin/which", [tool], { capture: true, allowFail: true })
        .status !== 0
    ) {
      die(`${tool} not found on PATH`);
    }
  }
  if (!fs.existsSync(DEVELOPER_DIR))
    die(`DEVELOPER_DIR ${DEVELOPER_DIR} does not exist`);
  // A Release build's derived data is ~7 GB (twice that with --smoke).
  const freeGb =
    (fs.statfsSync("/private/tmp").bavail *
      fs.statfsSync("/private/tmp").bsize) /
    1e9;
  const needGb = opts.smoke ? 20 : 12;
  if (freeGb < needGb) {
    die(
      `Only ${freeGb.toFixed(1)} GB free on /private/tmp; need about ${needGb} GB.`,
    );
  }
  console.log(`    ${freeGb.toFixed(1)} GB free`);
  console.log(
    `    ${out("xcodebuild", ["-version"], { env: { DEVELOPER_DIR } }).split("\n").join(" / ")}`,
  );

  const status = sh("git", ["status", "--porcelain"], {
    capture: true,
  }).stdout.replace(/\n$/, "");
  if (status) {
    if (!opts.allowDirty) {
      die(
        `Working tree is not clean (commit or stash first, or --allow-dirty for a test build):\n${status}`,
      );
    }
    console.log(
      `    WARNING: dirty tree (--allow-dirty); the IPA will include uncommitted changes:`,
    );
    console.log(
      status
        .split("\n")
        .map((l) => `      ${l}`)
        .join("\n"),
    );
  } else {
    console.log("    working tree clean");
  }
  console.log(`    HEAD ${out("git", ["log", "-1", "--format=%h %s"])}`);

  if (opts.smoke) {
    const devices = JSON.parse(
      out("xcrun", ["simctl", "list", "devices", "-j"]),
    ).devices;
    const all = Object.values(devices).flat();
    const sim = all.find((d) => d.udid === opts.udid);
    if (!sim) die(`--smoke: simulator ${opts.udid} not found`);
    const others = all.filter(
      (d) => d.state === "Booted" && d.udid !== opts.udid,
    );
    if (others.length) {
      die(
        `--smoke: other simulators are booted (${others.map((d) => d.name).join(", ")}). ` +
          "Only one simulator may run at a time; shut them down first.",
      );
    }
    console.log(`    smoke simulator: ${sim.name} (${opts.udid})`);
  }
}

function bumpVersion(opts, current) {
  if (opts.noBump) {
    step(`Version ${current} (--no-bump)`);
    return current;
  }
  const next = semverBump(current, opts.bump);
  if (next === current) die(`Version is already ${current}.`);
  const dirtyPkg = sh(
    "git",
    ["status", "--porcelain", "--", "package.json", "package-lock.json"],
    { capture: true },
  ).stdout.replace(/\n$/, "");
  if (dirtyPkg) {
    die(
      "package.json / package-lock.json have uncommitted changes; the bump commit " +
        `would sweep them in. Commit them first.\n${dirtyPkg}`,
    );
  }
  step(`Bump version ${current} -> ${next}`);
  if (opts.dryRun) {
    console.log(`    [dry-run] npm version ${next} --no-git-tag-version`);
    console.log(
      `    [dry-run] git commit -m "chore: bump version to ${next}" package.json package-lock.json`,
    );
    return next;
  }
  sh("npm", ["version", next, "--no-git-tag-version"]);
  sh("git", ["add", "package.json", "package-lock.json"]);
  sh("git", [
    "commit",
    "-m",
    `chore: bump version to ${next}`,
    "--",
    "package.json",
    "package-lock.json",
  ]);
  return next;
}

function snapshot(opts, version) {
  const snap = `/private/tmp/janus-release-${version}`;
  step(`Snapshot repo -> ${snap} (APFS clone)`);
  if (opts.dryRun) {
    console.log(`    [dry-run] cp -c -R ${REPO} ${snap}`);
    console.log(
      `    [dry-run] rm -rf ${snap}/ios/build_* (stale module caches; ios/build/generated kept)`,
    );
    return snap;
  }
  fs.rmSync(snap, { recursive: true, force: true });
  sh("cp", ["-c", "-R", REPO, snap]);
  const iosDir = path.join(snap, "ios");
  if (fs.existsSync(iosDir)) {
    for (const entry of fs.readdirSync(iosDir)) {
      if (entry.startsWith("build_"))
        fs.rmSync(path.join(iosDir, entry), { recursive: true, force: true });
    }
  }
  return snap;
}

function prebuild(opts, snap) {
  if (!opts.prebuild) {
    step("Skipping prebuild (--no-prebuild): using the snapshot's ios/");
    if (
      !opts.dryRun &&
      !fs.existsSync(path.join(snap, "ios/Janus.xcworkspace"))
    ) {
      die("--no-prebuild but the snapshot has no ios/Janus.xcworkspace");
    }
    return;
  }
  step(
    "Clean prebuild + pod install in the snapshot (app.config.ts + plugins/ are the source of truth)",
  );
  if (opts.dryRun) {
    console.log(
      "    [dry-run] npx expo prebuild --platform ios --clean --no-install",
    );
    console.log("    [dry-run] (cd ios && pod install)");
    return;
  }
  // Pods the repo has already installed come along: CocoaPods keeps each one
  // whose version and checksum still match (Pods/Manifest.lock) and fetches
  // the rest. Without them every release downloads all of them again, and one
  // vendor's broken download host (onnxruntime's, Dec 2026) stops the build.
  const pods = path.join(snap, "ios/Pods");
  const kept = path.join(snap, ".pods-kept");
  if (fs.existsSync(pods)) fs.renameSync(pods, kept);
  sh(
    "npx",
    ["expo", "prebuild", "--platform", "ios", "--clean", "--no-install"],
    {
      cwd: snap,
      env: { CI: "1" },
    },
  );
  if (fs.existsSync(kept)) fs.renameSync(kept, pods);
  sh("pod", ["install"], { cwd: path.join(snap, "ios") });
}

function smokeTest(opts, snap, version) {
  if (!opts.smoke) return;
  step(`Simulator build + smoke (${SMOKE_FLOWS})`);
  const ios = path.join(snap, "ios");
  const derived = path.join(ios, "build_sim");
  const args = [
    "-workspace",
    "Janus.xcworkspace",
    "-scheme",
    "Janus",
    "-configuration",
    "Release",
    "-sdk",
    "iphonesimulator",
    "-destination",
    `platform=iOS Simulator,id=${opts.udid}`,
    "-derivedDataPath",
    derived,
    `ENTRY_FILE=${path.join(snap, "janus/entry.tsx")}`,
    "build",
  ];
  const app = path.join(
    derived,
    "Build/Products/Release-iphonesimulator/Janus.app",
  );
  const smokeArgs = [
    path.join(snap, "scripts/smoke/smoke.py"),
    "--udid",
    opts.udid,
    "--app",
    app,
    "--appearance",
    "light",
    "--flows",
    SMOKE_FLOWS,
  ];
  if (opts.dryRun) {
    console.log(`    [dry-run] xcodebuild ${args.join(" ")}`);
    console.log(`    [dry-run] python3 ${smokeArgs.join(" ")}`);
    console.log(`    [dry-run] xcrun simctl shutdown ${opts.udid}`);
    return;
  }
  xcodebuild(args, {
    cwd: ios,
    logFile: path.join(snap, `xcodebuild-sim-${version}.log`),
  });
  const res = sh("python3", smokeArgs, { cwd: snap, allowFail: true });
  sh("xcrun", ["simctl", "shutdown", opts.udid], {
    capture: true,
    allowFail: true,
  });
  if (res.status !== 0)
    die(
      `Smoke test failed (exit ${res.status}); not building the release IPA.`,
    );
  // ~7 GB of simulator derived data; the device build needs the room.
  fs.rmSync(derived, { recursive: true, force: true });
}

function deviceBuild(opts, snap, version) {
  step("Unsigned Release device build (iphoneos)");
  const ios = path.join(snap, "ios");
  const derived = path.join(ios, "build_device");
  const args = [
    "-workspace",
    "Janus.xcworkspace",
    "-scheme",
    "Janus",
    "-configuration",
    "Release",
    "-sdk",
    "iphoneos",
    "-destination",
    "generic/platform=iOS",
    "-derivedDataPath",
    derived,
    "CODE_SIGNING_ALLOWED=NO",
    // Xcode canonicalizes /private/tmp to /tmp and Metro then can't resolve
    // the package.json `main`, so give it the entry explicitly.
    `ENTRY_FILE=${path.join(snap, "janus/entry.tsx")}`,
    "build",
  ];
  const app = path.join(derived, "Build/Products/Release-iphoneos/Janus.app");
  if (opts.dryRun) {
    console.log(`    [dry-run] (cd ${ios}) xcodebuild ${args.join(" ")}`);
    return app;
  }
  xcodebuild(args, {
    cwd: ios,
    logFile: path.join(snap, `xcodebuild-device-${version}.log`),
  });
  if (!fs.existsSync(app)) die(`Build succeeded but ${app} is missing`);
  return app;
}

function verify(opts, app, version) {
  step("Verify the app bundle");
  if (opts.dryRun) {
    console.log(
      `    [dry-run] check ${app}/Info.plist: CFBundleShortVersionString=${version}, ` +
        `CFBundleIdentifier=${BUNDLE_ID}, UISceneDelegateClassName, DTSDKName`,
    );
    console.log(
      `    [dry-run] check main.jsbundle is Hermes bytecode containing ${BUNDLE_STRINGS.join(", ")}`,
    );
    console.log(
      "    [dry-run] check PlugIns/expo-sharing-extension.appex version, no Sentry.framework",
    );
    return;
  }
  const failures = [];
  const check = (ok, label) => {
    console.log(`    ${ok ? "ok  " : "FAIL"} ${label}`);
    if (!ok) failures.push(label);
  };

  const info = plistJson(path.join(app, "Info.plist"));
  check(
    info.CFBundleShortVersionString === version,
    `CFBundleShortVersionString ${info.CFBundleShortVersionString} == ${version}`,
  );
  check(
    info.CFBundleIdentifier === BUNDLE_ID,
    `CFBundleIdentifier ${info.CFBundleIdentifier}`,
  );
  const scene =
    info.UIApplicationSceneManifest?.UISceneConfigurations
      ?.UIWindowSceneSessionRoleApplication?.[0];
  check(
    Boolean(scene?.UISceneDelegateClassName),
    `UISceneDelegateClassName ${scene?.UISceneDelegateClassName ?? "(missing)"}`,
  );
  check(
    /^iphoneos\d/.test(info.DTSDKName ?? ""),
    `SDK ${info.DTSDKName} (platform ${info.DTPlatformVersion})`,
  );
  check(
    Boolean(info.MinimumOSVersion),
    `MinimumOSVersion ${info.MinimumOSVersion}`,
  );
  check(
    !info.UIApplicationSceneManifest?.UIApplicationSupportsMultipleScenes,
    "single-scene app",
  );

  const bundlePath = path.join(app, "main.jsbundle");
  if (!fs.existsSync(bundlePath)) {
    check(false, "main.jsbundle present");
  } else {
    const bundle = fs.readFileSync(bundlePath);
    check(
      bundle.subarray(0, 8).equals(HERMES_MAGIC),
      `main.jsbundle is Hermes bytecode (${humanSize(bundle.length)})`,
    );
    for (const s of BUNDLE_STRINGS)
      check(bundle.includes(s), `bundle contains "${s}"`);
    check(!bundle.includes("@sentry/react-native"), "bundle has no Sentry");
  }

  const appex = path.join(app, "PlugIns/expo-sharing-extension.appex");
  if (fs.existsSync(appex)) {
    const ext = plistJson(path.join(appex, "Info.plist"));
    check(
      ext.CFBundleShortVersionString === version,
      `share extension version ${ext.CFBundleShortVersionString} == ${version}`,
    );
  } else {
    check(false, "PlugIns/expo-sharing-extension.appex present");
  }
  check(
    !fs.existsSync(path.join(app, "Frameworks/Sentry.framework")),
    "no Sentry.framework",
  );

  if (failures.length)
    die(`Bundle verification failed: ${failures.join("; ")}`);
}

function packageIpa(opts, snap, app, version) {
  const suffix = opts.suffix ? `-${opts.suffix}` : "";
  const name = `Janus-v${version}-${timestamp()}${suffix}.ipa`;
  const dest = path.join(os.homedir(), "Desktop", name);
  step(`Package Payload/ -> ${dest}`);
  if (opts.dryRun) {
    console.log(
      `    [dry-run] ditto Janus.app Payload/Janus.app && zip -qry Janus.ipa Payload`,
    );
    console.log(`    [dry-run] cp Janus.ipa ${dest}`);
    return dest;
  }
  const staging = path.join(snap, "ipa");
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(path.join(staging, "Payload"), { recursive: true });
  sh("ditto", [app, path.join(staging, "Payload/Janus.app")]);
  sh("zip", ["-qry", "Janus.ipa", "Payload"], { cwd: staging });
  const ipa = path.join(staging, "Janus.ipa");
  // Round-trip check: the archive lists the executable and Info.plist.
  const listing = out("unzip", ["-l", ipa]);
  if (
    !listing.includes("Payload/Janus.app/Janus") ||
    !listing.includes("Payload/Janus.app/Info.plist")
  ) {
    die("Packaged IPA is missing Payload/Janus.app contents");
  }
  fs.copyFileSync(ipa, dest);
  return dest;
}

function cleanup(opts, snap) {
  if (opts.dryRun) {
    console.log(
      `\n    [dry-run] ${opts.keepSnapshot ? "keep" : "rm -rf"} ${snap}`,
    );
    return;
  }
  if (opts.keepSnapshot) {
    console.log(`\n    snapshot kept at ${snap}`);
  } else {
    fs.rmSync(snap, { recursive: true, force: true });
  }
}

// ----------------------------------------------------------------------------- main

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (process.platform !== "darwin") die("macOS only");
  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO, "package.json"), "utf8"),
  );
  console.log(
    `Janus release${opts.dryRun ? " (DRY RUN: nothing will be changed)" : ""}`,
  );

  preflight(opts);
  const version = bumpVersion(opts, pkg.version);
  const snap = snapshot(opts, version);
  prebuild(opts, snap);
  smokeTest(opts, snap, version);
  const app = deviceBuild(opts, snap, version);
  verify(opts, app, version);
  const ipa = packageIpa(opts, snap, app, version);
  cleanup(opts, snap);

  if (opts.dryRun) {
    console.log(`\nDry run complete. A real run would produce ${ipa}`);
    return;
  }
  const size = fs.statSync(ipa).size;
  console.log(`\nIPA: ${ipa}`);
  console.log(`Size: ${humanSize(size)} (${size} bytes)`);
  if (!opts.noBump) {
    console.log(
      "\nNot pushed. When you are ready to publish (outward-facing, do it yourself):",
    );
    console.log(
      `  git push && git tag v${version} && git push origin v${version}`,
    );
    console.log(
      `  gh release create v${version} "${ipa}" --title "Janus v${version}" --notes-file <notes>`,
    );
  }
}

main();

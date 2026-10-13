import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";

import {
  findPriorUseInKeychain,
  findPriorUseInMmkv,
  hasPriorUseTraces,
  PRIOR_USE_KEYCHAIN,
  PRIOR_USE_MMKV,
} from "../priorUse";

// MMKV stores are cleared between tests (jest.afterEach.js); the shared
// SecureStore mock is not, so every test removes the keys it set.
afterEach(async () => {
  for (const k of PRIOR_USE_KEYCHAIN) await SecureStore.deleteItemAsync(k);
});

describe("prior-use traces (upgrading guests skip onboarding)", () => {
  it("a fresh install has none", async () => {
    expect(findPriorUseInMmkv()).toBeNull();
    expect(await findPriorUseInKeychain()).toBeNull();
    expect(await hasPriorUseTraces()).toBe(false);
  });

  // What a 0.5.x / 0.6.0 guest leaves behind just by browsing.
  it.each<[string, string]>([
    ["janus.comments.v1", "reddit:t3_abc:best"], // opened a thread
    ["janus.hints.v1", "state"], // long-press tip / AI Lens hero
    ["janus.offlinePack.v1", "manifest"], // packed for a flight
    ["janus.outbox.v1", "entries"],
    ["janus.packPrefs.v1", "prefs"],
    ["janus.pangram.v1", "state"], // AI Lens install
    ["janus.aiLens.v1", "v:sha:abc"], // AI Lens verdicts
    ["janus.aiLensPolicy.v1", "policy"],
    ["janus.subscriptions.v1", "lemmy:x"],
    ["janus.emoji.v1", "hexbear.net"],
    ["janus.drawer.v1", "frequentCollapsed"],
    ["janus.communityAffinity.v1", "janus.communityVisits.v1"],
    ["janus.communityAffinity.v1", "janus.pinnedCommunities.v1"],
  ])("MMKV %s[%s] alone → prior use", async (id, key) => {
    createMMKV({ id }).set(key, "x");
    expect(findPriorUseInMmkv()).toBe(id);
    expect(await hasPriorUseTraces()).toBe(true);
  });

  it.each(PRIOR_USE_MMKV.map((t) => [t.id, t.keys?.[0] ?? "any"]))(
    "every listed MMKV store counts: %s[%s]",
    async (id, key) => {
      createMMKV({ id }).set(key, "x");
      expect(await hasPriorUseTraces()).toBe(true);
    },
  );

  it.each(PRIOR_USE_KEYCHAIN.map((k) => [k]))(
    "Keychain %s alone → prior use",
    async (key) => {
      await SecureStore.setItemAsync(key, "[]");
      expect(findPriorUseInMmkv()).toBeNull();
      expect(await findPriorUseInKeychain()).toBe(key);
      expect(await hasPriorUseTraces()).toBe(true);
    },
  );

  // Written for every install on the launch path — never evidence.
  it.each<[string, string]>([
    ["janus.aiLensPolicy.v1", "humanFlagDefaultedOn"], // migrateAiLensPolicy
    ["janus.communityAffinity.v1", "janus.affinity.migrated.v1"], // empty migration
    ["janus.analytics", "anything"], // initAnalytics
    ["janus.firstRun.v1", "state"],
    ["janus.settings.v2", "settings"], // settings are their own probe
  ])("MMKV %s[%s] does NOT count", async (id, key) => {
    createMMKV({ id }).set(key, "1");
    expect(await hasPriorUseTraces()).toBe(false);
  });

  it("checks the Keychain only when MMKV has nothing", async () => {
    const spy = jest.spyOn(SecureStore, "getItemAsync");
    spy.mockClear();
    createMMKV({ id: "janus.hints.v1" }).set("state", "{}");
    expect(await hasPriorUseTraces()).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("a failing Keychain read counts as no evidence", async () => {
    const spy = jest
      .spyOn(SecureStore, "getItemAsync")
      .mockRejectedValue(new Error("locked"));
    expect(await hasPriorUseTraces()).toBe(false);
    spy.mockRestore();
  });
});

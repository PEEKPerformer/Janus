import {
  __resetFirstRunForTests,
  __simulateColdLaunchForTests,
  completeFirstRun,
  decideInitialStatus,
  gatherFirstRunEvidence,
  getFirstRun,
  initFirstRun,
  markOnboardingSuspended,
  MAX_INTERRUPTED_LAUNCHES,
  needsFirstRunEvidence,
  onboardingSteps,
  resetFirstRun,
  shouldShowOnboarding,
  subscribeFirstRun,
  updateFirstRun,
  type FirstRunEvidence,
} from "../firstRun";

const none: FirstRunEvidence = {
  priorSettings: false,
  legacyKeychainSettings: false,
  storedAccounts: 0,
  priorUse: false,
};

beforeEach(() => __resetFirstRunForTests());

describe("evidence matrix → initial status", () => {
  it.each<[string, Partial<FirstRunEvidence>, string]>([
    ["fresh install", {}, "pending"],
    ["MMKV settings exist", { priorSettings: true }, "legacy"],
    [
      "legacy Keychain settings key",
      { legacyKeychainSettings: true },
      "legacy",
    ],
    ["stored accounts (Keychain kept)", { storedAccounts: 2 }, "legacy"],
    [
      "an earlier build's usage traces (0.5.x guest, no settings)",
      { priorUse: true },
      "legacy",
    ],
    [
      "everything",
      {
        priorSettings: true,
        legacyKeychainSettings: true,
        storedAccounts: 1,
        priorUse: true,
      },
      "legacy",
    ],
  ])("%s", (_name, ev, expected) => {
    expect(decideInitialStatus({ ...none, ...ev })).toBe(expected);
    const s = initFirstRun({ ...none, ...ev });
    expect(s.status).toBe(expected);
    expect(shouldShowOnboarding()).toBe(expected === "pending");
  });

  it("demo mode is done whatever the evidence says", () => {
    expect(
      decideInitialStatus({ ...none, priorUse: true }, { demo: true }),
    ).toBe("done");
  });

  it("demo mode is always done, even with no evidence", () => {
    expect(decideInitialStatus(none, { demo: true })).toBe("done");
    expect(initFirstRun(none, { demo: true }).status).toBe("done");
    expect(shouldShowOnboarding()).toBe(false);
  });

  it("only consults evidence while the store is empty", () => {
    initFirstRun(none);
    expect(needsFirstRunEvidence()).toBe(false);
    __simulateColdLaunchForTests();
    // Settings now exist (migrateSettings ran last launch) — still pending.
    const s = initFirstRun({ ...none, priorSettings: true });
    expect(s.status).toBe("pending");
  });

  it("gathers evidence from injected probes; a failing probe counts as none", async () => {
    const ev = await gatherFirstRunEvidence({
      priorSettings: () => {
        throw new Error("mmkv");
      },
      legacyKeychainSettings: async () => true,
      storedAccounts: async () => {
        throw new Error("keychain");
      },
    });
    expect(ev).toEqual({
      priorSettings: false,
      legacyKeychainSettings: true,
      storedAccounts: 0,
      priorUse: false,
    });
    const ev2 = await gatherFirstRunEvidence({
      priorSettings: () => false,
      legacyKeychainSettings: async () => false,
      storedAccounts: async () => [{}, {}],
      priorUse: async () => true,
    });
    expect(ev2.storedAccounts).toBe(2);
    expect(ev2.priorUse).toBe(true);
    const ev3 = await gatherFirstRunEvidence({
      priorSettings: () => false,
      legacyKeychainSettings: async () => false,
      storedAccounts: async () => [],
      priorUse: () => {
        throw new Error("mmkv");
      },
    });
    expect(ev3.priorUse).toBe(false);
  });
});

describe("resume and crash safety", () => {
  it("advancing marks the flow in progress and saves the step", () => {
    initFirstRun(none);
    updateFirstRun({ step: "welcome" });
    expect(getFirstRun().status).toBe("pending");
    updateFirstRun({ step: "sources", choices: { sources: "lemmy" } });
    const s = getFirstRun();
    expect(s.status).toBe("inProgress");
    expect(s.step).toBe("sources");
    expect(s.choices.sources).toBe("lemmy");
    expect(s.startedAt).toEqual(expect.any(Number));
  });

  it("a relaunch resumes at the saved step, counting interruptions", () => {
    initFirstRun(none);
    updateFirstRun({ step: "lemmyHome" });
    __simulateColdLaunchForTests();
    const s = initFirstRun(null);
    expect(s.status).toBe("inProgress");
    expect(s.step).toBe("lemmyHome");
    expect(s.interruptedLaunches).toBe(1);
    expect(shouldShowOnboarding()).toBe(true);
  });

  it(`force-skips on interrupted launch #${MAX_INTERRUPTED_LAUNCHES}`, () => {
    initFirstRun(none);
    updateFirstRun({ step: "picks" });
    for (let i = 1; i < MAX_INTERRUPTED_LAUNCHES; i++) {
      __simulateColdLaunchForTests();
      expect(initFirstRun(null).status).toBe("inProgress");
    }
    __simulateColdLaunchForTests();
    const s = initFirstRun(null);
    expect(s.status).toBe("skipped");
    expect(s.forcedSkip).toBe(true);
    expect(s.step).toBeUndefined();
    expect(shouldShowOnboarding()).toBe(false);
  });

  it("counts a launch only once per process", () => {
    initFirstRun({ ...none, priorSettings: true });
    __simulateColdLaunchForTests();
    initFirstRun(null);
    initFirstRun(null);
    expect(getFirstRun().launchesSinceDone).toBe(1);
  });

  it("a pending flow that was never advanced stays pending", () => {
    initFirstRun(none);
    __simulateColdLaunchForTests();
    const s = initFirstRun(null);
    expect(s.status).toBe("pending");
    expect(s.interruptedLaunches).toBe(0);
  });
});

describe("launchesSinceDone, completion and reset", () => {
  it("counts cold launches after done, from zero", () => {
    initFirstRun(none);
    updateFirstRun({ step: "sources" });
    completeFirstRun("done");
    expect(getFirstRun()).toMatchObject({
      status: "done",
      launchesSinceDone: 0,
    });
    for (let i = 1; i <= 3; i++) {
      __simulateColdLaunchForTests();
      expect(initFirstRun(null).launchesSinceDone).toBe(i);
    }
  });

  it("legacy installs count launches too", () => {
    initFirstRun({ ...none, storedAccounts: 1 });
    __simulateColdLaunchForTests();
    expect(initFirstRun(null)).toMatchObject({
      status: "legacy",
      launchesSinceDone: 1,
    });
  });

  it("reset re-enters as pending, keeps choices and flags re-entry", () => {
    initFirstRun(none);
    updateFirstRun({
      step: "privacy",
      choices: { sources: "reddit", homeInstance: "lemmy.zip" },
    });
    completeFirstRun("done");
    const s = resetFirstRun();
    expect(s.status).toBe("pending");
    expect(s.reentry).toBe(true);
    expect(s.choices).toMatchObject({
      sources: "reddit",
      homeInstance: "lemmy.zip",
    });
    expect(shouldShowOnboarding()).toBe(true);
  });

  it("persists across a cold launch and notifies subscribers", () => {
    const seen: string[] = [];
    const off = subscribeFirstRun(() => seen.push(getFirstRun().status));
    initFirstRun(none);
    completeFirstRun("skipped");
    off();
    expect(seen).toContain("skipped");
    __simulateColdLaunchForTests();
    expect(getFirstRun().status).toBe("skipped");
  });
});

describe("onboardingSteps", () => {
  const capable = { aiLensCapable: true };
  const incapable = { aiLensCapable: false };

  it("both sources on a capable device: all 8", () => {
    expect(onboardingSteps({ sources: "both" }, capable)).toEqual([
      "welcome",
      "sources",
      "reddit",
      "lemmyHome",
      "picks",
      "offline",
      "aiLens",
      "privacy",
    ]);
  });

  it("Lemmy only skips Reddit sign-in", () => {
    expect(onboardingSteps({ sources: "lemmy" }, incapable)).toEqual([
      "welcome",
      "sources",
      "lemmyHome",
      "picks",
      "offline",
      "privacy",
    ]);
  });

  it("Reddit only: picks only once Reddit is signed in", () => {
    expect(onboardingSteps({ sources: "reddit" }, capable)).toEqual([
      "welcome",
      "sources",
      "reddit",
      "offline",
      "aiLens",
      "privacy",
    ]);
    expect(
      onboardingSteps(
        { sources: "reddit" },
        { aiLensCapable: true, redditSignedIn: true },
      ),
    ).toContain("picks");
  });

  it("drops AI Lens when the device can't run it", () => {
    expect(onboardingSteps({ sources: "both" }, incapable)).not.toContain(
      "aiLens",
    );
  });
});

describe("eviction vs crash (review: any cold launch counted as a crash)", () => {
  it("a launch after the app was backgrounded mid-flow isn't an interruption", () => {
    initFirstRun(none);
    updateFirstRun({ step: "lemmyHome" });
    // The user leaves for Safari to create an account; iOS evicts the app.
    for (let i = 0; i < MAX_INTERRUPTED_LAUNCHES + 1; i++) {
      markOnboardingSuspended(true);
      __simulateColdLaunchForTests();
      const s = initFirstRun(null);
      expect(s.status).toBe("inProgress");
      expect(s.interruptedLaunches).toBe(0);
      expect(s.suspended).toBeUndefined();
    }
  });

  it("returning to the foreground re-arms crash counting", () => {
    initFirstRun(none);
    updateFirstRun({ step: "picks" });
    markOnboardingSuspended(true);
    markOnboardingSuspended(false);
    __simulateColdLaunchForTests();
    expect(initFirstRun(null).interruptedLaunches).toBe(1);
  });

  it("only applies while the flow is in progress", () => {
    initFirstRun(none);
    markOnboardingSuspended(true);
    expect(getFirstRun().suspended).toBeUndefined();
  });
});

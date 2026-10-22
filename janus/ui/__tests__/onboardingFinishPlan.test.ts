import { finishPlan } from "../screens/onboarding/onboardingLogic";

describe("finishPlan: keeping an offline pack", () => {
  const base = {
    status: "done" as const,
    sources: "both" as const,
    redditSignedIn: false,
    aiLensAnswered: false,
  };

  it("is on for a fresh install unless this run said Not now", () => {
    expect(finishPlan(base).keepPack).toBe(true);
    expect(finishPlan({ ...base, status: "skipped" }).keepPack).toBe(true);
    expect(
      finishPlan({ ...base, offlinePack: false, offlineAnswered: true })
        .keepPack,
    ).toBe(false);
  });

  it("a re-entry that never answered leaves the Plane Mode setting alone", () => {
    expect(
      finishPlan({ ...base, reentry: true, status: "skipped" }).keepPack,
    ).toBeNull();
    expect(
      finishPlan({
        ...base,
        reentry: true,
        offlinePack: true,
        offlineAnswered: true,
      }).keepPack,
    ).toBe(true);
  });
});

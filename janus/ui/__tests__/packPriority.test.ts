import { buildPackDeps } from "../backgroundPack";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { getPackPrefs } from "../../app/packPrefs";
import type { RequestPriority } from "../../core/requestBudget";

/** Plane Mode packs spend the request budget at the right tier. */
function fakeAdapter(name: string) {
  const tiers: RequestPriority[] = [];
  const adapter = {
    name,
    account: { id: name },
    withPriority(p: RequestPriority) {
      tiers.push(p);
      return { ...adapter, tier: p };
    },
  };
  return { adapter, tiers };
}

describe("buildPackDeps request tier", () => {
  const reddit = fakeAdapter("reddit");
  const lemmy = fakeAdapter("lemmy");
  const ctx = {
    adapters: { reddit: reddit.adapter, lemmy: lemmy.adapter },
    adapterForEntity: () => lemmy.adapter,
    settings: DEFAULT_SETTINGS,
    signedIn: [reddit.adapter],
  } as never;
  const tierOf = (a: unknown) => (a as { tier?: RequestPriority }).tier;

  it("the automatic refresher packs at background priority", () => {
    const deps = buildPackDeps(ctx, getPackPrefs(), {}, "background");
    expect(tierOf(deps.reddit)).toBe("background");
    expect(tierOf(deps.lemmy)).toBe("background");
    expect(
      tierOf(deps.adapterForEntity({ source: "lemmy", instance: "x" })),
    ).toBe("background");
    expect(tierOf(deps.savedSources?.[0])).toBe("background");
  });

  it("the Pack button (the user is watching) packs at visible priority", () => {
    const deps = buildPackDeps(ctx, getPackPrefs());
    expect(tierOf(deps.reddit)).toBe("visible");
    expect(
      tierOf(deps.adapterForEntity({ source: "lemmy", instance: "x" })),
    ).toBe("visible");
  });
});

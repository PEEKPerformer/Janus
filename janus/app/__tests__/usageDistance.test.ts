import {
  LANDMARKS,
  distanceSummary,
  formatDistance,
  landmarkComparison,
  pointsPerInch,
  pointsToMeters,
  prefersMetric,
} from "../usageDistance";

describe("pointsPerInch: device-class table", () => {
  it("3× iPhones ≈ 153, 2× iPhones 163, iPads 132", () => {
    expect(pointsPerInch(3, false)).toBe(153);
    expect(pointsPerInch(2, false)).toBe(163);
    expect(pointsPerInch(2, true)).toBe(132);
  });
});

describe("pointsToMeters", () => {
  it("converts through inches", () => {
    // 153 points on a 3× phone = 1 inch = 2.54 cm.
    expect(pointsToMeters(153, 153)).toBeCloseTo(0.0254, 6);
    // One mile on a 3× phone is ~9.7 million points.
    expect(pointsToMeters(9_694_488, 153)).toBeCloseTo(1609.34, 0);
  });
  it("is zero for nothing / junk", () => {
    expect(pointsToMeters(0, 153)).toBe(0);
    expect(pointsToMeters(-5, 153)).toBe(0);
    expect(pointsToMeters(NaN, 153)).toBe(0);
    expect(pointsToMeters(100, 0)).toBe(0);
  });
});

describe("formatDistance", () => {
  it("imperial: feet under a tenth of a mile, then miles", () => {
    expect(formatDistance(30, false)).toMatchObject({
      value: "98",
      unit: "ft",
      text: "98 ft",
      spoken: "98 feet",
    });
    expect(formatDistance(1609.344 * 3.24, false)).toMatchObject({
      text: "3.2 mi",
      spoken: "3.2 miles",
    });
    expect(formatDistance(1609.344, false).spoken).toBe("1 mile");
    expect(formatDistance(1609.344 * 1234.4, false).text).toBe("1,234 mi");
  });

  it("metric: meters under a kilometer, then km", () => {
    expect(formatDistance(320.4, true)).toMatchObject({
      text: "320 m",
      spoken: "320 meters",
    });
    expect(formatDistance(1000, true).spoken).toBe("1 kilometer");
    expect(formatDistance(5250, true).text).toBe("5.3 km");
    expect(formatDistance(250_000, true).text).toBe("250 km");
  });

  it("never goes negative", () => {
    expect(formatDistance(-3, true).text).toBe("0 m");
  });
});

describe("landmarkComparison", () => {
  it("is null for (almost) nothing", () => {
    expect(landmarkComparison(0)).toBeNull();
    expect(landmarkComparison(0.5)).toBeNull();
  });

  it("below the smallest landmark it's a share of it", () => {
    const c = landmarkComparison(15)!;
    expect(c.landmark.id).toBe("whale");
    expect(c.text).toBe("That's 50% of a blue whale, nose to tail.");
  });

  it("picks the biggest landmark already passed", () => {
    expect(landmarkComparison(760)!.landmark.id).toBe("track");
    expect(landmarkComparison(760)!.text).toBe(
      "That's 1.9 laps of a running track.",
    );
    expect(landmarkComparison(5000)!.landmark.id).toBe("goldenGate");
    expect(landmarkComparison(10_000)!.text).toBe(
      "That's 1.1 climbs up Mount Everest.",
    );
  });

  it("says 'about one' at a ratio that rounds to 1", () => {
    expect(landmarkComparison(331)!.text).toBe(
      "That's about one Eiffel Tower.",
    );
  });

  it("caps at marathons with whole numbers past ten", () => {
    const c = landmarkComparison(42_195 * 23.4)!;
    expect(c.landmark.id).toBe("marathon");
    expect(c.text).toBe("That's 23 marathons.");
  });

  it("landmarks are smallest-first", () => {
    const m = LANDMARKS.map((l) => l.meters);
    expect([...m].sort((a, b) => a - b)).toEqual(m);
  });
});

describe("prefersMetric", () => {
  it("follows iOS's measurement setting when known", () => {
    expect(prefersMetric("en_US", true)).toBe(true);
    expect(prefersMetric("de_DE", false)).toBe(false);
  });
  it("falls back to the region (US/LR/MM in miles)", () => {
    expect(prefersMetric("en-US", undefined)).toBe(false);
    expect(prefersMetric("en-CA", undefined)).toBe(true);
    expect(prefersMetric("fr_FR", undefined)).toBe(true);
    expect(prefersMetric("en", undefined)).toBe(true);
  });
  it("the UK signs roads in miles even though iOS calls it metric", () => {
    expect(prefersMetric("en_GB", true)).toBe(false);
  });
});

describe("distanceSummary", () => {
  it("bundles distance and comparison", () => {
    // 400 m worth of points at this device's density.
    const s = distanceSummary(pointsPerInch() * (401 / 0.0254), true);
    expect(s.distance.text).toBe("401 m");
    expect(s.comparison).toBe("That's about one lap of a running track.");
  });
});

import { compactNumber, compactQuantity, relativeTime } from "../format";

describe("compactNumber", () => {
  it("formats magnitudes", () => {
    expect(compactNumber(0)).toBe("0");
    expect(compactNumber(999)).toBe("999");
    expect(compactNumber(1234)).toBe("1.2k");
    expect(compactNumber(12345)).toBe("12k");
    expect(compactNumber(1_500_000)).toBe("1.5m");
    expect(compactNumber(-42)).toBe("-42");
  });
  it("rolls 999,999 up to the m unit instead of '1000k'", () => {
    expect(compactNumber(999_999)).toBe("1m");
    expect(compactNumber(999_000)).toBe("999k");
  });
  it("returns '0' for non-finite input", () => {
    expect(compactNumber(NaN)).toBe("0");
    expect(compactNumber(Infinity)).toBe("0");
  });
});

it("compactQuantity counts one as one", () => {
  expect(compactQuantity(1, "point")).toBe("1 point");
  expect(compactQuantity(0, "point")).toBe("0 points");
  expect(compactQuantity(1200, "member")).toBe("1.2k members");
});

describe("relativeTime", () => {
  const now = 1_000_000_000_000;
  it("renders compact relative ages", () => {
    expect(relativeTime(now - 30_000, now)).toBe("now");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h");
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d");
    expect(relativeTime(now - 4 * 7 * 86_400_000, now)).toBe("4w");
    expect(relativeTime(now - 2 * 365 * 86_400_000, now)).toBe("2y");
  });
  it("returns empty for a falsy timestamp", () => {
    expect(relativeTime(0, now)).toBe("");
  });
});

describe("spoken forms (VoiceOver)", () => {
  const { spokenCount, spokenQuantity, spokenRelativeTime } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../format") as typeof import("../format");
  const now = 1_700_000_000_000;
  it("spells out compact counts", () => {
    expect(spokenCount(999)).toBe("999");
    expect(spokenCount(1234)).toBe("1.2 thousand");
    expect(spokenCount(12345)).toBe("12 thousand");
    expect(spokenCount(999_999)).toBe("1 million");
    expect(spokenCount(1_500_000)).toBe("1.5 million");
    expect(spokenCount(NaN)).toBe("0");
  });
  it("pluralises quantities", () => {
    expect(spokenQuantity(1, "point")).toBe("1 point");
    expect(spokenQuantity(0, "point")).toBe("0 points");
    expect(spokenQuantity(2300, "comment")).toBe("2.3 thousand comments");
    expect(spokenQuantity(2, "reply", "replies")).toBe("2 replies");
  });
  it("speaks relative times in the same buckets as the compact form", () => {
    expect(spokenRelativeTime(0, now)).toBe("");
    expect(spokenRelativeTime(now - 10_000, now)).toBe("just now");
    expect(spokenRelativeTime(now - 60_000, now)).toBe("1 minute ago");
    expect(spokenRelativeTime(now - 5 * 60_000, now)).toBe("5 minutes ago");
    expect(spokenRelativeTime(now - 3_600_000, now)).toBe("1 hour ago");
    expect(spokenRelativeTime(now - 3 * 86_400_000, now)).toBe("3 days ago");
    expect(spokenRelativeTime(now - 14 * 86_400_000, now)).toBe("2 weeks ago");
    expect(spokenRelativeTime(now - 800 * 86_400_000, now)).toBe("2 years ago");
    // never "0 years"
    expect(spokenRelativeTime(now - 364 * 86_400_000, now)).toBe("1 year ago");
  });
});

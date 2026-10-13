import { PixelRatio, Platform, Settings } from "react-native";

/**
 * Points scrolled → a physical distance, and a fun comparison for it.
 *
 * iOS lays out in points; how long a point is depends on the panel:
 *   - 3× iPhones (X and later, every Pro/Max/Plus): 458–460 ppi ÷ 3 ≈ 153 pt/in
 *     (the mini's 476 ppi ≈ 159, close enough);
 *   - 2× iPhones (SE, XR, 11, 8): 326 ppi ÷ 2 = 163 pt/in;
 *   - iPads: 264 ppi ÷ 2 = 132 pt/in (the mini is 163).
 * So the distance is an approximation to within a few percent on phones —
 * honest enough for "you've scrolled 3.2 miles". It's computed at display
 * time from stored points, so it always uses THIS device's density.
 */

export function pointsPerInch(
  scale: number = PixelRatio.get(),
  isPad: boolean = Platform.OS === "ios" && !!Platform.isPad,
): number {
  if (isPad) return 132;
  return scale >= 3 ? 153 : 163;
}

const METERS_PER_INCH = 0.0254;
const METERS_PER_FOOT = 0.3048;
const METERS_PER_MILE = 1609.344;

export function pointsToMeters(points: number, ppi = pointsPerInch()): number {
  if (!(points > 0) || !(ppi > 0)) return 0;
  return (points / ppi) * METERS_PER_INCH;
}

/** Regions that measure road distance in miles. */
const MILE_REGIONS = new Set(["US", "GB", "LR", "MM"]);

/**
 * Metric unless the device says otherwise: iOS's own measurement setting
 * (Settings → General → Language & Region) when readable, else the locale's
 * region. The UK is "metric" to iOS but signs its roads in miles, so the
 * region check wins for GB.
 */
export function prefersMetric(
  locale: string = currentLocale(),
  appleMetric: boolean | undefined = readAppleMetric(),
): boolean {
  const region = regionOf(locale);
  if (region === "GB") return false;
  if (typeof appleMetric === "boolean") return appleMetric;
  return !region || !MILE_REGIONS.has(region);
}

function regionOf(locale: string): string | null {
  const m = /[-_]([A-Za-z]{2})(?:$|[-_@])/.exec(locale);
  return m ? m[1].toUpperCase() : null;
}

function currentLocale(): string {
  try {
    const apple = Platform.OS === "ios" ? Settings.get("AppleLocale") : null;
    if (typeof apple === "string" && apple) return apple;
  } catch {
    /* Settings unavailable (tests/web) */
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return "en-US";
  }
}

function readAppleMetric(): boolean | undefined {
  try {
    if (Platform.OS !== "ios") return undefined;
    const v = Settings.get("AppleMetricUnits");
    return typeof v === "boolean"
      ? v
      : v === 1
        ? true
        : v === 0
          ? false
          : undefined;
  } catch {
    return undefined;
  }
}

export interface DistanceText {
  /** "3.2" */
  value: string;
  /** "mi" */
  unit: string;
  /** "3.2 mi" */
  text: string;
  /** VoiceOver: "3.2 miles" */
  spoken: string;
}

function fixed(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.0+$/, "");
}

function grouped(n: number): string {
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Short distances in feet/meters, longer ones in miles/km (one decimal
 * under 100, whole numbers above).
 */
export function formatDistance(meters: number, metric: boolean): DistanceText {
  const m = Math.max(0, meters);
  const make = (value: string, unit: string, one: string, many: string) => ({
    value,
    unit,
    text: `${value} ${unit}`,
    spoken: `${value} ${value === "1" ? one : many}`,
  });
  if (metric) {
    if (m < 1000) return make(grouped(m), "m", "meter", "meters");
    const km = m / 1000;
    return make(
      km < 100 ? fixed(km, 1) : grouped(km),
      "km",
      "kilometer",
      "kilometers",
    );
  }
  const miles = m / METERS_PER_MILE;
  if (miles < 0.1)
    return make(grouped(m / METERS_PER_FOOT), "ft", "foot", "feet");
  return make(
    miles < 100 ? fixed(miles, 1) : grouped(miles),
    "mi",
    "mile",
    "miles",
  );
}

export interface Landmark {
  id: string;
  meters: number;
  /** "That's {n} {noun}" — singular/plural nouns, with any trailing words. */
  one: string;
  many: string;
}

/** A handful, smallest first. Heights are to the tip; lengths end to end. */
export const LANDMARKS: readonly Landmark[] = [
  {
    id: "whale",
    meters: 30,
    one: "blue whale, nose to tail",
    many: "blue whales, nose to tail",
  },
  {
    id: "liberty",
    meters: 93,
    one: "Statue of Liberty, pedestal and all",
    many: "Statues of Liberty, stacked",
  },
  {
    id: "eiffel",
    meters: 330,
    one: "Eiffel Tower",
    many: "Eiffel Towers, stacked",
  },
  {
    id: "track",
    meters: 400,
    one: "lap of a running track",
    many: "laps of a running track",
  },
  {
    id: "burj",
    meters: 828,
    one: "Burj Khalifa",
    many: "Burj Khalifas, stacked",
  },
  {
    id: "goldenGate",
    meters: 2737,
    one: "Golden Gate Bridge",
    many: "Golden Gate Bridges, end to end",
  },
  {
    id: "everest",
    meters: 8849,
    one: "climb up Mount Everest",
    many: "climbs up Mount Everest",
  },
  { id: "marathon", meters: 42195, one: "marathon", many: "marathons" },
];

export interface Comparison {
  landmark: Landmark;
  ratio: number;
  /** "That's 2.3 Eiffel Towers, stacked." */
  text: string;
}

function ratioText(r: number): string {
  if (r < 10) return fixed(r, 1);
  return grouped(r);
}

/**
 * The biggest landmark you've already passed, as a multiple ("That's 2.3
 * Eiffel Towers"). Below the smallest one it's a share of it ("That's 45% of
 * a blue whale"). Null for (almost) nothing scrolled.
 */
export function landmarkComparison(meters: number): Comparison | null {
  if (!(meters >= 1)) return null;
  let pick = LANDMARKS[0];
  for (const l of LANDMARKS) if (meters >= l.meters) pick = l;
  const ratio = meters / pick.meters;
  if (ratio < 1) {
    const pct = Math.max(1, Math.floor(ratio * 100));
    return {
      landmark: pick,
      ratio,
      text: `That's ${pct}% of a ${pick.one}.`,
    };
  }
  const r = ratioText(ratio);
  const text =
    r === "1" ? `That's about one ${pick.one}.` : `That's ${r} ${pick.many}.`;
  return { landmark: pick, ratio, text };
}

/** Stored points → "3.2 mi" (+ spoken) and the landmark line, for this device. */
export function distanceSummary(
  points: number,
  metric: boolean = prefersMetric(),
): { meters: number; distance: DistanceText; comparison: string | null } {
  const meters = pointsToMeters(points);
  return {
    meters,
    distance: formatDistance(meters, metric),
    comparison: landmarkComparison(meters)?.text ?? null,
  };
}

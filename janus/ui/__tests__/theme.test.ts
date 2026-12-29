import {
  clampHex,
  darken,
  lighten,
  applyOverrides,
  palettes,
  relativeLuminance,
  contrastRatio,
  readableOn,
  ensureContrast,
  withAlpha,
  spacing,
  radius,
  iconSize,
  hit,
  type,
  maxFontScale,
  singleLineInputType,
} from "../theme";

describe("clampHex", () => {
  it("accepts #rrggbb and bare rrggbb, lowercasing", () => {
    expect(clampHex("#FF6600")).toBe("#ff6600");
    expect(clampHex("00bc8c")).toBe("#00bc8c");
  });
  it("rejects junk", () => {
    expect(clampHex("")).toBeUndefined();
    expect(clampHex("red")).toBeUndefined();
    expect(clampHex("#fff")).toBeUndefined();
  });
});

describe("darken", () => {
  it("scales each channel toward black", () => {
    expect(darken("#ffffff", 0.5)).toBe("#808080");
    expect(darken("#ff0000", 0.2)).toBe("#cc0000");
    expect(darken("#000000", 0.5)).toBe("#000000");
  });
});

describe("applyOverrides", () => {
  it("overrides accent + derives a darker active variant", () => {
    const p = applyOverrides(palettes.dark, "dark", "#ff6600");
    expect(p.accent).toBe("#ff6600");
    expect(p.accentActive).not.toBe(palettes.dark.accentActive);
    expect(p.accentActive).toBe(darken("#ff6600", 0.18));
  });

  it("ignores an invalid accent", () => {
    const p = applyOverrides(palettes.dark, "dark", "nope");
    expect(p.accent).toBe(palettes.dark.accent);
  });

  it("applies OLED black only in dark mode", () => {
    expect(applyOverrides(palettes.dark, "dark", "", true).bg).toBe("#000000");
    expect(applyOverrides(palettes.light, "light", "", true).bg).toBe(
      palettes.light.bg,
    );
  });
});

describe("contrast math", () => {
  it("relativeLuminance spans black → white", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 5);
  });

  it("contrastRatio matches the WCAG reference values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    // Order-independent.
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(
      contrastRatio("#ffffff", "#777777"),
      10,
    );
    // #767676 is the classic "just passes AA on white" grey.
    expect(contrastRatio("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("readableOn picks white on dark fills and dark ink on light ones", () => {
    expect(readableOn("#5a48d6")).toBe("#ffffff");
    expect(readableOn("#000000")).toBe("#ffffff");
    expect(readableOn("#f9ca24")).toBe("#111111");
    expect(readableOn("#ffffff")).toBe("#111111");
  });

  it("ensureContrast leaves passing colours alone and fixes failing ones", () => {
    expect(ensureContrast("#000000", ["#ffffff"])).toBe("#000000");
    const fixed = ensureContrast("#f9ca24", ["#ffffff", "#f6f6f8"]);
    expect(fixed).not.toBe("#f9ca24");
    expect(contrastRatio(fixed, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fixed, "#f6f6f8")).toBeGreaterThanOrEqual(4.5);
    // On dark surfaces it lightens instead.
    const lifted = ensureContrast("#202060", ["#0b0b0f", "#181822"]);
    expect(relativeLuminance(lifted)).toBeGreaterThan(
      relativeLuminance("#202060"),
    );
    expect(contrastRatio(lifted, "#181822")).toBeGreaterThanOrEqual(4.5);
  });

  it("withAlpha / lighten", () => {
    expect(withAlpha("#ff8000", 0.5)).toBe("rgba(255,128,0,0.5)");
    expect(lighten("#000000", 0.5)).toBe("#808080");
    expect(lighten("#ffffff", 0.5)).toBe("#ffffff");
  });
});

describe("derived accent tokens", () => {
  const schemes = ["light", "dark"] as const;
  const accents = [
    undefined, // default indigo
    "#f9ca24", // yellow preset — the known offender
    "#00bc8c", // green preset
    "#ffffff", // worst-case custom
    "#000000",
    "#ff4500",
  ];

  it("a yellow #f9ca24 accent gets dark onAccent ink", () => {
    for (const scheme of schemes) {
      const p = applyOverrides(palettes[scheme], scheme, "#f9ca24");
      expect(p.onAccent).toBe("#111111");
    }
  });

  it("the default indigo keeps white ink on its fills", () => {
    expect(palettes.dark.onAccent).toBe("#ffffff");
    expect(palettes.light.onAccent).toBe("#ffffff");
  });

  it.each(
    schemes.flatMap((scheme) =>
      accents.flatMap((accent) =>
        [false, true].map((oled) => [scheme, accent, oled] as const),
      ),
    ),
  )(
    "%s / accent %s / oled %s → AA-legible accent text + ink",
    (scheme, accent, oled) => {
      const p = applyOverrides(palettes[scheme], scheme, accent, oled);
      for (const surface of [p.bg, p.card, p.bgElevated]) {
        expect(contrastRatio(p.accentText, surface)).toBeGreaterThanOrEqual(
          4.5,
        );
      }
      // Ink on the fill: AA, or the best achievable of white / near-black.
      const ink = contrastRatio(p.onAccent, p.accentActive);
      const best = Math.max(
        contrastRatio("#ffffff", p.accentActive),
        contrastRatio("#111111", p.accentActive),
      );
      expect(ink).toBeGreaterThanOrEqual(Math.min(4.5, best));
    },
  );

  it("success / warning tokens clear AA on their surfaces", () => {
    for (const scheme of schemes) {
      const p = palettes[scheme];
      for (const surface of [p.bg, p.card]) {
        expect(contrastRatio(p.success, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.warning, surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("scrim mirrors the legacy overlay token", () => {
    expect(palettes.dark.scrim).toBe(palettes.dark.overlay);
    expect(palettes.light.scrim).toBe(palettes.light.overlay);
  });
});

describe("scales", () => {
  it("exposes the new spacing/radius/icon/type tokens", () => {
    expect(spacing.xxs).toBe(2);
    expect(radius.sheet).toBe(20);
    expect(iconSize).toEqual({ xs: 14, sm: 16, md: 20, lg: 24 });
    expect(hit).toBe(44);
    expect(type.caption.textTransform).toBe("uppercase");
    expect(type.micro.fontSize).toBe(10);
    // Every type variant has an entry in the Dynamic Type cap map.
    expect(Object.keys(maxFontScale).sort()).toEqual(Object.keys(type).sort());
    expect(maxFontScale.micro).toBe(1.2);
    expect(maxFontScale.body).toBeUndefined();
  });
});

describe("singleLineInputType", () => {
  it("drops lineHeight and keeps the rest of the variant", () => {
    const s = singleLineInputType(type.body);
    expect(s).toEqual({ fontSize: 15, fontWeight: "400" });
    expect("lineHeight" in s).toBe(false);
    // The shared scale itself is untouched.
    expect(type.body.lineHeight).toBe(21);
  });
});

describe("vote/source text tokens (A13)", () => {
  it("clear 4.5:1 on every content surface in both schemes", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readableText } = require("../theme") as typeof import("../theme");
    for (const p of [palettes.light, palettes.dark]) {
      for (const k of [
        "upvoteText",
        "downvoteText",
        "redditText",
        "lemmyText",
        "hnText",
      ] as const) {
        for (const s of [p.bg, p.card, p.bgElevated, p.cardPressed]) {
          expect(contrastRatio(p[k], s)).toBeGreaterThanOrEqual(4.5);
        }
      }
      // An arbitrary server colour (a pale flair) becomes legible text.
      const flair = readableText("#ffd635", p);
      expect(contrastRatio(flair, p.bg)).toBeGreaterThanOrEqual(4.5);
      expect(readableText("not-a-colour", p)).toBe(p.text);
    }
    // Dark mode already passed: unchanged.
    expect(palettes.dark.upvoteText).toBe(palettes.dark.upvote);
  });
});

describe("text over photos", () => {
  // The worst backdrop there is, and a common one: a white screenshot.
  const over = (fg: number, bg: number, a: number) =>
    Math.round(fg * a + bg * (1 - a));
  const hex = (v: number) => `#${v.toString(16).padStart(2, "0").repeat(3)}`;

  it.each(["light", "dark"] as const)(
    "%s: onMedia on mediaScrim stays readable over white",
    (scheme) => {
      const { mediaScrim, onMedia } = palettes[scheme];
      const alpha = Number(/^rgba\(0,0,0,([\d.]+)\)$/.exec(mediaScrim)![1]);
      const backing = over(0, 255, alpha);
      expect(contrastRatio(onMedia, hex(backing))).toBeGreaterThanOrEqual(4.5);
      // The Reel's author line is drawn at 85% ink.
      expect(
        contrastRatio(hex(over(255, backing, 0.85)), hex(backing)),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );
});

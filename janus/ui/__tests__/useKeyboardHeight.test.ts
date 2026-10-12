/**
 * Keyboard overlap (wave-2 review, iPad): a floating / undocked keyboard
 * covers nothing at the bottom edge, so composers must not lift by its height.
 */
import type { KeyboardEvent } from "react-native";
import { heightOf } from "../useKeyboardHeight";

const evt = (screenY: number, height: number) =>
  ({
    endCoordinates: { screenX: 0, screenY, width: 400, height },
  }) as unknown as KeyboardEvent;

describe("heightOf", () => {
  const H = 1000;
  it("a docked keyboard covers its height", () => {
    expect(heightOf(evt(H - 300, 300), H, H)).toBe(300);
  });
  it("a floating iPad keyboard mid-screen covers nothing", () => {
    expect(heightOf(evt(400, 250), H, H)).toBe(0);
  });
  it("a keyboard leaving off-screen covers nothing", () => {
    expect(heightOf(evt(H, 300), H, H)).toBe(0);
  });
  it("only the part inside the window counts", () => {
    // A window shorter than the screen (Stage Manager), top-aligned.
    expect(heightOf(evt(1200 - 300, 300), H, 1200)).toBe(100);
  });
  it("no event / no height → 0", () => {
    expect(heightOf(undefined, H, H)).toBe(0);
    expect(heightOf(evt(H, 0), H, H)).toBe(0);
  });

  describe("I11: Stage Manager windows (screen ≠ window coordinates)", () => {
    const SCREEN = 1024;
    it("a floating keyboard below a short window's bottom is still floating", () => {
      // 700pt window; the floating keyboard spans 600–900 in screen points.
      expect(heightOf(evt(600, 300), 700, SCREEN)).toBe(0);
    });
    it("a docked keyboard reaches the screen's bottom edge, whatever the window", () => {
      expect(heightOf(evt(SCREEN - 400, 400), 900, SCREEN)).toBe(276);
    });
    it("maps through the window's top edge when it's known", () => {
      // A 700pt window at y=200 (bottom 900) over a 400pt docked keyboard.
      expect(heightOf(evt(SCREEN - 400, 400), 700, SCREEN, 200)).toBe(276);
      // A window entirely above the keyboard: nothing covered.
      expect(heightOf(evt(SCREEN - 300, 300), 600, SCREEN, 50)).toBe(0);
    });
  });
});

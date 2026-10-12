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
    expect(heightOf(evt(H - 300, 300), H)).toBe(300);
  });
  it("a floating iPad keyboard mid-screen covers nothing", () => {
    expect(heightOf(evt(400, 250), H)).toBe(0);
  });
  it("a keyboard leaving off-screen covers nothing", () => {
    expect(heightOf(evt(H, 300), H)).toBe(0);
  });
  it("only the part inside the window counts", () => {
    expect(heightOf(evt(H - 100, 300), H)).toBe(100);
  });
  it("no event / no height → 0", () => {
    expect(heightOf(undefined, H)).toBe(0);
    expect(heightOf(evt(H, 0), H)).toBe(0);
  });
});

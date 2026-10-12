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

describe("useKeyboardFloating (review-wave34: DM inset under a floating keyboard)", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { renderHook, act } = require("@testing-library/react-native");
  const { Keyboard, Dimensions } = require("react-native");
  const { useKeyboardFloating } = require("../useKeyboardHeight");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const H = Dimensions.get("screen").height;

  afterEach(() => jest.restoreAllMocks());

  it("tracks docked vs floating from the frame events", () => {
    const handlers: Record<string, (e?: unknown) => void> = {};
    jest
      .spyOn(Keyboard, "addListener")
      .mockImplementation((name: unknown, fn: unknown) => {
        handlers[name as string] = fn as (e?: unknown) => void;
        return { remove: () => {} } as never;
      });
    const { result } = renderHook(() => useKeyboardFloating());
    expect(result.current).toBe(false);
    act(() => handlers.keyboardWillChangeFrame(evt(H / 3, 250)));
    expect(result.current).toBe(true);
    act(() => handlers.keyboardWillChangeFrame(evt(H - 300, 300)));
    expect(result.current).toBe(false);
    act(() => handlers.keyboardWillChangeFrame(evt(H / 3, 250)));
    act(() => handlers.keyboardWillHide());
    expect(result.current).toBe(false);
  });

  it("is seeded from a floating keyboard that's already up at mount", () => {
    jest.spyOn(Keyboard, "isVisible").mockReturnValue(true);
    jest
      .spyOn(Keyboard, "metrics")
      .mockReturnValue({ screenX: 0, screenY: H / 3, width: 400, height: 250 });
    const { result } = renderHook(() => useKeyboardFloating());
    expect(result.current).toBe(true);
  });
});

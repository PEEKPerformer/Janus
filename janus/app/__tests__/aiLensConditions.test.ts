import { AppState } from "react-native";

import {
  aiLensFastPath,
  pauseLabel,
  readConditions,
  subscribeConditions,
  throttleFor,
  type DeviceConditions,
} from "../aiLensConditions";

const mockNative: {
  lowPower?: boolean;
  thermal?: string;
  emit?: (e: object) => void;
  present: boolean;
} = { present: true };

jest.mock("../coremlEngine", () => ({
  nativeConditions: () =>
    mockNative.present
      ? {
          isLowPowerMode: () => !!mockNative.lowPower,
          thermalState: () => mockNative.thermal ?? "nominal",
          subscribe: (fn: (e: object) => void) => {
            mockNative.emit = fn;
            return () => (mockNative.emit = undefined);
          },
        }
      : {},
}));

const calm: DeviceConditions = {
  lowPower: false,
  thermal: "nominal",
  active: true,
};

describe("throttleFor (the guardrail table)", () => {
  it("Neural Engine, calm phone: everything runs back-to-back", () => {
    for (const p of [1, 2, 3] as const)
      expect(throttleFor(p, calm, true)).toEqual({ pause: null, paceMs: 0 });
  });

  it("CPU engines keep their breathers (auto 250 ms, prefetch 800 ms)", () => {
    expect(throttleFor(1, calm, false).paceMs).toBe(250);
    expect(throttleFor(2, calm, false).paceMs).toBe(800);
    expect(throttleFor(3, calm, false).paceMs).toBe(800);
  });

  it("a tap is never held, whatever the conditions", () => {
    const worst: DeviceConditions = {
      lowPower: true,
      thermal: "critical",
      active: false,
    };
    expect(throttleFor(0, worst, true)).toEqual({ pause: null, paceMs: 0 });
  });

  it("backgrounded: every unasked-for tier holds", () => {
    const bg = { ...calm, active: false };
    for (const p of [1, 2, 3] as const)
      expect(throttleFor(p, bg, true).pause).toBe("background");
  });

  it("Low Power Mode: speculative work holds, the open thread slows", () => {
    const lp = { ...calm, lowPower: true };
    expect(throttleFor(2, lp, true).pause).toBe("lowPower");
    expect(throttleFor(3, lp, true).pause).toBe("lowPower");
    expect(throttleFor(1, lp, true)).toEqual({ pause: null, paceMs: 250 });
  });

  it("thermal: fair breathes, serious keeps only the thread, critical holds", () => {
    expect(throttleFor(2, { ...calm, thermal: "fair" }, true).paceMs).toBe(60);
    expect(throttleFor(1, { ...calm, thermal: "fair" }, true).paceMs).toBe(0);
    const serious = { ...calm, thermal: "serious" as const };
    expect(throttleFor(2, serious, true).pause).toBe("thermal");
    expect(throttleFor(1, serious, true)).toEqual({ pause: null, paceMs: 500 });
    const critical = { ...calm, thermal: "critical" as const };
    expect(throttleFor(1, critical, true).pause).toBe("thermal");
  });

  it("pause reasons read as status copy", () => {
    expect(pauseLabel("lowPower")).toBe("Paused: Low Power Mode");
    expect(pauseLabel("thermal")).toMatch(/hot/);
    expect(pauseLabel("background")).toMatch(/background/);
  });

  it("fast path = Core ML on the Neural Engine only", () => {
    expect(aiLensFastPath("Neural Engine")).toBe(true);
    expect(aiLensFastPath("XNNPACK")).toBe(false);
    expect(aiLensFastPath(null)).toBe(false);
  });
});

describe("live conditions", () => {
  beforeEach(() => {
    mockNative.present = true;
    mockNative.lowPower = false;
    mockNative.thermal = "nominal";
  });

  it("reads Low Power + thermal from the native module", () => {
    mockNative.lowPower = true;
    mockNative.thermal = "serious";
    expect(readConditions()).toMatchObject({
      lowPower: true,
      thermal: "serious",
    });
  });

  it("an older build without the functions reads as calm", () => {
    mockNative.present = false;
    expect(readConditions()).toMatchObject({
      lowPower: false,
      thermal: "unknown",
    });
  });

  it("junk thermal strings fall back to unknown", () => {
    mockNative.thermal = "molten";
    expect(readConditions().thermal).toBe("unknown");
  });

  it("app state: background holds, foreground resumes", () => {
    const state = AppState as unknown as { currentState: string };
    const original = state.currentState;
    try {
      state.currentState = "background";
      expect(readConditions().active).toBe(false);
      state.currentState = "active";
      expect(readConditions().active).toBe(true);
    } finally {
      state.currentState = original;
    }
  });

  it("fans native + AppState change events out, and unsubscribes when idle", () => {
    let appListener: ((s: string) => void) | null = null;
    const remove = jest.fn();
    const add = jest.spyOn(AppState, "addEventListener").mockImplementation(((
      _: string,
      fn: (s: string) => void,
    ) => {
      appListener = fn;
      return { remove };
    }) as never);
    const fired: number[] = [];
    const off = subscribeConditions(() => fired.push(1));
    mockNative.emit?.({ lowPowerMode: true });
    appListener!("background");
    expect(fired).toHaveLength(2);
    off();
    expect(remove).toHaveBeenCalled();
    expect(mockNative.emit).toBeUndefined();
    add.mockRestore();
  });
});

import {
  held,
  playHaptic,
  setHapticsEnabled,
  hapticsAllowed,
} from "../haptics";
import * as Haptics from "expo-haptics";

jest.mock("expo-haptics", () => ({
  selectionAsync: jest.fn(async () => {}),
  impactAsync: jest.fn(async () => {}),
  notificationAsync: jest.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
  NotificationFeedbackType: { Success: "success", Warning: "warning" },
}));

const h = Haptics as jest.Mocked<typeof Haptics>;

afterEach(() => {
  jest.clearAllMocks();
  setHapticsEnabled(true);
});

describe("playHaptic", () => {
  it("routes each tier to the right Taptic call", () => {
    playHaptic("selection");
    expect(h.selectionAsync).toHaveBeenCalledTimes(1);

    playHaptic("light");
    expect(h.impactAsync).toHaveBeenCalledWith("light");
    playHaptic("medium");
    expect(h.impactAsync).toHaveBeenCalledWith("medium");

    playHaptic("success");
    expect(h.notificationAsync).toHaveBeenCalledWith("success");
  });

  it("stays silent when haptics are disabled (the user setting)", () => {
    playHaptic("medium", false);
    expect(h.impactAsync).not.toHaveBeenCalled();
  });

  it("swallows a throwing native module — a gesture must never reject", () => {
    h.impactAsync.mockImplementationOnce(() => {
      throw new Error("haptics unavailable");
    });
    expect(() => playHaptic("light")).not.toThrow();
  });

  it("the global gate (Settings → Haptics off) silences every call", () => {
    setHapticsEnabled(false);
    expect(hapticsAllowed()).toBe(false);
    playHaptic("selection");
    playHaptic("medium");
    playHaptic("success");
    expect(h.selectionAsync).not.toHaveBeenCalled();
    expect(h.impactAsync).not.toHaveBeenCalled();
    expect(h.notificationAsync).not.toHaveBeenCalled();

    setHapticsEnabled(true);
    playHaptic("selection");
    expect(h.selectionAsync).toHaveBeenCalledTimes(1);
  });
});

describe("held", () => {
  it("ticks as the long press takes, then does it", () => {
    const open = jest.fn();
    held(open)("a", 2);
    expect(h.impactAsync).toHaveBeenCalledWith("medium");
    expect(open).toHaveBeenCalledWith("a", 2);
  });

  it("is nothing when there's nothing to do", () => {
    expect(held(undefined)).toBeUndefined();
  });
});

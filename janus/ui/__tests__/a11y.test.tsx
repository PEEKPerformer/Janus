import React, { useRef } from "react";
import { AccessibilityInfo, View } from "react-native";
import { act, render } from "@testing-library/react-native";
import {
  announce,
  focusOn,
  useAnnounce,
  useFocusWhen,
  useScreenReader,
  __setScreenReader,
} from "../a11y";
import { settle } from "./testUtils";

beforeEach(() => jest.clearAllMocks());

const spoken = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

describe("announce", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("posts queued announcements and drops empty ones", () => {
    announce("Saved");
    announce("");
    announce(null);
    expect(spoken()).toEqual(["Saved"]);
    expect(
      AccessibilityInfo.announceForAccessibilityWithOptions,
    ).toHaveBeenLastCalledWith("Saved", { queue: true });
  });

  it("dedupes the same message in a short window", () => {
    announce("3 results");
    announce("3 results");
    expect(spoken()).toEqual(["3 results"]);
    jest.advanceTimersByTime(1000);
    announce("3 results");
    expect(spoken()).toEqual(["3 results", "3 results"]);
  });

  it("delays and cancels", () => {
    const cancel = announce("Later", { delayMs: 500 });
    cancel();
    announce("Kept", { delayMs: 500 });
    jest.advanceTimersByTime(600);
    expect(spoken()).toEqual(["Kept"]);
  });
});

describe("useAnnounce", () => {
  function Probe({ msg, delayMs }: { msg: string | null; delayMs?: number }) {
    useAnnounce(msg, { delayMs });
    return null;
  }

  it("speaks on change, re-speaks after a gap, not on re-render", () => {
    const r = render(<Probe msg="Wrong password" />);
    r.rerender(<Probe msg="Wrong password" />);
    expect(spoken()).toEqual(["Wrong password"]);
    r.rerender(<Probe msg={null} />);
    // dedupe window would also drop it; move past it
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    r.rerender(<Probe msg="Wrong password" />);
    expect(spoken()).toEqual(["Wrong password", "Wrong password"]);
    jest.restoreAllMocks();
  });

  it("debounces with delayMs", () => {
    jest.useFakeTimers();
    const r = render(<Probe msg="1 of 3" delayMs={600} />);
    r.rerender(<Probe msg="2 of 3" delayMs={600} />);
    act(() => jest.advanceTimersByTime(700));
    expect(spoken()).toEqual(["2 of 3"]);
    jest.useRealTimers();
  });
});

describe("useScreenReader", () => {
  it("tracks the shared state", async () => {
    let seen = false;
    function Probe() {
      seen = useScreenReader();
      return null;
    }
    render(<Probe />);
    expect(seen).toBe(false);
    act(() => __setScreenReader(true));
    expect(seen).toBe(true);
    await settle();
  });
});

describe("focusOn / useFocusWhen", () => {
  it("sends a focus event to the ref after the delay", () => {
    jest.useFakeTimers();
    function Probe({ on }: { on: boolean }) {
      const ref = useRef<View>(null);
      useFocusWhen(ref, on, 100);
      return <View ref={ref} testID="target" />;
    }
    const r = render(<Probe on={false} />);
    expect(AccessibilityInfo.sendAccessibilityEvent).not.toHaveBeenCalled();
    r.rerender(<Probe on />);
    act(() => jest.advanceTimersByTime(150));
    expect(AccessibilityInfo.sendAccessibilityEvent).toHaveBeenCalledWith(
      expect.anything(),
      "focus",
    );
    jest.useRealTimers();
  });

  it("ignores an empty ref", () => {
    focusOn({ current: null }, 0);
    expect(AccessibilityInfo.sendAccessibilityEvent).not.toHaveBeenCalled();
  });
});

describe("a11yActionProps", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { a11yActionProps } = require("../a11y") as typeof import("../a11y");
  it("names native actions by their labels and dispatches internal names", () => {
    const got: string[] = [];
    const p = a11yActionProps(
      [
        { name: "upvote", label: "Upvote" },
        { name: "openCommunity", label: "Open c/linux" },
        { name: "activate" },
        { name: "increment", label: "Increase" },
      ],
      (n) => got.push(n),
    );
    expect(p.accessibilityActions).toEqual([
      { name: "Upvote", label: "Upvote" },
      { name: "Open c/linux", label: "Open c/linux" },
      { name: "Activate", label: "Activate" },
      { name: "Increase", label: "Increase" },
    ]);
    const fire = (actionName: string) =>
      p.onAccessibilityAction?.({ nativeEvent: { actionName } } as never);
    fire("Open c/linux"); // what iOS sends
    fire("upvote"); // what a test may send
    fire("increment");
    fire("unknown");
    expect(got).toEqual(["openCommunity", "upvote", "increment"]);
  });
  it("returns no props for an empty list", () => {
    expect(a11yActionProps([], () => {})).toEqual({});
  });

  it("keeps same-label actions reachable by numbering them (review-wave34 #4)", () => {
    const got: string[] = [];
    const p = a11yActionProps(
      [
        { name: "link0", label: "Open link: github.com" },
        { name: "link1", label: "Open link: here" },
        { name: "link2", label: "Open link: github.com" },
        { name: "link3", label: "Open link: here" },
      ],
      (n) => got.push(n),
    );
    expect(p.accessibilityActions!.map((a) => a.name)).toEqual([
      "Open link: github.com",
      "Open link: here",
      "Open link: github.com 2",
      "Open link: here 2",
    ]);
    for (const a of p.accessibilityActions!)
      p.onAccessibilityAction!({
        nativeEvent: { actionName: a.name },
      } as never);
    expect(got).toEqual(["link0", "link1", "link2", "link3"]);
    // The internal names still dispatch (UIKit standard actions, tests).
    p.onAccessibilityAction!({ nativeEvent: { actionName: "link2" } } as never);
    expect(got[got.length - 1]).toBe("link2");
  });
});

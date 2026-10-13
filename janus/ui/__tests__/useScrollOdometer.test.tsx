import React from "react";
import { act, render } from "@testing-library/react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import type { ViewToken } from "@shopify/flash-list";

import {
  ODOMETER_THROTTLE_MS,
  scrollDelta,
  useScrollOdometer,
  useViewableCounter,
} from "../useScrollOdometer";
import { getUsageStats, setUsageTracking } from "../../app/usageStats";

const ev = (y: number, x = 0, h = 800) =>
  ({
    nativeEvent: {
      contentOffset: { x, y },
      layoutMeasurement: { height: h, width: 390 },
    },
  }) as unknown as NativeSyntheticEvent<NativeScrollEvent>;

describe("scrollDelta", () => {
  it("is the absolute distance either way", () => {
    expect(scrollDelta({ x: 0, y: 100 }, { x: 0, y: 400 })).toBe(300);
    expect(scrollDelta({ x: 0, y: 400 }, { x: 0, y: 100 })).toBe(300);
    expect(scrollDelta({ x: 0, y: 0 }, { x: 300, y: 400 })).toBe(500);
  });

  it("clamps programmatic jumps to four viewports (min 2000pt)", () => {
    expect(scrollDelta({ x: 0, y: 50_000 }, { x: 0, y: 0 }, 800)).toBe(3200);
    expect(scrollDelta({ x: 0, y: 50_000 }, { x: 0, y: 0 }, 100)).toBe(2000);
    expect(scrollDelta({ x: 0, y: 0 }, { x: 0, y: NaN }, 800)).toBe(0);
  });
});

type Odo = ReturnType<typeof useScrollOdometer>;

function Probe({
  onReady,
  compose,
}: {
  onReady: (o: Odo) => void;
  compose?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}) {
  onReady(useScrollOdometer("feed", compose));
  return null;
}

describe("useScrollOdometer", () => {
  it("sums |Δ| after the first event (which is only a baseline)", () => {
    let odo!: Odo;
    render(<Probe onReady={(o) => (odo = o)} />);
    expect(odo.scrollEventThrottle).toBe(ODOMETER_THROTTLE_MS);
    act(() => {
      odo.onScroll(ev(5000)); // a restored position: not distance
      odo.onScroll(ev(5300));
      odo.onScroll(ev(5100));
      odo.onScroll(ev(5100));
    });
    const s = getUsageStats();
    expect(s.scrollPoints).toBe(500);
    expect(s.scrollBySurface).toEqual({ feed: 500 });
  });

  it("runs the list's own onScroll first, with the same event", () => {
    const seen: number[] = [];
    let odo!: Odo;
    render(
      <Probe
        onReady={(o) => (odo = o)}
        compose={(e) => seen.push(e.nativeEvent.contentOffset.y)}
      />,
    );
    act(() => {
      odo.onScroll(ev(10));
      odo.onScroll(ev(70));
    });
    expect(seen).toEqual([10, 70]);
    expect(getUsageStats().scrollPoints).toBe(60);
  });

  it("keeps a stable handler across renders", () => {
    const handlers: Odo["onScroll"][] = [];
    const { rerender } = render(
      <Probe onReady={(o) => handlers.push(o.onScroll)} />,
    );
    rerender(<Probe onReady={(o) => handlers.push(o.onScroll)} />);
    expect(handlers[0]).toBe(handlers[1]);
  });

  it("counts nothing while tracking is off (the list still scrolls)", () => {
    setUsageTracking(false);
    const compose = jest.fn();
    let odo!: Odo;
    render(<Probe onReady={(o) => (odo = o)} compose={compose} />);
    act(() => {
      odo.onScroll(ev(0));
      odo.onScroll(ev(900));
    });
    expect(compose).toHaveBeenCalledTimes(2);
    expect(getUsageStats().scrollPoints).toBe(0);
  });
});

describe("useViewableCounter", () => {
  type Item = { id: string; skip?: boolean };
  const tok = (item: Item, isViewable = true) =>
    ({
      item,
      isViewable,
      index: 0,
      key: item.id,
    }) as unknown as ViewToken<Item>;

  it("reports each distinct item once per mount, skipping null keys", () => {
    const onNew = jest.fn();
    let count!: (v: ViewToken<Item>[]) => void;
    function P() {
      count = useViewableCounter<Item>((i) => (i.skip ? null : i.id), onNew);
      return null;
    }
    render(<P />);
    count([tok({ id: "a" }), tok({ id: "b" })]);
    count([tok({ id: "b" }), tok({ id: "c" }), tok({ id: "x", skip: true })]);
    count([tok({ id: "d" }, false)]);
    expect(onNew.mock.calls.map((c) => c[0].id)).toEqual(["a", "b", "c"]);
  });
});

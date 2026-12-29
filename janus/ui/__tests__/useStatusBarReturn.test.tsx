import React from "react";
import { ScrollView } from "react-native";
import { act, render, renderHook, screen } from "@testing-library/react-native";

import { useStatusBarReturn } from "../useStatusBarReturn";
import { __setReduceMotion } from "../motion";
import { FlairChips, SeriesChips } from "../screens/feed/FeedChips";

const CONTENT = 20_000;
const ev = (y: number, target?: number, height = CONTENT) =>
  ({
    nativeEvent: {
      contentOffset: { x: 0, y },
      targetContentOffset:
        target === undefined ? undefined : { x: 0, y: target },
      contentSize: { width: 390, height },
      layoutMeasurement: { width: 390, height: 800 },
    },
  }) as any;

function setup() {
  let header = 0;
  const scrollToOffset = jest.fn();
  const ref = {
    current: { scrollToOffset, getFirstItemOffset: () => header },
  };
  const hook = renderHook(
    ({ listKey }: { listKey: number }) => useStatusBarReturn(ref, listKey),
    { initialProps: { listKey: 1 } },
  );
  const h = () => hook.result.current;
  return {
    h,
    scrollToOffset,
    setHeader: (n: number) => (header = n),
    newList: () => hook.rerender({ listKey: 2 }),
    /** The reader scrolls to `y` and lets go. */
    readTo: (y: number) => {
      h().onScrollBeginDrag();
      h().onScrollEndDrag(ev(y));
      h().onMomentumScrollEnd(ev(y));
    },
    /** A status-bar tap UIKit saw through to the top, and our parking. */
    tap: () => {
      h().onScrollToTop(ev(0));
      const last = scrollToOffset.mock.lastCall?.[0];
      if (last && !last.animated) h().onMomentumScrollEnd(ev(last.offset));
    },
  };
}

describe("useStatusBarReturn", () => {
  it("one tap goes up, the next goes back, and round again", () => {
    const l = setup();
    l.readTo(5000);
    l.tap();
    // Parked a point below the top, or UIKit would ignore the next tap.
    expect(l.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 1,
      animated: false,
    });
    l.tap();
    expect(l.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 5000,
      animated: true,
    });
    l.h().onMomentumScrollEnd(ev(5000));
    l.tap();
    l.tap();
    expect(l.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 5000,
      animated: true,
    });
  });

  it("scrolling yourself, or a new list, forgets the way back", () => {
    const l = setup();
    l.readTo(5000);
    l.tap();
    l.h().onScrollBeginDrag();
    l.h().onScrollEndDrag(ev(1));
    l.h().onMomentumScrollEnd(ev(1));
    l.scrollToOffset.mockClear();
    l.tap();
    expect(l.scrollToOffset).not.toHaveBeenCalled();

    l.readTo(5000);
    l.tap();
    l.newList();
    l.scrollToOffset.mockClear();
    l.tap();
    expect(l.scrollToOffset).not.toHaveBeenCalled();
  });

  it("a tap in mid-fling returns to where the fling was going", () => {
    const l = setup();
    l.h().onScrollBeginDrag();
    l.h().onScrollEndDrag(ev(3000, 4200));
    l.tap();
    l.tap();
    expect(l.scrollToOffset.mock.lastCall![0].offset).toBe(4200);
  });

  it("a second tap before the top is reached turns round, once", () => {
    const l = setup();
    l.readTo(5000);
    l.h().onScrollToTop(ev(2600));
    expect(l.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 5000,
      animated: true,
    });
    l.h().onScrollToTop(ev(2600)); // UIKit, interrupted by our scroll
    expect(l.scrollToOffset).toHaveBeenCalledTimes(1);
  });

  it("follows the posts when the header grew, and never passes the end", () => {
    const l = setup();
    l.setHeader(40);
    l.readTo(5000);
    l.tap();
    l.setHeader(160); // a card that waited for the top came in
    l.h().onScrollToTop(ev(0));
    expect(l.scrollToOffset.mock.lastCall![0].offset).toBe(5120);

    l.h().onMomentumScrollEnd(ev(5120));
    l.tap();
    l.h().onScrollToTop(ev(0, undefined, 3000)); // a filter shortened it
    expect(l.scrollToOffset.mock.lastCall![0].offset).toBe(2200);
  });

  it("jumps instead of gliding under Reduce Motion", () => {
    act(() => __setReduceMotion(true));
    const l = setup();
    l.readTo(5000);
    l.h().onScrollToTop(ev(0));
    l.h().onScrollToTop(ev(0));
    expect(l.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 5000,
      animated: false,
    });
  });
});

it("the chip rows leave the status-bar tap to the list", () => {
  render(
    <>
      <FlairChips
        chips={[{ text: "News", count: 2 }]}
        active={null}
        onSelect={() => {}}
      />
      <SeriesChips
        series={[{ id: "s", label: "Daily thread" } as any]}
        openingId={null}
        onOpen={() => {}}
      />
    </>,
  );
  const rows = screen.UNSAFE_getAllByType(ScrollView);
  expect(rows).toHaveLength(2);
  for (const r of rows) expect(r.props.scrollsToTop).toBe(false);
});

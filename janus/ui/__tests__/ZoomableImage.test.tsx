import React from "react";
import { StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { ZoomableImage } from "../components/ZoomableImage";
import { rememberImageAspect } from "../imageAspectCache";

// Reanimated + gesture-handler are mocked in jest.setup: springs land at once.
// The first block is a render smoke test, "gestures" below checks where they
// land, and how it feels on the way is for a device.
function FakeBackdrop({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

describe("ZoomableImage", () => {
  it("renders an image page without crashing", () => {
    // useSharedValue is mocked to a plain { value } ref, fine to fabricate.
    const backdrop = { value: 1 } as any;
    const tree = render(
      <FakeBackdrop>
        <ZoomableImage
          uri="https://example.com/a.jpg"
          backdrop={backdrop}
          onRequestClose={() => {}}
        />
      </FakeBackdrop>,
    );
    // A14: a plain image element for VoiceOver (no gesture hint, which is
    // wrong under VoiceOver); the viewer supplies alt text / "Image i of n".
    expect(tree.getByRole("image", { name: "Image" })).toBeTruthy();
  });

  it("accepts a low-res placeholder uri", () => {
    const backdrop = { value: 1 } as any;
    const tree = render(
      <ZoomableImage
        uri="https://example.com/full.jpg"
        placeholder="https://example.com/thumb.jpg"
        backdrop={backdrop}
        onRequestClose={() => {}}
        onZoomChange={() => {}}
      />,
    );
    // A14: a plain image element for VoiceOver (no gesture hint, which is
    // wrong under VoiceOver); the viewer supplies alt text / "Image i of n".
    expect(tree.getByRole("image", { name: "Image" })).toBeTruthy();
  });
  it("zoom-only mode (the Reel): no swipe-to-close, custom label", () => {
    const tree = render(
      <ZoomableImage
        uri="https://example.com/full.jpg"
        dismissible={false}
        width={300}
        height={600}
        accessibilityLabel="Cat, image 1 of 2. Double-tap to zoom."
      />,
    );
    expect(
      tree.getByLabelText("Cat, image 1 of 2. Double-tap to zoom."),
    ).toBeTruthy();
  });
  it("reports zoom-out when it unmounts while zoomed (re-blurred in the Reel)", () => {
    const onZoomChange = jest.fn();
    const tree = render(
      <ZoomableImage
        uri="https://example.com/full.jpg"
        dismissible={false}
        onZoomChange={onZoomChange}
      />,
    );
    act(() =>
      fireGestureHandler(getByGestureTestId("zoom-double-tap"), [
        { state: State.BEGAN },
        { state: State.ACTIVE },
        { state: State.END },
      ]),
    );
    expect(onZoomChange).toHaveBeenLastCalledWith(true);
    tree.unmount();
    // Otherwise the host's scrollEnabled={!zoomed} pagers stay disabled.
    expect(onZoomChange).toHaveBeenLastCalledWith(false);
  });

  it("no spurious report when unmounted at 1x", () => {
    const onZoomChange = jest.fn();
    const tree = render(
      <ZoomableImage
        uri="https://example.com/full.jpg"
        onZoomChange={onZoomChange}
      />,
    );
    tree.unmount();
    expect(onZoomChange).not.toHaveBeenCalled();
  });

  it("claims zoom when a pinch starts (not only when it ends)", () => {
    const onZoomChange = jest.fn();
    render(
      <ZoomableImage
        uri="https://example.com/full.jpg"
        dismissible={false}
        onZoomChange={onZoomChange}
      />,
    );
    // Pinch in, then back out to 1x before lifting: the pagers are locked for
    // the whole pinch and unlocked again when it ends at 1x.
    act(() =>
      fireGestureHandler(getByGestureTestId("zoom-pinch"), [
        { state: State.BEGAN, scale: 1 },
        { state: State.ACTIVE, scale: 1.4 },
        { state: State.ACTIVE, scale: 1 },
        { state: State.END, scale: 1 },
      ]),
    );
    expect(onZoomChange.mock.calls).toEqual([[true], [false]]);
  });
});

describe("ZoomableImage gestures", () => {
  // The shared mock's values are per render and its styles empty; these need
  // both to be real. Springs still land at once.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react-native-reanimated");
  let decay: jest.SpyInstance;
  beforeEach(() => {
    jest
      .spyOn(R, "useSharedValue")
      .mockImplementation((v) => React.useRef({ value: v }).current);
    jest.spyOn(R, "useAnimatedStyle").mockImplementation((fn: any) => fn());
    decay = jest.spyOn(R, "withDecay");
  });
  afterEach(() => jest.restoreAllMocks());

  const URI = "https://example.com/pic.jpg";
  const W = 400;
  const H = 800;

  /** A page of 400×800 showing a picture of that many pixels. */
  function page(px: [number, number], props: object = {}) {
    rememberImageAspect(URI, ...px);
    const el = () => (
      <ZoomableImage uri={URI} width={W} height={H} {...props} />
    );
    const view = render(el());
    /** The picture's transform, after a render picks it up. */
    const at = () => {
      view.rerender(el());
      const { transform } = StyleSheet.flatten(
        screen.getByTestId("zoomable-content").props.style,
      ) as { transform: Record<string, number>[] };
      const [x, y, s] = transform.map((o) => Object.values(o)[0]);
      return { x, y, s };
    };
    return { at };
  }
  const fire = (id: string, events: object[]) =>
    act(() => fireGestureHandler(getByGestureTestId(id), events));
  const doubleTap = (x: number, y: number) =>
    fire("zoom-double-tap", [{ x, y }]);
  /** Fingers' midpoint and spread through a pinch. */
  const pinch = (...moves: [x: number, y: number, scale: number][]) =>
    fire("zoom-pinch", [
      { state: State.BEGAN, focalX: moves[0][0], focalY: moves[0][1] },
      ...moves.map(([focalX, focalY, scale]) => ({
        state: State.ACTIVE,
        focalX,
        focalY,
        scale,
      })),
      {
        state: State.END,
        focalX: moves[moves.length - 1][0],
        focalY: moves[moves.length - 1][1],
        scale: moves[moves.length - 1][2],
      },
    ]);
  const pan = (
    x: number,
    y: number,
    v: { velocityX?: number; velocityY?: number } = {},
  ) => {
    const still = { velocityX: 0, velocityY: 0 };
    fire("zoom-pan", [
      { state: State.BEGAN, translationX: 0, translationY: 0, ...still },
      { state: State.ACTIVE, translationX: 0, translationY: 0, ...still },
      { state: State.ACTIVE, translationX: x, translationY: y, ...still },
      {
        state: State.END,
        translationX: x,
        translationY: y,
        ...still,
        ...v,
      },
    ]);
  };

  it("double-tap zooms in on the spot that was tapped", () => {
    const { at } = page([1000, 2000]);
    doubleTap(100, 200);
    // (100, 200) is 100 left of and 200 above the centre. At 2.5× that point
    // of the picture has to be moved back by 1.5× as much.
    expect(at()).toEqual({ x: 150, y: 300, s: 2.5 });
    doubleTap(100, 200);
    expect(at()).toEqual({ x: 0, y: 0, s: 1 });
  });

  it("never past the picture's own edge, even near a corner", () => {
    // 2:1 fits as 400×200: at 2.5× it's 500 tall, still shorter than the page.
    const { at } = page([2000, 1000]);
    doubleTap(0, 300);
    expect(at()).toEqual({ x: 300, y: 0, s: 2.5 });
  });

  it("a long screenshot zooms to the page's full width", () => {
    // 1:10 fits as 80×800.
    const { at } = page([1000, 10000]);
    doubleTap(200, 400);
    expect(at().s).toBe(5);
    pinch([200, 400, 1], [200, 400, 1.8]);
    expect(at().s).toBe(9);
  });

  it("pinching keeps what's under the fingers there, and follows them", () => {
    const { at } = page([1000, 2000]);
    pinch([300, 400, 1], [300, 400, 2]);
    expect(at()).toEqual({ x: -100, y: 0, s: 2 });
    // The next one starts from there; the midpoint moving 30pt pans by 30.
    pinch([200, 400, 1], [230, 400, 1]);
    expect(at()).toEqual({ x: -70, y: 0, s: 2 });
  });

  it("zooming out after a pan never leaves the picture off screen", () => {
    const { at } = page([1000, 2000]);
    pinch([200, 400, 1], [200, 400, 4]);
    pan(550, 0);
    pinch([200, 400, 1], [200, 400, 0.3]);
    const { x, s } = at();
    expect(s).toBeCloseTo(1.2);
    // At 1.2× there are 40pt to spare either side.
    expect(Math.abs(x)).toBeLessThanOrEqual(40.001);
  });

  it("springs back from past either end of the zoom", () => {
    const { at } = page([1000, 2000]);
    pinch([200, 400, 1], [200, 400, 9]);
    expect(at().s).toBe(4);
    pinch([200, 400, 1], [200, 400, 0.05]);
    expect(at()).toEqual({ x: 0, y: 0, s: 1 });
  });

  it("a finger lifted mid-pinch doesn't throw the picture", () => {
    const { at } = page([1000, 2000]);
    fire("zoom-pinch", [
      { state: State.BEGAN, focalX: 200, focalY: 400 },
      { state: State.ACTIVE, focalX: 200, focalY: 400, scale: 1 },
      { state: State.ACTIVE, focalX: 200, focalY: 400, scale: 2 },
      {
        state: State.ACTIVE,
        focalX: 390,
        focalY: 790,
        scale: 2,
        numberOfPointers: 1,
      },
      { state: State.END, focalX: 390, focalY: 790, scale: 2 },
    ]);
    expect(at()).toEqual({ x: 0, y: 0, s: 2 });
  });

  it("pinching out to 1x never closes, whichever finger lifts last", () => {
    const close = jest.fn();
    const backdrop = { value: 1 } as any;
    const { at } = page([1000, 2000], { onRequestClose: close, backdrop });
    doubleTap(200, 400);
    pan(0, 900); // to the top edge
    // The two run together and end in either order, so step them by hand.
    const on = (id: string) => (getByGestureTestId(id) as any).handlers;
    const still = { translationX: 0, velocityX: 0, velocityY: 0 };
    act(() => {
      on("zoom-pan").onStart({ ...still, translationY: 0 });
      on("zoom-pinch").onStart({ focalX: 200, focalY: 400 });
      const move = { focalX: 200, focalY: 400, numberOfPointers: 2 };
      on("zoom-pinch").onUpdate({ ...move, scale: 0.4 });
      on("zoom-pan").onUpdate({ ...still, translationY: 4 });
    });
    // Still well off centre when the fingers lift.
    expect(at().y).toBeGreaterThan(120);
    act(() => on("zoom-pinch").onEnd({}));
    // One finger stays a moment longer.
    act(() => on("zoom-pan").onUpdate({ ...still, translationY: 8 }));
    act(() => on("zoom-pan").onEnd({ ...still, translationY: 8 }));
    expect(close).not.toHaveBeenCalled();
    expect(at()).toEqual({ x: 0, y: 0, s: 1 });
    expect(backdrop.value).toBe(1);
    // The next pull is an ordinary one.
    pan(0, 150);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a pan is stopped at the edge, or glides on inside it", () => {
    const { at } = page([1000, 2000]);
    pinch([200, 400, 1], [200, 400, 2]);
    // Room for 200 across and 400 down at 2×.
    pan(900, 40, { velocityX: 500, velocityY: 700 });
    expect(at().x).toBe(200);
    expect(decay).toHaveBeenCalledTimes(1);
    expect(decay).toHaveBeenCalledWith({ velocity: 700, clamp: [-400, 400] });
  });

  describe("pulling to close", () => {
    it("closes past the threshold, not short of it", () => {
      const close = jest.fn();
      page([1000, 2000], { onRequestClose: close });
      pan(0, 60);
      expect(close).not.toHaveBeenCalled();
      pan(0, 150);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("closes on a throw, upwards too", () => {
      const close = jest.fn();
      page([1000, 2000], { onRequestClose: close });
      pan(0, -40, { velocityY: -1200 });
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("not when it's flicked back at the end, and the page recovers", () => {
      const close = jest.fn();
      const backdrop = { value: 1 } as any;
      const { at } = page([1000, 2000], { onRequestClose: close, backdrop });
      pan(20, 200, { velocityY: -900 });
      expect(close).not.toHaveBeenCalled();
      expect(at()).toEqual({ x: 0, y: 0, s: 1 });
      expect(backdrop.value).toBe(1);
    });
  });
});

describe("ZoomableImage loading", () => {
  type Node = { type: unknown; props: Record<string, any> };
  const image = () =>
    screen.UNSAFE_root.find(
      (n: Node) => typeof n.type === "string" && !!n.props.source?.uri,
    );
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

  it("a slow image gets a spinner until it's there", () => {
    render(<ZoomableImage uri="https://example.com/a.jpg" />);
    expect(screen.queryByLabelText("Loading image")).toBeNull();
    wait(300);
    expect(screen.getByLabelText("Loading image")).toBeTruthy();
    act(() => image().props.onLoad({ source: { width: 10, height: 10 } }));
    expect(screen.queryByLabelText("Loading image")).toBeNull();
  });

  it("a quick one never shows it", () => {
    render(<ZoomableImage uri="https://example.com/a.jpg" />);
    act(() => image().props.onLoad({ source: { width: 10, height: 10 } }));
    wait(2000);
    expect(screen.queryByLabelText("Loading image")).toBeNull();
  });

  it("a failed one says so, and tries again on request", () => {
    render(
      <ZoomableImage
        uri="https://example.com/a.jpg"
        placeholder="https://example.com/thumb.jpg"
      />,
    );
    act(() => image().props.onError());
    // The small copy stays up behind it.
    expect(image().props.placeholder).toEqual({
      uri: "https://example.com/thumb.jpg",
    });
    expect(screen.getByText("Couldn't load this image.")).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    expect(screen.queryByText("Couldn't load this image.")).toBeNull();
    wait(1000);
    expect(screen.getByLabelText("Loading image")).toBeTruthy();
  });

  it("zooming swaps in the full-size pixels, but not under an animation", () => {
    const zoomIn = () =>
      act(() =>
        fireGestureHandler(getByGestureTestId("zoom-double-tap"), [{}]),
      );
    const still = render(<ZoomableImage uri="https://example.com/a.jpg" />);
    act(() => image().props.onLoad({ source: { width: 900, height: 9000 } }));
    expect(image().props.allowDownscaling).toBe(true);
    zoomIn();
    expect(image().props.allowDownscaling).toBe(false);
    still.unmount();

    render(<ZoomableImage uri="https://example.com/a.gif" />);
    act(() =>
      image().props.onLoad({
        source: { width: 900, height: 900, isAnimated: true },
      }),
    );
    zoomIn();
    expect(image().props.allowDownscaling).toBe(true);
  });

  it("a single tap is passed to the host", () => {
    const onTap = jest.fn();
    render(<ZoomableImage uri="https://example.com/a.jpg" onTap={onTap} />);
    act(() => fireGestureHandler(getByGestureTestId("zoom-tap"), [{}]));
    expect(onTap).toHaveBeenCalledTimes(1);
  });
});

import React from "react";
import { act, render } from "@testing-library/react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { ZoomableImage } from "../components/ZoomableImage";

// Reanimated + gesture-handler are mocked in jest.setup; this is a render smoke
// test (the gesture/motion behaviour is verified on-device). It guards against
// import/shape regressions in the reanimated rewrite.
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

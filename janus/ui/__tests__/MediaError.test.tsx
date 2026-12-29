import React from "react";
import { AccessibilityInfo, Dimensions } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { MediaError } from "../components/MediaError";
import { VideoSurface } from "../components/VideoSurface";
import { ImageViewerScreen } from "../screens/ImageViewerScreen";
import { __resetA11y } from "../a11y";

const MESSAGE = "This needs a connection.";
const DETAIL = "It'll play once you're back online.";

const layout = (testID: string, height: number) =>
  fireEvent(screen.getByTestId(testID), "layout", {
    nativeEvent: { layout: { width: 300, height } },
  });

describe("MediaError in the room it has", () => {
  const onRetry = jest.fn();
  const open = (room: number, card: number) => {
    render(<MediaError message={MESSAGE} detail={DETAIL} onRetry={onRetry} />);
    layout("media-error-card", card);
    layout("media-error", room);
  };

  it("is a card where it fits", () => {
    open(400, 170);
    expect(screen.getByText(DETAIL)).toBeTruthy();
    expect(screen.queryByTestId("media-error-row")).toBeNull();
  });

  it("is one row where it doesn't, with the button still there", () => {
    // A 5:1 banner on a phone.
    open(72, 146);
    expect(screen.getByTestId("media-error-row")).toBeTruthy();
    expect(screen.getByText(MESSAGE)).toBeTruthy();
    expect(screen.queryByText(DETAIL)).toBeNull();
    // VoiceOver still gets all of it.
    expect(screen.getByLabelText(`${MESSAGE} ${DETAIL}`)).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    expect(onRetry).toHaveBeenCalled();
  });

  it("goes back to the card given room (the phone was turned)", () => {
    open(72, 146);
    layout("media-error", 300);
    expect(screen.getByText(DETAIL)).toBeTruthy();
  });
});

describe("what VoiceOver hears about trouble off screen", () => {
  let said: jest.SpyInstance;
  const heard = () => said.mock.calls.map(([message]) => message);
  beforeEach(() => {
    __resetA11y();
    said = jest
      .spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions")
      .mockImplementation(() => {});
    said.mockClear();
  });
  afterEach(() => said.mockRestore());

  it("a clip that isn't meant to be playing says nothing until it is", () => {
    const player = {
      status: "error",
      addListener: () => ({ remove: () => {} }),
    } as never;
    const surface = (playing: boolean) => (
      <VideoSurface player={player} uri="https://v/a.mp4" playing={playing} />
    );
    render(surface(false));
    expect(screen.getByText("Couldn't play this video.")).toBeTruthy();
    expect(heard()).toEqual([]);
    screen.rerender(surface(true));
    expect(heard()).toEqual(["Couldn't play this video."]);
  });

  it("nor does the viewer's next page until you turn to it", () => {
    render(
      <ImageViewerScreen
        navigation={{ goBack: jest.fn() } as never}
        route={
          {
            params: { images: ["https://a/1.jpg", "https://a/2.jpg"] },
          } as never
        }
      />,
    );
    act(() => screen.getByLabelText("Image 2 of 2").props.onError());
    expect(screen.getByText("Couldn't load this image.")).toBeTruthy();
    expect(heard()).toEqual([]);
    const pager = screen.UNSAFE_root.find(
      (n: { type: unknown; props: Record<string, unknown> }) =>
        typeof n.type === "string" && !!n.props.onMomentumScrollEnd,
    );
    act(() =>
      pager.props.onMomentumScrollEnd({
        nativeEvent: {
          contentOffset: { x: Dimensions.get("window").width },
        },
      }),
    );
    expect(heard()).toEqual(["Image 2 of 2", "Couldn't load this image."]);
  });
});

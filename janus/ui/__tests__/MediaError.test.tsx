import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { MediaError } from "../components/MediaError";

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

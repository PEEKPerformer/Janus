import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { UserTagEditor } from "../components/UserTagEditor";
import { SelectTextModal } from "../components/SelectTextModal";

describe("UserTagEditor (W38)", () => {
  it("can't save an empty label, and previews the tag live", () => {
    const onSave = jest.fn();
    render(
      <UserTagEditor
        visible
        handle="u/alice"
        current={{ label: "old", color: "#8b7cff" }}
        onSave={onSave}
        onClose={() => {}}
      />,
    );
    fireEvent.changeText(screen.getByLabelText("Tag text"), "   ");
    const save = screen.getByRole("button", { name: "Save tag" });
    expect(save.props.accessibilityState.disabled).toBe(true);
    fireEvent.press(save);
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.changeText(screen.getByLabelText("Tag text"), "GPU expert");
    expect(
      screen.getByLabelText("Preview: u/alice, tagged GPU expert"),
    ).toBeTruthy();
  });
});

describe("SelectTextModal (W7)", () => {
  it("offers Copy and, when wired, Quote in reply", () => {
    const { rerender } = render(
      <SelectTextModal visible text="some words" onClose={() => {}} />,
    );
    expect(screen.getByText("Copy all")).toBeTruthy();
    expect(screen.queryByText("Quote in reply")).toBeNull();
    const onClose = jest.fn();
    rerender(
      <SelectTextModal
        visible
        text="some words"
        onClose={onClose}
        onQuote={() => {}}
      />,
    );
    fireEvent.press(screen.getByText("Quote in reply"));
    expect(onClose).toHaveBeenCalled();
  });

  it("says it copied on the sheet itself, which covers the app's toasts", async () => {
    // No ToastProvider here: the sheet has to bring its own.
    render(<SelectTextModal visible text="some words" onClose={() => {}} />);
    fireEvent.press(screen.getByText("Copy all"));
    expect(await screen.findByText("Text copied")).toBeTruthy();
  });
});

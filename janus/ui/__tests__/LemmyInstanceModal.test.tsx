import React from "react";
import { act, render, screen, fireEvent } from "@testing-library/react-native";
import { LemmyInstanceModal } from "../components/LemmyInstanceModal";
import { normalizeInstance } from "../../sources/lemmy/LemmyInstance";

describe("normalizeInstance", () => {
  it("strips scheme, path, and lowercases", () => {
    expect(normalizeInstance("https://Lemmy.World/")).toBe("lemmy.world");
    expect(normalizeInstance("  beehaw.org/c/news ")).toBe("beehaw.org");
    expect(normalizeInstance("LEMM.EE")).toBe("lemm.ee");
  });
});

describe("LemmyInstanceModal", () => {
  it("selects a popular instance", () => {
    const onSelect = jest.fn();
    render(
      <LemmyInstanceModal
        current="lemmy.world"
        onSelect={onSelect}
        onClose={() => {}}
      />,
    );
    fireEvent.press(screen.getByText("lemmy.zip"));
    expect(onSelect).toHaveBeenCalledWith("lemmy.zip");
  });

  it("accepts a normalized custom instance", () => {
    const onSelect = jest.fn();
    render(
      <LemmyInstanceModal
        current="lemmy.world"
        onSelect={onSelect}
        onClose={() => {}}
      />,
    );
    fireEvent.changeText(
      screen.getByLabelText("Custom instance"),
      "https://Lemmy.Zip/",
    );
    fireEvent.press(screen.getByLabelText("Use custom instance"));
    expect(onSelect).toHaveBeenCalledWith("lemmy.zip");
  });

  const typeCustom = (onSelect: jest.Mock, text: string) => {
    render(
      <LemmyInstanceModal
        current="lemmy.world"
        onSelect={onSelect}
        onClose={() => {}}
      />,
    );
    fireEvent.changeText(screen.getByLabelText("Custom instance"), text);
    return act(async () => {
      fireEvent.press(screen.getByLabelText("Use custom instance"));
    });
  };

  it("checks a typed server before handing it back", async () => {
    let answer: (v: unknown) => void = () => {};
    global.fetch = jest.fn(
      () => new Promise((resolve) => (answer = resolve)),
    ) as never;
    const onSelect = jest.fn();
    await typeCustom(onSelect, "lemmy.example.org");
    expect(screen.getByLabelText("Checking the server")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () =>
      answer({
        ok: true,
        status: 200,
        json: async () => ({ site_view: { site: { name: "Example" } } }),
      }),
    );
    expect(onSelect).toHaveBeenCalledWith("lemmy.example.org");
  });

  it("says why a mistyped server can't be used, and keeps the picker open", async () => {
    global.fetch = jest.fn(async () => {
      throw new Error("no such host");
    }) as never;
    const onSelect = jest.fn();
    await typeCustom(onSelect, "lemmy.wrold.xyz");
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByText(/Couldn't reach lemmy\.wrold\.xyz/)).toBeTruthy();
    // Typing again clears the complaint about the old address.
    fireEvent.changeText(screen.getByLabelText("Custom instance"), "lemmy.w");
    expect(screen.queryByTestId("lemmy-instance-error")).toBeNull();
  });
});

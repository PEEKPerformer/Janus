import React from "react";
import { StyleSheet } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { SettingsScreen } from "../screens/SettingsScreen";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { renderWithAdapters, mockNavigation } from "./testUtils";
import { setPangramState } from "../../app/pangramModel";
import * as aiLensService from "../../app/aiLensService";

async function renderRoot() {
  const r = renderWithAdapters(
    <SettingsProvider initial={DEFAULT_SETTINGS}>
      <SettingsScreen navigation={mockNavigation as any} route={{} as any} />
    </SettingsProvider>,
  );
  // Let AdapterProvider's async group load settle inside act.
  await act(async () => {});
  return r;
}

beforeEach(() => {
  mockNavigation.navigate.mockClear();
  mockNavigation.goBack.mockClear();
  mockNavigation.addListener.mockClear();
});

describe("SettingsScreen (root)", () => {
  it("renders the inset-grouped index with current values", async () => {
    await renderRoot();
    expect(screen.getByText("Settings")).toBeTruthy();
    for (const h of ["Browsing", "Look & Feel", "Content", "General"])
      expect(screen.getByText(h)).toBeTruthy();
    // Guest everywhere in the mock → the accounts card says so.
    expect(screen.getByText("Not signed in")).toBeTruthy();
    expect(screen.getByText("0 accounts · 1 Lemmy instance")).toBeTruthy();
    // Values answer the common questions without drilling in.
    expect(screen.getByLabelText("Feed").props.accessibilityValue).toEqual({
      text: "Subscribed",
    });
    expect(
      screen.getByLabelText("Appearance").props.accessibilityValue,
    ).toEqual({ text: "System" });
  });

  it("pushes sub-pages and the screens it links to", async () => {
    await renderRoot();
    // push, not navigate: from one SettingsPage to another, navigate would
    // swap params in place and Back would skip the list.
    fireEvent.press(screen.getByLabelText(/Accounts & Instances/));
    expect(mockNavigation.push).toHaveBeenLastCalledWith("SettingsPage", {
      page: "accounts",
    });
    fireEvent.press(screen.getByLabelText("Gestures"));
    expect(mockNavigation.push).toHaveBeenLastCalledWith("SettingsPage", {
      page: "gestures",
    });
    fireEvent.press(
      screen.getByLabelText("AI Lens — on-device AI writing detection"),
    );
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("AiLens");
    fireEvent.press(screen.getByLabelText("Plane Mode"));
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("PlaneMode");
  });

  it("shows AI Lens and Plane Mode auto modes as row values", async () => {
    await renderRoot();
    // No model installed: the auto mode would do nothing.
    expect(
      screen.getByLabelText("AI Lens — on-device AI writing detection").props
        .accessibilityValue.text,
    ).toBe("Not set up");
    expect(
      screen.getByLabelText("Plane Mode").props.accessibilityValue.text,
    ).toBe("Auto: While browsing");
  });

  it("toggles haptics inline", async () => {
    await renderRoot();
    const row = screen.getByRole("switch", { name: "Haptic feedback" });
    expect(row.props.accessibilityState.checked).toBe(true);
    fireEvent.press(row);
    expect(
      screen.getByRole("switch", { name: "Haptic feedback" }).props
        .accessibilityState.checked,
    ).toBe(false);
  });

  it("searches every setting and opens the page that holds it", async () => {
    await renderRoot();
    fireEvent.changeText(screen.getByLabelText("Search settings"), "oled");
    expect(screen.queryByText("Browsing")).toBeNull();
    fireEvent.press(screen.getByLabelText("True black"));
    // The page scrolls to + tints the matching row.
    expect(mockNavigation.push).toHaveBeenLastCalledWith("SettingsPage", {
      page: "appearance",
      highlight: "True black",
    });
  });

  it("opens Plane Mode at the row a result names, and says it's there", async () => {
    await renderRoot();
    fireEvent.changeText(screen.getByLabelText("Search settings"), "cellular");
    expect(screen.getByText("Plane Mode")).toBeTruthy();
    fireEvent.press(screen.getByTestId("settings-result-plane.cellular"));
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("PlaneMode", {
      highlight: "Refresh on cellular",
    });
  });

  it("points at a row by the name its page gives it", async () => {
    await renderRoot();
    fireEvent.changeText(screen.getByLabelText("Search settings"), "reset swi");
    fireEvent.press(screen.getByLabelText("Reset swipe actions"));
    expect(mockNavigation.push).toHaveBeenLastCalledWith("SettingsPage", {
      page: "gestures",
      highlight: "Reset to defaults",
    });
  });

  it("drops AI Lens's rows when you come back from deleting its model", async () => {
    setPangramState({ phase: "downloaded" });
    await renderRoot();
    fireEvent.changeText(screen.getByLabelText("Search settings"), "model");
    expect(screen.getByLabelText("Delete model from device")).toBeTruthy();
    setPangramState({ phase: "none" });
    act(() => {
      for (const [event, run] of mockNavigation.addListener.mock
        .calls as unknown as [string, () => void][])
        if (event === "focus") run();
    });
    expect(screen.queryByLabelText("Delete model from device")).toBeNull();
  });

  it("says so when nothing matches, and clears", async () => {
    await renderRoot();
    fireEvent.changeText(screen.getByLabelText("Search settings"), "zzqx");
    expect(screen.getByText(/No settings match/)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Clear search"));
    expect(screen.getByText("Browsing")).toBeTruthy();
  });

  it("announces the result count once typing pauses (A29)", async () => {
    jest.useFakeTimers();
    try {
      await renderRoot();
      const input = screen.getByLabelText("Search settings");
      fireEvent.changeText(input, "zzq");
      fireEvent.changeText(input, "zzqx");
      act(() => jest.advanceTimersByTime(700));
      const spoken = (globalThis as { __announcements?: string[] })
        .__announcements;
      // Debounced: only the settled query is spoken.
      expect(spoken).toEqual(["No results"]);
      fireEvent.changeText(input, "oled");
      act(() => jest.advanceTimersByTime(700));
      expect(spoken?.[1]).toMatch(/^\d+ results?$/);
      // The clear button is a 44pt IconButton (A34).
      expect(screen.getByTestId("settings-search-clear")).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps a fast burst of typing in the search field (no lineHeight)", async () => {
    await renderRoot();
    const input = screen.getByTestId("settings-search");
    for (const v of ["o", "ol", "ole", "oled"]) fireEvent.changeText(input, v);
    expect(input).toHaveDisplayValue("oled");
    expect(screen.getByLabelText("True black")).toBeTruthy();
    // A lineHeight on a single-line iOS field drops a burst after its first key.
    expect(StyleSheet.flatten(input.props.style).lineHeight).toBeUndefined();
  });

  it("gives every sub-page row a stable testID", async () => {
    await renderRoot();
    for (const slug of [
      "feed",
      "comments",
      "groups",
      "gestures",
      "appearance",
      "filters",
      "sensitive",
      "media",
      "ai-lens",
      "plane-mode",
      "privacy",
      "about",
    ])
      expect(
        screen.getByTestId(`settings-row-${slug}`, {
          includeHiddenElements: true,
        }),
      ).toBeTruthy();
    expect(screen.getByTestId("settings-accounts")).toBeTruthy();
  });

  it("goes back with the header's Back button", async () => {
    await renderRoot();
    fireEvent.press(screen.getByLabelText("Back"));
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });

  it("shows the AI Lens auto mode once the model is installed", async () => {
    const spy = jest
      .spyOn(aiLensService, "aiLensStatus")
      .mockReturnValue("ready");
    try {
      await renderRoot();
      expect(
        screen.getByLabelText("AI Lens — on-device AI writing detection").props
          .accessibilityValue.text,
      ).toMatch(/^Auto: /);
    } finally {
      spy.mockRestore();
    }
  });
});

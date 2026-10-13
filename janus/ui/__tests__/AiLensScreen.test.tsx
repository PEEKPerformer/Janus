import React from "react";
import { fireEvent, render } from "@testing-library/react-native";

import { AiLensScreen } from "../screens/AiLensScreen";
import { setPangramState } from "../../app/pangramModel";
import {
  getAiLensPolicy,
  maybeDefaultAutoForAne,
} from "../../app/aiLensPolicy";
import { noteJudged } from "../../app/aiLensStats";
import { mockNavigation, mockRoute, settle } from "./testUtils";

const renderScreen = () =>
  render(
    <AiLensScreen
      navigation={mockNavigation as never}
      route={mockRoute() as never}
    />,
  );

describe("AiLensScreen", () => {
  it("walks the gate → token → download steps when nothing is installed", async () => {
    const { getByText, getByLabelText } = renderScreen();
    getByText("Accept the license on Hugging Face");
    getByText("Paste a read token");
    getByText("Download the model");
    getByLabelText("Open the model page");
    // Download is disabled until a token is saved.
    const btn = getByLabelText("Download and install the model");
    expect(btn.props.accessibilityState?.disabled).toBe(true);
    await settle();
  });

  it("preempts the manual-approval wait (days, sometimes weeks)", async () => {
    const { getByText } = renderScreen();
    getByText(/approves requests by hand/);
    getByText(/sometimes\s+weeks/);
    getByText(/Save your token below now/);
    await settle();
  });

  it("keeps treatments under Advanced and persists a level's choice", async () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    const { getByText, getByTestId, queryByText, getByRole } = renderScreen();
    // Simple by default: the ladder is one tap away, not a wall of chips.
    expect(queryByText("Fully AI-generated")).toBeNull();
    fireEvent.press(getByTestId("ai-lens-advanced"));
    getByRole("header", { name: "What a Verdict Does" });
    getByText("Fully AI-generated");
    // Each level is a picker row showing its current treatment…
    fireEvent.press(getByText("Fully AI-generated"));
    // …opening a radio list; picking "Fold" persists.
    fireEvent.press(getByRole("radio", { name: /Fold/ }));
    expect(getAiLensPolicy().full).toBe("collapse");
    expect(getAiLensPolicy()).toMatchObject({
      moderate: "label",
      light: "label",
    });
    await settle();
  });

  it("one segmented control drives automatic checks and explains it", async () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    const { getByText, getByLabelText, getByRole } = renderScreen();
    getByRole("header", { name: "Automatic Checks" });
    fireEvent.press(getByLabelText("Check automatically: Thread"));
    expect(getAiLensPolicy().auto).toBe("threads");
    fireEvent.press(getByLabelText("Check automatically: Off"));
    expect(getAiLensPolicy().auto).toBe("off");
    getByText(/judge only when you tap/);
    await settle();
  });

  it("an explicit Settings choice is never overridden by the ANE default bump", async () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    const { getByLabelText } = renderScreen();
    fireEvent.press(getByLabelText("Check automatically: Off"));
    expect(maybeDefaultAutoForAne().auto).toBe("off");
    await settle();
  });

  it("status card: engine, speed, judged today and queue state", async () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    noteJudged(62, 1);
    noteJudged(64, 1);
    const { getByText, getByTestId } = renderScreen();
    getByText("Engine");
    getByText("Loads on first check"); // no backend loaded under Jest
    getByText("63 ms per check");
    getByText("Judged today");
    getByText("2");
    expect(getByTestId("ai-lens-queue")).toBeTruthy();
    getByText("Idle");
    await settle();
  });

  it("shows readiness and the delete affordance once installed", async () => {
    setPangramState({
      phase: "ready",
      sha: "abc1234def",
      numLabels: 4,
      weightsBytes: 1_421_000_000,
    });
    const { getByLabelText, getByText, queryByText } = renderScreen();
    getByText(/Ready/);
    getByText(/4 levels · rev abc1234/);
    getByLabelText("Delete the model");
    expect(queryByText("Download the model")).toBeNull();
    await settle();
  });

  it("explains the half-installed state (checkpoint without bundled graph)", async () => {
    setPangramState({ phase: "downloaded", sha: "abc1234def", numLabels: 4 });
    const { getByText } = renderScreen();
    getByText(/doesn't bundle the inference graph yet/);
    await settle();
  });

  it("surfaces install errors verbatim", async () => {
    setPangramState({ phase: "error", error: "Your token works, but…" });
    const { getByText } = renderScreen();
    getByText("Your token works, but…");
    await settle();
  });
});

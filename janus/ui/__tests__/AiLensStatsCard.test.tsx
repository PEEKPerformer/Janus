import React from "react";
import { Alert } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";

import {
  AiLensStatsCard,
  dayLabel,
  levelSummary,
  pct,
  sinceLine,
  trendSummary,
} from "../components/AiLensStatsCard";
import { AiLensScreen } from "../screens/AiLensScreen";
import { mockNavigation, mockRoute, settle } from "./testUtils";
import {
  __resetLifetimeMemory,
  attributeLensItem,
  backfillLifetimeStats,
  lifetimeStats,
  noteLifetimeTooShort,
  noteLifetimeVerdict,
  TREND_DAYS,
} from "../../app/aiLensLifetime";
import { setPangramState } from "../../app/pangramModel";

const DAY = 24 * 60 * 60 * 1000;
const noon = new Date(2026, 9, 13, 12, 0, 0).getTime();
const POST = "reddit:www.reddit.com:post:t3_a";
const COMMENT = "lemmy:lemmy.world:comment:1";

/** 10 texts: 6 human, 1 light, 1 moderate, 2 fully (1 confident). */
function seed() {
  const levels = [0, 0, 0, 0, 0, 0, 1, 2, 3, 3];
  levels.forEach((level, i) => {
    const at = noon - (i % 3) * DAY;
    noteLifetimeVerdict(
      `t${i}`,
      { index: level, confidence: i === 9 ? 0.97 : 0.7 },
      at,
    );
    attributeLensItem(`t${i}`, {
      id: i < 4 ? POST : COMMENT,
      community: {
        id: "reddit:www.reddit.com:community:x",
        handle: "r/x",
      },
    });
  });
  noteLifetimeTooShort("short", noon);
}

beforeEach(() => {
  __resetLifetimeMemory();
});

describe("formatters", () => {
  it("percent, day labels and the since line", () => {
    expect(pct(0, 0)).toBe("0%");
    expect(pct(1, 300)).toBe("<1%");
    expect(pct(1, 3)).toBe("33%");
    expect(dayLabel("2026-10-02")).toBe("Oct 2");
    backfillLifetimeStats(
      () => [{ id: "a", index: 0, confidence: 0.9, at: noon - 3 * DAY }],
      noon,
    );
    expect(sinceLine(lifetimeStats(noon))).toBe(
      "Since Oct 10, 2026 · includes 1 earlier verdict",
    );
  });

  it("text summaries for VoiceOver", () => {
    seed();
    const s = lifetimeStats(noon);
    expect(levelSummary(s)).toBe(
      "10 texts judged. 30% likely AI. Human-written 6 (60%), Lightly AI-assisted 1 (10%), Moderately AI-assisted 1 (10%), Fully AI-generated 2 (20%).",
    );
    const trend = trendSummary(s.days);
    expect(trend).toMatch(
      /^Last 30 days: 10 texts judged on 3 days, 3 likely AI \(30%\)/,
    );
    expect(trend).toMatch(/Today: 4 judged/);
    expect(
      trendSummary(
        lifetimeStats(noon).days.map((d) => ({ ...d, judged: 0, ai: 0 })),
      ),
    ).toBe("Last 30 days: nothing judged.");
  });
});

describe("AiLensStatsCard", () => {
  it("empty: a short promise, the auto-mute link, no chart or reset", () => {
    const onOpen = jest.fn();
    const { getByText, queryByTestId, getByLabelText } = render(
      <AiLensStatsCard autoMuted={0} onOpenAutoMutes={onOpen} now={noon} />,
    );
    getByText(/Counts start with your first check/);
    expect(queryByTestId("ai-lens-level-bar")).toBeNull();
    expect(queryByTestId("ai-lens-trend")).toBeNull();
    expect(queryByTestId("ai-lens-lifetime-reset")).toBeNull();
    fireEvent.press(getByLabelText("Auto-muted: 0 people. Review"));
    expect(onOpen).toHaveBeenCalled();
  });

  it("renders the headline, level bar, shares, trend and counts", () => {
    seed();
    const { getByTestId, getByLabelText, getByText } = render(
      <AiLensStatsCard autoMuted={2} onOpenAutoMutes={() => {}} now={noon} />,
    );
    getByLabelText("10 judged all-time");
    getByLabelText("30% likely AI");
    // Each chart is one VoiceOver element carrying the text summary.
    const bar = getByTestId("ai-lens-level-bar");
    expect(bar.props.accessibilityRole).toBe("image");
    expect(bar.props.accessibilityLabel).toMatch(
      /^Verdicts by level\. 10 texts judged\. 30% likely AI\./,
    );
    const trend = getByTestId("ai-lens-trend");
    expect(trend.props.accessibilityRole).toBe("image");
    expect(trend.props.accessibilityLabel).toMatch(/^Last 30 days:/);
    expect(trend.children).toHaveLength(TREND_DAYS);
    getByLabelText("Posts 40%, comments 60%");
    getByLabelText("Reddit 40%, Lemmy 60%");
    expect(
      getByTestId("ai-lens-lifetime-confident").props.accessibilityValue,
    ).toEqual({ text: "1" });
    getByText("Confidently AI");
    getByText("Too short to judge");
    getByLabelText("Auto-muted: 2 people. Review");
    getByText(/Since Oct 11, 2026\./);
  });

  it("lists AI-heavy communities only past the minimum sample", () => {
    seed(); // r/x has 10 judged: under the 20 minimum
    const { queryByTestId, rerender, getByLabelText } = render(
      <AiLensStatsCard autoMuted={0} onOpenAutoMutes={() => {}} now={noon} />,
    );
    expect(queryByTestId("ai-lens-top-communities")).toBeNull();
    for (let i = 0; i < 10; i++) {
      noteLifetimeVerdict(`more${i}`, { index: 3, confidence: 0.9 }, noon);
      attributeLensItem(`more${i}`, {
        id: POST,
        community: { id: "reddit:www.reddit.com:community:x", handle: "r/x" },
      });
    }
    rerender(
      <AiLensStatsCard autoMuted={0} onOpenAutoMutes={() => {}} now={noon} />,
    );
    getByLabelText("r/x: 65% likely AI, of 20 judged");
  });

  it("scrubbing the trend shows that day in the caption", () => {
    seed();
    const { getByTestId } = render(
      <AiLensStatsCard autoMuted={0} onOpenAutoMutes={() => {}} now={noon} />,
    );
    const trend = getByTestId("ai-lens-trend");
    expect(getByTestId("ai-lens-trend-caption")).toHaveTextContent(
      /Today: 4 judged · 1 AI/,
    );
    act(() => {
      fireEvent(trend, "layout", { nativeEvent: { layout: { width: 300 } } });
    });
    // Day 29 of 30 (yesterday) sits at x ≈ 285.
    act(() => {
      fireEvent(trend, "responderGrant", { nativeEvent: { locationX: 285 } });
    });
    expect(getByTestId("ai-lens-trend-caption")).toHaveTextContent(
      /Oct 12: 3 judged · 1 AI/,
    );
    act(() => {
      fireEvent(trend, "responderRelease");
    });
    expect(getByTestId("ai-lens-trend-caption")).toHaveTextContent(/^Today/);
  });

  it("reset asks first, then zeroes the card", () => {
    seed();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const { getByTestId, getByLabelText } = render(
      <AiLensStatsCard autoMuted={0} onOpenAutoMutes={() => {}} now={noon} />,
    );
    fireEvent.press(getByTestId("ai-lens-lifetime-reset"));
    expect(alert).toHaveBeenCalledWith(
      "Reset AI Lens stats?",
      expect.any(String),
      expect.any(Array),
    );
    expect(lifetimeStats(noon).judged).toBe(10); // nothing yet
    const buttons = alert.mock.calls[0][2] as {
      text: string;
      onPress?: () => void;
    }[];
    act(() => buttons.find((b) => b.text === "Reset")!.onPress!());
    expect(lifetimeStats(noon).judged).toBe(0);
    getByLabelText("0 judged all-time");
    alert.mockRestore();
  });
});

describe("AiLensScreen", () => {
  it("shows the all-time card once the model is ready", async () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    const { getByRole, getByTestId } = render(
      <AiLensScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
    );
    getByRole("header", { name: "Your AI Lens" });
    getByTestId("ai-lens-lifetime");
    await settle();
  });
});

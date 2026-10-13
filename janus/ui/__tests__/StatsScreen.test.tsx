import React from "react";
import { Alert, AppState } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createMMKV } from "react-native-mmkv";

import { StatsScreen } from "../screens/StatsScreen";
import { UsageStatsService } from "../UsageStatsService";
import { mockNavigation, mockRoute } from "./testUtils";
import {
  applyUsage,
  emptyUsageStats,
  getUsageStats,
  isUsageTracking,
  type UsageStats,
} from "../../app/usageStats";
import { pointsPerInch } from "../../app/usageDistance";

const raw = createMMKV({ id: "janus.usageStats.v2" });
const nav = mockNavigation as unknown as {
  navigate: jest.Mock;
  goBack: jest.Mock;
};

/** Seed the stored blob directly (as if earlier sessions had written it). */
function seed(edit: (s: UsageStats) => UsageStats): void {
  raw.set("stats", JSON.stringify(edit(emptyUsageStats())));
}

/** Render and let the one-time v1 migration settle (it refreshes once). */
async function renderStats() {
  const r = render(
    <StatsScreen
      navigation={mockNavigation as never}
      route={mockRoute() as never}
    />,
  );
  await act(async () => {});
  return r;
}

beforeEach(() => {
  nav.navigate.mockClear();
  nav.goBack.mockClear();
});

describe("StatsScreen (Your Janus)", () => {
  it("leads with the distance hero and a spoken landmark comparison", async () => {
    const now = Date.now();
    seed((s) => ({
      ...applyUsage(s, { active: true }, now),
      // ≈ 760 m at this device's density → "1.9 laps of a running track".
      scrollPoints: pointsPerInch() * (760 / 0.0254),
      since: now - 86_400_000,
    }));
    await renderStats();
    screen.getByRole("header", { name: "Your Janus" });
    const hero = screen.getByTestId("stats-hero");
    expect(hero.props.accessibilityLabel).toMatch(
      /^Distance scrolled: (0\.5 miles|760 meters)\. That's 1\.9 laps of a running track\.$/,
    );
    screen.getByText("That's 1.9 laps of a running track.");
    screen.getByText(/^Since .* · on this device only$/);
  });

  it("reads each tile as one sentence with spoken numbers", async () => {
    seed((s) => ({
      ...s,
      postsSeen: 1234,
      postsOpened: 1,
      votesCast: 12,
      upvotes: 10,
      downvotes: 2,
      foregroundMs: 200 * 60_000,
    }));
    await renderStats();
    expect(screen.getByTestId("stats-tile-seen").props.accessibilityLabel).toBe(
      "1.2 thousand posts seen",
    );
    screen.getByText("1.2k");
    expect(
      screen.getByTestId("stats-tile-opened").props.accessibilityLabel,
    ).toBe("1 thread opened");
    expect(
      screen.getByTestId("stats-tile-votes").props.accessibilityLabel,
    ).toBe("12 votes cast: 10 up, 2 down");
    screen.getByText("10 up · 2 down");
    expect(screen.getByTestId("stats-tile-time").props.accessibilityLabel).toBe(
      "3 hours 20 minutes in Janus",
    );
    screen.getByText("3h 20m");
  });

  it("shows streaks, habits and the weekly chart with labelled bars", async () => {
    const now = Date.now();
    seed((s) => {
      let n = applyUsage(s, { active: true }, now - 86_400_000);
      n = applyUsage(n, { active: true, foregroundMs: 45 * 60_000 }, now);
      return {
        ...n,
        seenBySource: { reddit: 60, lemmy: 40 },
        scrollBySurface: { thread: 900, feed: 300 },
      };
    });
    await renderStats();
    screen.getByText("Current streak");
    expect(screen.getAllByText("2 days")).toHaveLength(2); // current + longest
    screen.getByLabelText("Reading share: Reddit 60 percent, Lemmy 40 percent");
    screen.getByText("Comment threads"); // most scrolled
    screen.getByLabelText("Favorite time"); // ≥30 min tracked
    // The newest bar is this week and selected; each bar speaks its time.
    const last = screen.getByTestId("stats-weekly-bar-7");
    expect(last.props.accessibilityLabel).toBe("Last 7 days: 45 minutes");
    expect(last.props.accessibilityState).toMatchObject({ selected: true });
    fireEvent.press(screen.getByTestId("stats-weekly-bar-0"));
    expect(
      screen.getByTestId("stats-weekly-bar-0").props.accessibilityState,
    ).toMatchObject({ selected: true });
  });

  it("explains the empty chart and shows a calm zero state", async () => {
    await renderStats();
    screen.getByText("Your weekly time shows up here as you use Janus.");
    screen.getByText("Counting starts as you browse · on this device only");
  });

  it("the tracking toggle opts out (persisted)", async () => {
    await renderStats();
    fireEvent.press(screen.getByTestId("stats-tracking"));
    expect(isUsageTracking()).toBe(false);
    expect(raw.getString("enabled")).toBe("0");
  });

  it("reset asks first, then zeroes everything", async () => {
    seed((s) => ({ ...s, saves: 9 }));
    const alert = jest.spyOn(Alert, "alert");
    await renderStats();
    fireEvent.press(screen.getByTestId("stats-reset"));
    const [title, , buttons] = alert.mock.calls.at(-1)!;
    expect(title).toBe("Reset your stats?");
    expect(getUsageStats().saves).toBe(9); // nothing yet
    const resetBtn = buttons!.find((b) => b.text === "Reset")!;
    expect(resetBtn.style).toBe("destructive");
    await act(async () => {
      await resetBtn.onPress!();
    });
    expect(getUsageStats().saves).toBe(0);
    alert.mockRestore();
  });

  it("links to AI Lens instead of duplicating its stats", async () => {
    await renderStats();
    fireEvent.press(screen.getByLabelText("AI Lens stats"));
    expect(nav.navigate).toHaveBeenCalledWith("AiLens");
  });
});

describe("UsageStatsService", () => {
  let handlers: ((s: string) => void)[];
  beforeEach(() => {
    jest.useFakeTimers();
    handlers = [];
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_type, handler) => {
        handlers.push(handler as (s: string) => void);
        return { remove: jest.fn() } as never;
      });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("times the foreground session and flushes on background", () => {
    const { unmount } = render(<UsageStatsService />);
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    expect(getUsageStats().foregroundMs).toBe(60_000);
    expect(getUsageStats().activeDays).toBe(1);
    act(() => {
      jest.advanceTimersByTime(10_000);
      handlers.forEach((h) => h("background"));
    });
    expect(getUsageStats().foregroundMs).toBe(70_000);
    // Backgrounded: no more time accrues.
    act(() => {
      jest.advanceTimersByTime(120_000);
    });
    expect(getUsageStats().foregroundMs).toBe(70_000);
    unmount();
  });
});

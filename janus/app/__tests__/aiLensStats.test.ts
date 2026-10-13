import { localDay, noteJudged, todayStats } from "../aiLensStats";

describe("aiLensStats (judged today + live speed)", () => {
  const noon = new Date(2026, 9, 13, 12, 0, 0).getTime();

  it("starts empty", () => {
    expect(todayStats(noon)).toEqual({
      day: localDay(noon),
      judged: 0,
      meanWindowMs: 0,
      windows: 0,
    });
  });

  it("counts judgements and keeps a per-window mean", () => {
    noteJudged(60, 1, noon); // a comment
    noteJudged(180, 3, noon); // a 3-window post at 60 ms/window
    noteJudged(66, 1, noon);
    const s = todayStats(noon);
    expect(s.judged).toBe(3);
    expect(s.windows).toBe(5);
    expect(s.meanWindowMs).toBeCloseTo(61.2, 5);
  });

  it("a new local day starts a fresh tally", () => {
    noteJudged(60, 1, noon);
    const tomorrow = new Date(2026, 9, 14, 0, 5, 0).getTime();
    expect(todayStats(tomorrow).judged).toBe(0);
    noteJudged(70, 1, tomorrow);
    expect(todayStats(tomorrow)).toMatchObject({ judged: 1, meanWindowMs: 70 });
  });
});

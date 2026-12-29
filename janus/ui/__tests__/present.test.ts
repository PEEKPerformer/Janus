import { noteSheetClosed, present } from "../present";

describe("presenting an iOS screen", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("happens at once when no sheet is in the way", () => {
    jest.setSystemTime(10_000_000);
    const show = jest.fn(async () => "shown");
    void present(show);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("waits until iOS has taken a closed sheet's modal down", async () => {
    noteSheetClosed();
    const show = jest.fn(async () => "shown");
    const done = present(show);
    await jest.advanceTimersByTimeAsync(200);
    expect(show).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(200);
    await expect(done).resolves.toBe("shown");
  });
});

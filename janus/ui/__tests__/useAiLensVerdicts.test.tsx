import { renderHook } from "@testing-library/react-native";

import { useAiLensVerdicts } from "../useAiLensVerdicts";
import { aiQueue } from "../../app/aiLensQueue";
import { setAiLensPolicy } from "../../app/aiLensPolicy";

jest.mock("../../app/aiLensService", () => ({
  aiLensStatus: () => "ready",
  checkTextWithAiLens: () => new Promise(() => {}),
}));

const long = "a sentence long enough to judge. ".repeat(10);

afterEach(() => jest.restoreAllMocks());

describe("useAiLensVerdicts (profile / inbox surfaces)", () => {
  it("Everywhere: queues unjudged long text at prefetch priority, owned by the screen", () => {
    setAiLensPolicy({ auto: "ahead" });
    const run = jest
      .spyOn(aiQueue, "run")
      .mockReturnValue(new Promise(() => {}));
    const cancel = jest.spyOn(aiQueue, "cancel");
    const { unmount } = renderHook(() =>
      useAiLensVerdicts([
        { id: "p1", text: long },
        { id: "p2", text: "too short" },
        { id: "p3" },
      ]),
    );
    expect(run).toHaveBeenCalledTimes(1);
    const [text, priority, owner] = run.mock.calls[0];
    expect(text).toBe(long.trim());
    expect(priority).toBe(2);
    unmount();
    expect(cancel).toHaveBeenCalledWith(owner);
  });

  it("other modes only read the cache", () => {
    setAiLensPolicy({ auto: "threads" });
    const run = jest.spyOn(aiQueue, "run");
    const { result } = renderHook(() =>
      useAiLensVerdicts([{ id: "p1", text: long }]),
    );
    expect(run).not.toHaveBeenCalled();
    expect(result.current.verdicts.size).toBe(0);
  });
});

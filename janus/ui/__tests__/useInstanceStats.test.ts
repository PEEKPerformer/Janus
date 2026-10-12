import {
  __resetInstanceStatsSessionForTests,
  fetchInstanceMau,
} from "../screens/onboarding/useInstanceStats";
import type { InstanceProbe } from "../../app/AccountManager";

/**
 * Wave-2 review: a host whose NodeInfo probe failed (no cache entry) was
 * re-probed every time the picker's row list changed — every keystroke.
 */
beforeEach(() => __resetInstanceStatsSessionForTests());

const fail = (host: string): InstanceProbe => ({
  ok: false,
  instance: host,
  reason: "network",
  error: "down",
});

describe("fetchInstanceMau", () => {
  it("probes a failing host at most once per session", async () => {
    const probe = jest.fn(async (h: string) => fail(h));
    for (let i = 0; i < 4; i++)
      expect(await fetchInstanceMau("down.example", probe)).toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("de-duplicates concurrent probes", async () => {
    const probe = jest.fn(async (h: string) => fail(h));
    await Promise.all([
      fetchInstanceMau("slow.example", probe),
      fetchInstanceMau("slow.example", probe),
    ]);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

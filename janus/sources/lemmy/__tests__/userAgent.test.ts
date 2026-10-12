import { LEMMY_USER_AGENT } from "../lemmy-adapter";

describe("LEMMY_USER_AGENT", () => {
  it("never contains CFNetwork (lemmy.ml drops those connections)", () => {
    expect(LEMMY_USER_AGENT).not.toMatch(/cfnetwork/i);
    expect(LEMMY_USER_AGENT.length).toBeGreaterThan(0);
  });
});

import { safariUserAgent } from "../userAgent";

describe("safariUserAgent (exactly what Mobile Safari sends)", () => {
  it("iOS 26+: the frozen 18_6 OS token and Safari's own major", () => {
    expect(safariUserAgent("27.0")).toBe(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1",
    );
    expect(safariUserAgent(26)).toContain("Version/26.0");
  });

  it("earlier iOS reports its real version", () => {
    expect(safariUserAgent("17.5")).toBe(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    );
  });
});

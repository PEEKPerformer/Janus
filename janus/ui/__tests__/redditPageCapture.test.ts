import { captureBundle, capturePages } from "../redditPageCapture";

describe("Reddit page capture", () => {
  it("samples the signed-in pages a developer machine can't", () => {
    const paths = capturePages("me").map((p) => p.path);
    expect(paths).toContain("/");
    expect(paths).toContain("/user/me/saved/");
    expect(paths.some((p) => p.includes("notifications-inbox-content"))).toBe(
      true,
    );
  });

  it("bundles each page with a header, and errors in place", () => {
    const [home, saved] = capturePages("me");
    const text = captureBundle(
      [
        { page: home, html: "<html>home</html>" },
        { page: saved, error: "Reddit wouldn't show this page." },
      ],
      new Date("2026-10-28T00:00:00Z"),
    );
    expect(text).toContain("2026-10-28T00:00:00.000Z");
    expect(text).toContain("===== home / =====\n17 chars\n\n<html>home</html>");
    expect(text).toContain("ERROR Reddit wouldn't show this page.");
  });
});

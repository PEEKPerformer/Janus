import {
  captureBundle,
  capturePages,
  captureResults,
} from "../redditPageCapture";
import { GQL_CAPTURE_OPS } from "../../sources/reddit/gql/index";
import { testJwt } from "../../sources/reddit/gql/testing/jwt";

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

  it("adds the app API answers after the pages, one at a time", async () => {
    const order: string[] = [];
    const ops = Object.keys(GQL_CAPTURE_OPS);
    const results = await captureResults(
      async (path) => {
        order.push(path);
        return "<html></html>";
      },
      "me",
      {
        ops,
        fetch: async (op) => {
          order.push(op);
          if (op === "SavedComments") throw new Error("Sign in to Reddit.");
          return `{"data":{"op":"${op}"}}`;
        },
      },
    );
    const pages = capturePages("me").length;
    expect(order).toEqual([...capturePages("me").map((p) => p.path), ...ops]);
    expect(results).toHaveLength(pages + ops.length);
    const text = captureBundle(results, new Date("2026-10-28T00:00:00Z"));
    expect(text).toContain(`${pages} pages, ${ops.length} app API answers`);
    expect(text).toContain("===== app API GetAccount =====");
    expect(text).toContain("===== app API SavedComments =====\nERROR Sign in");
  });

  it("captures only the pages without the app API", async () => {
    const results = await captureResults(async () => "x", "me");
    expect(results).toHaveLength(capturePages("me").length);
    expect(captureBundle(results)).toContain(`${results.length} pages\n`);
  });

  it("never carries a token a page or an answer held", async () => {
    const token = testJwt({ sub: "t2_x", exp: 2e9 });
    const results = await captureResults(
      async () => `<script>window.t = "${token}";</script>`,
      "me",
      { ops: ["GetAccount"], fetch: async () => `{"token":"${token}"}` },
    );
    const text = captureBundle(results);
    expect(text).not.toMatch(/eyJ/);
    expect(text).toContain('{"token":"<token>"}');
  });
});

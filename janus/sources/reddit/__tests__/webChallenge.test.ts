import { readFileSync } from "fs";
import { join } from "path";

import { challengeAnswer, isChallengePage } from "../webChallenge";

// The real stub Reddit served a curl client on 2026-10-28.
const stub = readFileSync(
  join(__dirname, "../__fixtures__/jsChallenge.html"),
  "utf8",
);

describe("Reddit's JS check on web pages", () => {
  it("recognises the stub", () => {
    expect(isChallengePage(stub)).toBe(true);
    expect(isChallengePage("<html><shreddit-post/></html>")).toBe(false);
  });

  it("answers it the way the page's script would: the seed twice", () => {
    const url = new URL(challengeAnswer(stub, "https://www.reddit.com/")!);
    expect(url.origin + url.pathname).toBe("https://www.reddit.com/");
    expect(url.searchParams.get("solution")).toBe(
      "0f75e9509e61a4130f75e9509e61a413",
    );
    expect(url.searchParams.get("js_challenge")).toBe("1");
    expect(url.searchParams.get("jsc_token")).toMatch(/^2824be10929bdc60/);
    expect(url.searchParams.get("jsc_orig_r")).toBe("");
  });

  it("carries the guarded page's own query along", () => {
    const url = new URL(
      challengeAnswer(stub, "https://www.reddit.com/?t=week&after=abc")!,
    );
    expect(url.searchParams.get("t")).toBe("week");
    expect(url.searchParams.get("after")).toBe("abc");
  });

  it("gives up (undefined) when the work changes shape", () => {
    const changed = stub.replace(/e=>e\+e/, "e=>sha256(e)");
    expect(challengeAnswer(changed, "https://www.reddit.com/")).toBeUndefined();
    expect(challengeAnswer("<html></html>", "https://www.reddit.com/")).toBe(
      undefined,
    );
  });
});

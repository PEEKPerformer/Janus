import { ForbiddenError, NetworkError, ParseError } from "../../../core/errors";
import {
  finalAnswer,
  isFinal,
  isPreflight,
  isRedirected,
  isRefused,
  isUpstream,
  preflight,
  redirected,
  refused,
  upstream,
} from "../routeMarks";

describe("route marks", () => {
  it.each([
    ["preflight", preflight, isPreflight],
    ["finalAnswer", finalAnswer, isFinal],
    ["upstream", upstream, isUpstream],
    ["refused", refused, isRefused],
    ["redirected", redirected, isRedirected],
  ] as const)("%s marks the same error", (_name, mark, is) => {
    const e = new ForbiddenError("Nope.");
    expect(is(e)).toBe(false);
    expect(mark(e)).toBe(e);
    expect(is(e)).toBe(true);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e.message).toBe("Nope.");
  });

  it("merges marks on one error", () => {
    const e = upstream(new NetworkError("Reddit's app API failed.", 502));
    refused(e);
    expect(isUpstream(e)).toBe(true);
    expect(isRefused(e)).toBe(true);
    expect(isPreflight(e)).toBe(false);
    expect(isFinal(e)).toBe(false);
  });

  it("keeps marks out of keys and JSON", () => {
    const e = preflight(new ParseError("x"));
    expect(Object.keys(e)).not.toContain("__janusRoute");
    expect(JSON.stringify(e)).not.toContain("preflight");
  });

  it("reads anything that isn't a marked error as unmarked", () => {
    for (const v of [undefined, null, "preflight", 42, {}, new Error("x")]) {
      expect(isPreflight(v)).toBe(false);
      expect(isFinal(v)).toBe(false);
      expect(isUpstream(v)).toBe(false);
      expect(isRefused(v)).toBe(false);
      expect(isRedirected(v)).toBe(false);
    }
  });
});

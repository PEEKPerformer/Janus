import { GqlRateWindow } from "../rateWindow";

/** gql-fed's window: ~600 per ~600 s per loid, separate on each host. */

function windowAt(start = 1_000_000) {
  let clock = start;
  const w = new GqlRateWindow(() => clock);
  return {
    w,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const seen = (used: number, remaining: number, resetSeconds = 300) => ({
  used,
  remaining,
  resetSeconds,
});

describe("GqlRateWindow", () => {
  it("lets everything through before it has seen a window", () => {
    const { w } = windowAt();
    expect(w.allow("cf", "background")).toEqual({ ok: true });
    expect(w.low("cf")).toBe(false);
    expect(w.status()).toEqual([]);
  });

  it("keeps the budget's floors: background > 40 %, visible > 10 %, interactive > 0", () => {
    const { w } = windowAt();
    w.observe("cf", seen(300, 300), 200);
    expect(w.allow("cf", "background")).toEqual({ ok: true });

    w.observe("cf", seen(400, 200), 200); // 33 %
    expect(w.allow("cf", "background")).toEqual({
      ok: false,
      retryAfterSeconds: 300,
    });
    expect(w.allow("cf", "visible")).toEqual({ ok: true });

    w.observe("cf", seen(550, 50), 200); // 8 %
    expect(w.allow("cf", "visible")).toMatchObject({ ok: false });
    expect(w.allow("cf", "interactive")).toEqual({ ok: true });

    w.observe("cf", seen(600, 0), 200);
    expect(w.allow("cf", "interactive")).toMatchObject({ ok: false });
  });

  it("is low at or under the background floor", () => {
    const { w } = windowAt();
    w.observe("cf", seen(359, 241), 200);
    expect(w.low("cf")).toBe(false);
    w.observe("cf", seen(360, 240), 200);
    expect(w.low("cf")).toBe(true);
  });

  it("opens again once the window has rolled over", () => {
    const { w, advance } = windowAt();
    w.observe("cf", seen(600, 0, 30), 200);
    expect(w.allow("cf", "interactive")).toEqual({
      ok: false,
      retryAfterSeconds: 30,
    });
    advance(30_000);
    expect(w.allow("cf", "background")).toEqual({ ok: true });
    expect(w.low("cf")).toBe(false);
  });

  it("a 429 empties the window until its reset, or a minute without one", () => {
    const { w, advance } = windowAt();
    w.observe("cf", null, 429);
    expect(w.allow("cf", "interactive")).toEqual({
      ok: false,
      retryAfterSeconds: 60,
    });
    advance(60_000);
    expect(w.allow("cf", "interactive")).toEqual({ ok: true });

    w.observe("fastly", seen(600, 3, 12), 429);
    expect(w.allow("fastly", "interactive")).toEqual({
      ok: false,
      retryAfterSeconds: 12,
    });
  });

  it("a 429 without a reset holds the window even after an old reset has passed", () => {
    const { w, advance } = windowAt();
    w.observe("cf", seen(10, 590, 30), 200);
    advance(45_000); // that window's reset is 15 s gone
    w.observe("cf", null, 429);
    expect(w.allow("cf", "interactive")).toEqual({
      ok: false,
      retryAfterSeconds: 60,
    });
    advance(59_000);
    expect(w.allow("cf", "interactive")).toMatchObject({ ok: false });
    advance(1_000);
    expect(w.allow("cf", "interactive")).toEqual({ ok: true });
  });

  it("a 429 whose reset says 0 still holds the window a minute", () => {
    const { w } = windowAt();
    w.observe("cf", seen(600, 0, 0), 429);
    expect(w.allow("cf", "interactive")).toEqual({
      ok: false,
      retryAfterSeconds: 60,
    });
  });

  it("counts each host on its own", () => {
    const { w } = windowAt();
    w.observe("cf", seen(590, 10), 200);
    expect(w.allow("cf", "visible")).toMatchObject({ ok: false });
    expect(w.allow("fastly", "background")).toEqual({ ok: true });
  });

  it("ignores a response without headers", () => {
    const { w } = windowAt();
    w.observe("cf", seen(100, 500), 200);
    w.observe("cf", null, 403);
    expect(w.status()).toEqual([
      { host: "cf", limit: 600, remaining: 500, resetInSec: 300 },
    ]);
  });

  it("reports each host it has seen, with the seconds to its reset", () => {
    const { w, advance } = windowAt();
    w.observe("cf", seen(128, 472, 38), 200);
    w.observe("fastly", seen(1, 599, 299), 200);
    advance(8_000);
    expect(w.status()).toEqual([
      { host: "cf", limit: 600, remaining: 472, resetInSec: 30 },
      { host: "fastly", limit: 600, remaining: 599, resetInSec: 291 },
    ]);
    advance(30_000);
    expect(w.status()[0]).toEqual({ host: "cf", limit: 600 });
  });
});

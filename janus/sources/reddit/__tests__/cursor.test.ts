import { readFileSync } from "fs";
import { join } from "path";

import {
  b64decode,
  b64encode,
  gqlAfter,
  gqlNextCursor,
  jsonAfter,
  parseCursor,
  tagCursor,
} from "../cursor";

// endCursors copied from the live fixtures, and what each route makes of them.
const cases = JSON.parse(
  readFileSync(
    join(__dirname, "../__fixtures__/gql/_integration-cursor-cases.json"),
    "utf8",
  ),
);

describe("gqlNextCursor", () => {
  it.each<[string, any]>(cases.nextCursorCases.map((c: any) => [c.fixture, c]))(
    "%s",
    (_fixture, c) => {
      expect(gqlNextCursor(c.endCursor, { hasNextPage: c.hasNextPage })).toBe(
        c.expectedNextCursor ?? undefined,
      );
    },
  );

  it("ends the list when a page had no items", () => {
    expect(gqlNextCursor("dDNfMXhoa296ZQ==", { itemCount: 0 })).toBeUndefined();
    expect(gqlNextCursor("dDNfMXhoa296ZQ==", { itemCount: 7 })).toBe(
      "t3_1xhkoze",
    );
  });
});

describe("parseCursor", () => {
  it.each<[string, any]>(
    cases.parseCases.map((c: any) => [String(c.cursor), c]),
  )("%s", (_label, c) => {
    const parsed = parseCursor(c.cursor ?? undefined);
    if (c.parsed === null) expect(parsed).toBeUndefined();
    else expect(parsed).toEqual({ raw: String(c.cursor), ...c.parsed });
  });

  it("reads an empty cursor as none", () => {
    expect(parseCursor("")).toBeUndefined();
  });

  it("round-trips every tag", () => {
    for (const tag of ["j", "p", "w", "g", "gqo", "gqs"] as const)
      expect(parseCursor(tagCursor(tag, "x:y"))).toMatchObject({
        tag,
        value: "x:y",
      });
  });
});

describe("gqlAfter and jsonAfter", () => {
  it.each<[string, any]>(cases.gqlAfterCases.map((c: any) => [c.cursor, c]))(
    "gqlAfter %s",
    (cursor, c) => {
      expect(gqlAfter(parseCursor(cursor))).toBe(c.gqlAfter ?? undefined);
    },
  );

  it("gives JSON neutral, legacy and j: cursors, nothing else", () => {
    const after = (c: string | number) => jsonAfter(parseCursor(c));
    expect(after("t3_1xhkoze")).toBe("t3_1xhkoze");
    expect(after("j:t3_abc")).toBe("t3_abc");
    expect(after("abc")).toBe("abc");
    expect(after("g:MzQ=")).toBeUndefined();
    expect(after("p:dDNfMXhoa296ZQ==")).toBeUndefined();
    expect(after('gqo:{"p":"t3_x"}')).toBeUndefined();
    expect(jsonAfter(undefined)).toBeUndefined();
  });

  it("never gives the app API a legacy or merged cursor", () => {
    expect(gqlAfter(parseCursor("abc"))).toBeUndefined();
    expect(gqlAfter(parseCursor("gqs:c:dDFf"))).toBeUndefined();
    expect(gqlAfter(undefined)).toBeUndefined();
  });
});

describe("base64", () => {
  it("matches the standard encoding, padded", () => {
    for (const s of ["", "t", "t3", "t3_", "t3_zgkubx", "t1_opmb3vk", "34"])
      expect(b64encode(s)).toBe(Buffer.from(s).toString("base64"));
  });

  it("round-trips with and without padding", () => {
    expect(b64decode("dDFfb3BtYjN2aw==")).toBe("t1_opmb3vk");
    expect(b64decode("dDFfb3BtYjN2aw")).toBe("t1_opmb3vk");
    expect(b64decode("dDNfemdrdWJ4")).toBe("t3_zgkubx");
    expect(b64decode(b64encode("sortcell"))).toBe("sortcell");
  });

  it("refuses what isn't base64 of ASCII", () => {
    expect(b64decode("%%%")).toBeUndefined();
    expect(b64decode("abcde")).toBeUndefined();
    expect(b64decode("/w==")).toBeUndefined();
  });
});

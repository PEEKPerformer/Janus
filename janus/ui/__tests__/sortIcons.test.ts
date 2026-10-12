import { sortIcon } from "../sortIcons";
import { COMMENT_SORTS, POST_SORTS } from "../screens/settings/options";

describe("sortIcon", () => {
  it("gives every Settings sort option the feed sort sheet's glyph", () => {
    for (const o of [...POST_SORTS, ...COMMENT_SORTS]) {
      expect(o.icon).toBe(sortIcon(o.id));
      expect(o.icon).not.toBe("swap-vertical-outline"); // none fall through
    }
  });

  it("matches ids case-insensitively and treats Reddit's confidence as Best", () => {
    expect(sortIcon("TopAll".slice(0, 3))).toBe(sortIcon("top"));
    expect(sortIcon("Hot")).toBe("flame-outline");
    expect(sortIcon("confidence")).toBe(sortIcon("best"));
    expect(sortIcon("whatever")).toBe("swap-vertical-outline");
  });
});

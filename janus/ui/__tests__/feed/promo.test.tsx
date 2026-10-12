import { act, renderHook } from "@testing-library/react-native";

import { useFailureBanner } from "../../screens/feed/useFailureBanner";
import { FEED_ROUTE_CAPS } from "../../screens/feed/feedRoute";
import { usePromoSlot } from "../../screens/feed/usePromoSlot";
import { hasSeenHint, markHintSeen, resetHints } from "../../../app/hints";
import { setPangramState } from "../../../app/pangramModel";
import { DEFAULT_CHOICES, type FirstRunState } from "../../../app/firstRun";
import { ForbiddenError, NetworkError } from "../../../core/errors";
import type { SourceFailure } from "../../feedFailures";
import type { Post } from "../../../core/model";

const legacy: FirstRunState = {
  v: 1,
  status: "legacy",
  interruptedLaunches: 0,
  launchesSinceDone: 0,
  choices: DEFAULT_CHOICES,
};
const slot = (over: {
  caps: (typeof FEED_ROUTE_CAPS)["root"];
  [k: string]: unknown;
}) => ({
  scope: "lemmy" as const,
  approvalReady: false,
  galleryOfferVisible: false,
  redditIsGuest: true,
  longPressTipSeen: false,
  firstRun: legacy,
  ...over,
});

describe("usePromoSlot", () => {
  beforeEach(() => {
    resetHints();
    setPangramState({ phase: "none" });
  });

  it("pitches AI Lens on the root until dismissed; never on a Community screen", () => {
    const root = renderHook(() =>
      usePromoSlot(slot({ caps: FEED_ROUTE_CAPS.root })),
    );
    expect(root.result.current.kind).toBe("aiHero");
    act(() => root.result.current.dismissHero());
    expect(hasSeenHint("aiLens.hero")).toBe(true);
    expect(root.result.current.kind).toBe("tip");

    resetHints();
    const pushed = renderHook(() =>
      usePromoSlot(
        slot({ caps: FEED_ROUTE_CAPS.community, approvalReady: true }),
      ),
    );
    expect(pushed.result.current.kind).toBeNull();
  });

  it("a signed-out Reddit outside the Lemmy scope gets the Add Reddit card first; it retires live", () => {
    const { result } = renderHook(() =>
      usePromoSlot(slot({ caps: FEED_ROUTE_CAPS.root, scope: "all" })),
    );
    expect(result.current.kind).toBe("addReddit");
    act(() => markHintSeen("feed.addReddit"));
    expect(result.current.kind).toBe("aiHero");
  });

  it("the gallery offer is the only promo on a Community screen", () => {
    const { result } = renderHook(() =>
      usePromoSlot(
        slot({
          caps: FEED_ROUTE_CAPS.community,
          scope: "all",
          galleryOfferVisible: true,
        }),
      ),
    );
    expect(result.current.kind).toBe("gallery");
  });

  it("an installed model retires the pitch", () => {
    setPangramState({ phase: "ready" });
    const { result } = renderHook(() =>
      usePromoSlot(
        slot({ caps: FEED_ROUTE_CAPS.root, longPressTipSeen: true }),
      ),
    );
    expect(result.current.kind).toBeNull();
  });
});

describe("useFailureBanner", () => {
  const f = (key: string, error: Error, source: "reddit" | "lemmy") =>
    ({
      key,
      source,
      instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
      guest: true,
      error,
    }) as SourceFailure;
  const items = [{ source: "lemmy" }] as Post[];
  type P = { failures: SourceFailure[]; offline: boolean };

  it("dismisses by signature and reappears when the signature changes", () => {
    const reddit = f("reddit", new ForbiddenError(), "reddit");
    const { result, rerender } = renderHook(
      (p: P) => useFailureBanner({ ...p, items }),
      { initialProps: { failures: [reddit], offline: false } },
    );
    expect(result.current.visible).toBe(true);
    expect(result.current.redditGuestBlocked).toBe(true);
    expect(result.current.count).toBe(1);
    expect(result.current.message).not.toBe("");
    act(() => result.current.dismiss());
    expect(result.current.visible).toBe(false);
    expect(result.current.message).toBe("");
    // Same failures again (a reload): still dismissed.
    rerender({ failures: [{ ...reddit }], offline: false });
    expect(result.current.visible).toBe(false);
    // A new failing source: back.
    rerender({
      failures: [reddit, f("lemmy.ml", new NetworkError("x"), "lemmy")],
      offline: false,
    });
    expect(result.current.visible).toBe(true);
    expect(result.current.count).toBe(2);
  });

  it("hidden offline or with no failures", () => {
    const { result, rerender } = renderHook(
      (p: P) => useFailureBanner({ ...p, items }),
      {
        initialProps: {
          failures: [f("r", new ForbiddenError(), "reddit")],
          offline: true,
        },
      },
    );
    expect(result.current.visible).toBe(false);
    rerender({ failures: [], offline: false });
    expect(result.current.visible).toBe(false);
  });
});

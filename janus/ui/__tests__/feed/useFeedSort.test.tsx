import { useEffect } from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useFeedSort } from "../../screens/feed/useFeedSort";
import {
  __resetCommunityPrefs,
  getCommunityPostSort,
  getCommunitySort,
  preloadCommunityPrefs,
  setCommunityPostSort,
  setCommunitySort,
} from "../../../app/communityPrefs";
import type { SortOption } from "../../../core/capabilities";
import type { Community } from "../../../core/model";

const HOT = { id: "hot", label: "Hot" } as SortOption;
const NEW = { id: "new", label: "New" } as SortOption;
const TOP = { id: "top", label: "Top", needsTimeWindow: true } as SortOption;
const RISING = { id: "rising", label: "Rising" } as SortOption;

const tech = { id: "lemmy:lemmy.world:community:7" } as Community;

type P = {
  feedSorts: readonly SortOption[];
  community: Community | null;
  defaultPostSort: string;
  rememberCommunitySort: boolean;
  feedScope?: "all" | "reddit" | "lemmy";
};

function setup(initial: P) {
  return renderHook(
    (p: P) =>
      useFeedSort({
        feedSorts: p.feedSorts,
        community: p.community,
        resetKeys: {
          feedScope: p.feedScope ?? "all",
          effectiveMode: "all",
          communityId: p.community?.id,
          multiId: undefined,
          groupId: undefined,
        },
        settings: {
          defaultPostSort: p.defaultPostSort as any,
          rememberCommunitySort: p.rememberCommunitySort,
          topTimeWindow: "day",
        },
      }),
    { initialProps: initial },
  );
}

beforeEach(() => __resetCommunityPrefs());

describe("useFeedSort", () => {
  it("resolves the default sort when offered, else the first", () => {
    expect(
      setup({
        feedSorts: [HOT, NEW],
        community: null,
        defaultPostSort: "new",
        rememberCommunitySort: false,
      }).result.current.sort,
    ).toBe("new");
    const other = setup({
      feedSorts: [HOT, NEW],
      community: null,
      defaultPostSort: "controversial",
      rememberCommunitySort: false,
    });
    expect(other.result.current.sort).toBe("hot");
    expect(other.result.current.label).toBe("Hot");
    expect(other.result.current.a11yLabel).toBe("Sort: Hot");
    expect(other.result.current.timeWindow).toBeUndefined();
  });

  it("a community's remembered sort lands asynchronously when the store isn't read yet", async () => {
    await setCommunitySort(tech.id, "post", "new");
    __resetCommunityPrefs(); // a cold launch: only the disk knows
    const { result } = setup({
      feedSorts: [HOT, NEW],
      community: tech,
      defaultPostSort: "hot",
      rememberCommunitySort: true,
    });
    expect(result.current.sort).toBe("hot");
    await waitFor(() => expect(result.current.sort).toBe("new"));
  });

  it("switching feeds changes the sort in the same render: one request, not two", async () => {
    await setCommunityPostSort(tech.id, "new");
    const seen: string[] = [];
    const { rerender } = renderHook(
      ({ community }: { community: Community | null }) => {
        const s = useFeedSort({
          feedSorts: [HOT, NEW],
          community,
          resetKeys: {
            feedScope: "all",
            effectiveMode: "all",
            communityId: community?.id,
            multiId: undefined,
            groupId: undefined,
          },
          settings: {
            defaultPostSort: "hot",
            rememberCommunitySort: true,
            topTimeWindow: "day",
          },
        });
        // What useFeed keys its request on, per committed render.
        useEffect(() => {
          seen.push(`${community?.id ?? "home"} ${s.sort}`);
        }, [community?.id, s.sort]);
      },
      { initialProps: { community: tech as Community | null } },
    );
    rerender({ community: null });
    rerender({ community: tech });
    await act(async () => {});
    expect(seen).toEqual([`${tech.id} new`, "home hot", `${tech.id} new`]);
  });

  it("a community reopens on its remembered time range; other feeds on the default", async () => {
    await preloadCommunityPrefs();
    const props: P = {
      feedSorts: [HOT, TOP],
      community: tech,
      defaultPostSort: "top",
      rememberCommunitySort: true,
    };
    const first = setup(props);
    expect(first.result.current.label).toBe("Top · Today");
    const pick = (label: string) => {
      act(() => first.result.current.sortSheet.items[1].onPress());
      act(() =>
        first.result.current.windowSheet.items
          .find((i) => i.label === label)!
          .onPress(),
      );
    };
    pick("All Time");
    expect(first.result.current.label).toBe("Top · All time");
    // Picking Top again: the range in use is the checked one.
    act(() => first.result.current.sortSheet.items[1].onPress());
    expect(
      first.result.current.windowSheet.items
        .filter((i) => i.selected)
        .map((i) => i.label),
    ).toEqual(["All Time"]);

    // The range doesn't follow you to the next community or home…
    const other = { id: "lemmy:lemmy.world:community:8" } as Community;
    first.rerender({ ...props, community: other });
    expect(first.result.current.label).toBe("Top · Today");
    first.rerender({ ...props, community: null });
    expect(first.result.current.label).toBe("Top · Today");

    // …and it's there when you come back, also from a new screen.
    await waitFor(async () =>
      expect(await getCommunityPostSort(tech.id)).toEqual({
        sort: "top",
        window: "all",
      }),
    );
    first.rerender(props);
    expect(first.result.current.label).toBe("Top · All time");
    expect(setup(props).result.current.timeWindow).toBe("all");
    // Off: it opens on the defaults again.
    expect(
      setup({ ...props, rememberCommunitySort: false }).result.current
        .timeWindow,
    ).toBe("day");
  });

  it("a remembered sort that resolves after the feed changed is dropped (alive guard)", async () => {
    await setCommunitySort(tech.id, "post", "new");
    const { result, rerender } = setup({
      feedSorts: [HOT, NEW],
      community: tech,
      defaultPostSort: "hot",
      rememberCommunitySort: true,
    });
    // Leave the community before the lookup resolves.
    rerender({
      feedSorts: [HOT, NEW],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: true,
    });
    await act(async () => {});
    expect(result.current.sort).toBe("hot");
  });

  it("a sort the context stops offering snaps back (render-time + persisted)", () => {
    const { result, rerender } = setup({
      feedSorts: [HOT, RISING],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    act(() => result.current.sortSheet.items[1].onPress());
    expect(result.current.sort).toBe("rising");
    rerender({
      feedSorts: [HOT, NEW],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    expect(result.current.sort).toBe("hot");
    // Persisted: the old choice doesn't come back with the old sorts.
    rerender({
      feedSorts: [HOT, RISING],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    expect(result.current.sort).toBe("hot");
  });

  it("changing the default sort doesn't reset the current feed (S5)", () => {
    const { result, rerender } = setup({
      feedSorts: [HOT, NEW, TOP],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    act(() => result.current.sortSheet.items[1].onPress());
    rerender({
      feedSorts: [HOT, NEW, TOP],
      community: null,
      defaultPostSort: "top",
      rememberCommunitySort: false,
    });
    expect(result.current.sort).toBe("new");
    // …but the next reset (a scope change) uses the new default.
    rerender({
      feedSorts: [HOT, NEW, TOP],
      community: null,
      defaultPostSort: "top",
      rememberCommunitySort: false,
      feedScope: "lemmy",
    });
    expect(result.current.sort).toBe("top");
  });

  it("choosing a sort persists for a community only when remembering", async () => {
    const remember = setup({
      feedSorts: [HOT, NEW],
      community: tech,
      defaultPostSort: "hot",
      rememberCommunitySort: true,
    });
    await act(async () => {});
    act(() => remember.result.current.sortSheet.items[1].onPress());
    await waitFor(async () =>
      expect(await getCommunitySort(tech.id, "post")).toBe("new"),
    );

    const other = { id: "lemmy:lemmy.world:community:8" } as Community;
    const forget = setup({
      feedSorts: [HOT, NEW],
      community: other,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    act(() => forget.result.current.sortSheet.items[1].onPress());
    expect(forget.result.current.sort).toBe("new");
    await act(async () => {});
    expect(await getCommunitySort(other.id, "post")).toBeUndefined();
  });

  it("a windowed sort opens the window sheet first and applies both together", () => {
    const { result } = setup({
      feedSorts: [HOT, TOP],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    act(() => result.current.sortSheet.open());
    expect(result.current.sortSheet.visible).toBe(true);
    expect(result.current.sortSheet.items[1].subtitle).toBe(
      "Choose a time window next",
    );
    act(() => result.current.sortSheet.items[1].onPress());
    expect(result.current.windowSheet.visible).toBe(true);
    expect(result.current.windowSheet.title).toBe("Top of…");
    expect(result.current.sort).toBe("hot"); // nothing applied yet
    // No window is checked while picking for a pending sort.
    expect(result.current.windowSheet.items.some((i) => i.selected)).toBe(
      false,
    );

    const week = result.current.windowSheet.items.find(
      (i) => i.label === "This Week",
    )!;
    act(() => week.onPress());
    expect(result.current.sort).toBe("top");
    expect(result.current.timeWindow).toBe("week");
    expect(result.current.label).toBe("Top · Week");
    expect(result.current.a11yLabel).toBe("Sort: Top, This Week");
  });

  it("dismissing the window sheet keeps the old sort", () => {
    const { result } = setup({
      feedSorts: [HOT, TOP],
      community: null,
      defaultPostSort: "hot",
      rememberCommunitySort: false,
    });
    act(() => result.current.sortSheet.items[1].onPress());
    act(() => {
      result.current.windowSheet.close();
      result.current.windowSheet.onDismissed();
    });
    expect(result.current.windowSheet.visible).toBe(false);
    expect(result.current.sort).toBe("hot");
    expect(result.current.windowSheet.title).toBe("Hot of…");
  });
});

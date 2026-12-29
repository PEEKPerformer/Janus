import { useCallback, useState } from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useFeedViewMode } from "../../screens/feed/useFeedViewMode";
import {
  __resetCommunityPrefs,
  getCommunityView,
  setCommunityView,
} from "../../../app/communityPrefs";
import type { JanusSettings } from "../../../app/settingsStore";
import type { SettingsPatch } from "../../SettingsContext";
import type { Community } from "../../../core/model";
import { settle } from "../testUtils";

const community = { id: "lemmy:lemmy.world:community:7" } as Community;

type P = {
  community: Community | null;
  feedKey?: `group:${string}` | `multi:${string}`;
  postLayout: JanusSettings["postLayout"];
  defaultFeedView: JanusSettings["defaultFeedView"];
};

function setup(initial: P, homeFeedView: JanusSettings["homeFeedView"] = null) {
  const set = jest.fn();
  // Home's choice is a setting: play its store, the rest stays a prop.
  const hook = renderHook(
    (p: P) => {
      const [home, setHome] = useState(homeFeedView);
      const write = useCallback((patch: SettingsPatch) => {
        set(patch);
        const v = (patch as Partial<JanusSettings>).homeFeedView;
        if (v !== undefined) setHome(v);
      }, []);
      return useFeedViewMode({ ...p, homeFeedView: home, set: write });
    },
    { initialProps: initial },
  );
  return { ...hook, set };
}

beforeEach(() => __resetCommunityPrefs());

describe("useFeedViewMode", () => {
  it("home follows defaultFeedView", async () => {
    const { result, rerender } = setup({
      community: null,
      postLayout: "compact",
      defaultFeedView: "list",
    });
    expect(result.current.viewMode).toBe("list");
    expect(result.current.layout).toBe("compact");
    rerender({
      community: null,
      postLayout: "compact",
      defaultFeedView: "gallery",
    });
    expect(result.current.viewMode).toBe("gallery");
    expect(result.current.layout).toBe("gallery");
    await settle();
  });

  it("home remembers its own choice, over the default", async () => {
    const props: P = {
      community: null,
      postLayout: "compact",
      defaultFeedView: "list",
    };
    const { result, set } = setup(props);
    act(() => result.current.chooseLayout("gallery"));
    expect(set).toHaveBeenCalledWith({ homeFeedView: "gallery" });
    expect(result.current.viewMode).toBe("gallery");
    // The next launch: right from the first render.
    expect(setup(props, "gallery").result.current.viewMode).toBe("gallery");
    await settle();
  });

  it("a multireddit's choice is its own: home and other feeds keep theirs", async () => {
    const home: P = {
      community: null,
      postLayout: "compact",
      defaultFeedView: "list",
    };
    const pics: P = { ...home, feedKey: "multi:pics" };
    const { result, rerender, set } = setup(pics);
    await settle();
    act(() => result.current.chooseLayout("gallery"));
    expect(result.current.viewMode).toBe("gallery");
    expect(set).not.toHaveBeenCalled();
    rerender(home);
    expect(result.current.viewMode).toBe("list");
    rerender({ ...home, feedKey: "group:news" });
    expect(result.current.viewMode).toBe("list");
    rerender(pics);
    expect(result.current.viewMode).toBe("gallery");
    await waitFor(async () =>
      expect(await getCommunityView("multi:pics")).toBe("gallery"),
    );
    // Another screen, straight away.
    expect(setup(pics).result.current.viewMode).toBe("gallery");
    await settle();
  });

  it("a community's remembered view wins over the default", async () => {
    await setCommunityView(community.id, "gallery");
    const { result } = setup({
      community,
      postLayout: "comfortable",
      defaultFeedView: "list",
    });
    await waitFor(() => expect(result.current.viewMode).toBe("gallery"));
  });

  it("choosing a layout in a community remembers it there, not globally", async () => {
    const { result, set } = setup({
      community,
      postLayout: "comfortable",
      defaultFeedView: "list",
    });
    expect(result.current.layout).toBe("cards");
    act(() => result.current.chooseLayout("gallery"));
    expect(result.current.viewMode).toBe("gallery");
    // Gallery keeps the card density: no postLayout write.
    expect(set).not.toHaveBeenCalled();
    expect(result.current.density).toBe("comfortable");
    await waitFor(async () =>
      expect(await getCommunityView(community.id)).toBe("gallery"),
    );
  });

  it("Cards/Compact write the live postLayout and leave the gallery", async () => {
    const { result, set, rerender } = setup({
      community: null,
      postLayout: "compact",
      defaultFeedView: "gallery",
    });
    act(() => result.current.chooseLayout("cards"));
    expect(set).toHaveBeenCalledWith({ postLayout: "comfortable" });
    expect(result.current.viewMode).toBe("list");
    // The setting lands: now Cards; re-choosing it is a no-op.
    rerender({
      community: null,
      postLayout: "comfortable",
      defaultFeedView: "gallery",
    });
    set.mockClear();
    act(() => result.current.chooseLayout("cards"));
    expect(set).not.toHaveBeenCalled();
    act(() => result.current.chooseLayout("compact"));
    expect(set).toHaveBeenCalledWith({ postLayout: "compact" });
    await settle();
  });

  it("applyView is stable while the community id holds", async () => {
    const { result, rerender } = setup({
      community,
      postLayout: "compact",
      defaultFeedView: "list",
    });
    const first = result.current.applyView;
    rerender({
      community: { ...community } as Community,
      postLayout: "comfortable",
      defaultFeedView: "list",
    });
    expect(result.current.applyView).toBe(first);
    await settle();
  });
});

import React from "react";
import { Keyboard } from "react-native";
import { screen, fireEvent, waitFor } from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";
import { SearchScreen } from "../screens/SearchScreen";
import { RateLimitError } from "../../core/errors";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";

const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const props = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};

describe("SearchScreen", () => {
  it("debounce-searches the scoped source and shows post results", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });

    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(search).toHaveBeenCalledWith("cats", "posts", expect.anything());
  });

  it("switches scope to communities and opens one", async () => {
    const community: any = {
      id: "lemmy:lemmy.world:community:1",
      dedupKey: "dk",
      source: "lemmy" as const,
      instance: "lemmy.world",
      name: "cats",
      handle: "cats@lemmy.world",
      subscriberCount: 1234,
      subscription: "none" as const,
      isNSFW: false,
      isModerator: false,
      postingRestrictedToMods: false,
      permalinkRoute: { kind: "community" as const, params: {} },
      ext: { source: "lemmy" as const, apId: "x", local: true },
    };
    const search = jest.fn(async (_q: string, kind: string) => ({
      items: kind === "communities" ? [community] : [],
    }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });

    fireEvent.press(screen.getByLabelText("Communities"));
    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    expect(await screen.findByText("cats@lemmy.world")).toBeTruthy();
    expect(search).toHaveBeenCalledWith(
      "cats",
      "communities",
      expect.anything(),
    );

    // A36: the row says what it is (handle + spoken members), not "Open …".
    fireEvent.press(
      screen.getByLabelText("cats@lemmy.world, 1.2 thousand members"),
    );
    // X2: pushed on top of Search, so back returns to the results.
    expect(mockNavigation.push).toHaveBeenCalledWith("Community", {
      community,
    });
  });

  it("switching tabs with results up never draws one kind of row as another", async () => {
    const community: any = {
      id: "lemmy:lemmy.world:community:1",
      dedupKey: "dk",
      source: "lemmy",
      instance: "lemmy.world",
      name: "cats",
      handle: "cats@lemmy.world",
      subscriberCount: 1234,
    };
    const user: any = {
      id: "lemmy:lemmy.world:user:9",
      dedupKey: "u9",
      source: "lemmy",
      instance: "lemmy.world",
      username: "catlady",
      handle: "catlady@lemmy.world",
      postScore: 3,
    };
    const byKind: Record<string, unknown[]> = {
      posts,
      communities: [community],
      users: [user],
    };
    const search = jest.fn(async (_q: string, kind: string) => ({
      items: byKind[kind],
    }));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ lemmy: { search } as any }),
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    await screen.findByText("A local image post");
    const row = {
      Posts: "A local image post",
      Communities: "cats@lemmy.world",
      People: "catlady@lemmy.world",
    };
    // Both ways round: community/user rows drawn as post cards used to throw.
    for (const tab of [
      "Communities",
      "Posts",
      "People",
      "Posts",
      "Communities",
      "People",
    ] as const) {
      fireEvent.press(screen.getByRole("tab", { name: tab }));
      for (const [other, text] of Object.entries(row))
        if (other !== tab) expect(screen.queryByText(text)).toBeNull();
      expect(await screen.findByText(row[tab])).toBeTruthy();
    }
  });

  it("opens a result on the first tap, with the keyboard still up", async () => {
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    const search = jest.fn(async () => ({ items: posts }));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ lemmy: { search } }),
      initialScope: "lemmy",
    });
    expect(screen.getByTestId("search-input").props.autoFocus).toBe(true);
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    const row = await screen.findByText("A local image post");
    // RN's default ("never") eats the first touch to hide the keyboard.
    const list = screen.UNSAFE_getByType(FlashList);
    expect(list.props.keyboardShouldPersistTaps).toBe("handled");
    fireEvent.press(row);
    expect(dismiss).toHaveBeenCalled();
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Post", {
      post: posts[0],
    });
    dismiss.mockRestore();
  });

  it("opened with a query, shows its results without raising the keyboard", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    renderWithAdapters(
      <SearchScreen {...props} route={mockRoute({ query: "cats" }) as any} />,
      {
        adapters: makeAdapters({ lemmy: { search } }),
        initialScope: "lemmy",
      },
    );
    expect(screen.getByTestId("search-input").props.autoFocus).toBe(false);
    expect(await screen.findByText("A local image post")).toBeTruthy();
  });

  it("goes straight to a typed address, even while search is refused", async () => {
    mockNavigation.push.mockClear();
    mockNavigation.navigate.mockClear();
    const search = jest.fn(async () => {
      throw new RateLimitError(30);
    });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ reddit: { search } }),
      initialSource: "reddit",
    });
    const input = screen.getByTestId("search-input");
    fireEvent.changeText(input, "r/pics");
    fireEvent.press(await screen.findByText("Go to r/pics"));
    await settle();
    expect(mockNavigation.push).toHaveBeenCalledWith("Community", {
      community: expect.objectContaining({
        id: "reddit:www.reddit.com:community:pics",
        handle: "r/pics",
      }),
    });
    // Return goes there too.
    fireEvent.changeText(input, "u/spez");
    fireEvent(input, "submitEditing");
    await settle();
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Profile", {
      userId: "reddit:www.reddit.com:user:spez",
      source: "reddit",
      handle: "u/spez",
    });
    // A plain word is only an address on the tab that says what it names.
    fireEvent.changeText(input, "spez");
    await waitFor(() =>
      expect(screen.queryAllByTestId("jump-row").length).toBe(0),
    );
    fireEvent.press(screen.getByRole("tab", { name: "People" }));
    expect(screen.getByText("Go to u/spez")).toBeTruthy();
    fireEvent.press(screen.getByRole("tab", { name: "Communities" }));
    expect(screen.getByText("Go to r/spez")).toBeTruthy();
    await settle();
  });

  it("shows trending communities in the Communities tab before typing", async () => {
    const community: any = {
      id: "lemmy:lemmy.world:community:7",
      dedupKey: "dk7",
      source: "lemmy",
      instance: "lemmy.world",
      name: "trendingcomm",
      handle: "trendingcomm@lemmy.world",
      subscriberCount: 9000,
      subscription: "none",
      isNSFW: false,
      isModerator: false,
      postingRestrictedToMods: false,
      permalinkRoute: { kind: "community", params: {} },
      ext: { source: "lemmy", apId: "x", local: true },
    };
    const getTrendingCommunities = jest.fn(async () => [community]);
    const adapters = makeAdapters({ lemmy: { getTrendingCommunities } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });

    fireEvent.press(screen.getByLabelText("Communities"));
    expect(await screen.findByText("Trending communities")).toBeTruthy();
    expect(screen.getByText("trendingcomm@lemmy.world")).toBeTruthy();
    expect(getTrendingCommunities).toHaveBeenCalled();
  });

  it("labels a Reddit user's total as karma when no comment karma came with it", async () => {
    const user = (name: string, commentScore?: number): any => ({
      id: `reddit:www.reddit.com:user:${name}`,
      dedupKey: name,
      source: "reddit" as const,
      instance: "www.reddit.com",
      username: name,
      handle: `u/${name}`,
      postScore: 1500,
      commentScore,
      permalinkRoute: { kind: "user" as const, params: {} },
      ext: { source: "reddit" as const },
    });
    const search = jest.fn(async (_q: string, kind: string) => ({
      // The app API's search: one total. The JSON route's: post karma.
      items: kind === "users" ? [user("total"), user("split", 20)] : [],
    }));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ reddit: { search } }),
      initialSource: "reddit",
    });

    fireEvent.press(screen.getByLabelText("People"));
    fireEvent.changeText(screen.getByLabelText("Search"), "spez");
    expect(
      await screen.findByLabelText("u/total, 1.5 thousand karma"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("u/split, 1.5 thousand post karma"),
    ).toBeTruthy();
    expect(screen.getByText("1.5k karma")).toBeTruthy();
    expect(screen.getByText("1.5k post karma")).toBeTruthy();
  });

  it("searches both sources in All scope", async () => {
    const redditPost = {
      ...posts[0],
      id: "reddit:www.reddit.com:post:z",
      source: "reddit" as const,
      title: "A reddit hit",
    };
    const redditSearch = jest.fn(async () => ({ items: [redditPost] }));
    const lemmySearch = jest.fn(async () => ({ items: [posts[0]] }));
    const adapters = makeAdapters({
      reddit: { search: redditSearch },
      lemmy: { search: lemmySearch },
    });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "all",
    });

    fireEvent.changeText(screen.getByLabelText("Search"), "kittens");
    expect(await screen.findByText("A reddit hit")).toBeTruthy();
    await waitFor(() => expect(lemmySearch).toHaveBeenCalled());
    expect(redditSearch).toHaveBeenCalled();
  });

  it("says when Reddit failed in an All search instead of dropping it silently", async () => {
    let fail = true;
    const redditPost = {
      ...posts[0],
      id: "reddit:www.reddit.com:post:z",
      source: "reddit" as const,
      title: "A reddit hit",
    };
    const redditSearch = jest.fn(async () => {
      if (fail) throw new RateLimitError(30);
      return { items: [redditPost] };
    });
    const adapters = makeAdapters({
      reddit: { search: redditSearch },
      lemmy: { search: jest.fn(async () => ({ items: [posts[0]] })) },
    });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "all",
    });

    fireEvent.changeText(screen.getByLabelText("Search"), "killshot 2");
    expect(
      await screen.findByText(
        "Reddit isn't loading (rate-limited). Showing Lemmy only.",
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(screen.getByText("A local image post")).toBeTruthy();
    fail = false;
    fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("A reddit hit", {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.queryByTestId("search-partial-failure")).toBeNull();
  });

  it("Top sort exposes the labeled time-window sheet and re-searches", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    await screen.findByText("A local image post");

    // No window control under the default "Relevance" sort.
    expect(screen.queryByLabelText(/Time window:/)).toBeNull();

    // Switch to "Top": the window chip appears (search default = All Time).
    fireEvent.press(screen.getByLabelText("Sort by Top"));
    await waitFor(() =>
      expect(search).toHaveBeenCalledWith(
        "cats",
        "posts",
        expect.objectContaining({ sort: "top", timeWindow: "all" }),
      ),
    );
    expect(screen.getByLabelText(/Time window: All Time/)).toBeTruthy();

    // The labeled sheet (parity with the feed), not a raw tap-to-cycle chip.
    fireEvent.press(screen.getByLabelText(/Time window: All Time/));
    fireEvent.press(screen.getByText("This Week"));
    await waitFor(() =>
      expect(search).toHaveBeenCalledWith(
        "cats",
        "posts",
        expect.objectContaining({ sort: "top", timeWindow: "week" }),
      ),
    );
  });

  it("ignores queries shorter than two characters", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByLabelText("Search"), "a");
    expect(search).not.toHaveBeenCalled();
    await settle();
  });

  it("shows ErrorView when every source fails and retries the search", async () => {
    let fail = true;
    const search = jest.fn(async () => {
      if (fail) throw new Error("boom");
      return { items: posts };
    });
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    expect(await screen.findByText("Something went wrong")).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();

    fail = false;
    fireEvent.press(screen.getByLabelText("Retry"));
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("keeps the field uncontrolled and searches once per typing burst", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    const input = screen.getByTestId("search-input");
    // No `value` prop is pushed back to the native field (keystroke drops).
    expect(input.props.value).toBeUndefined();
    for (const partial of ["l", "li", "lin", "linu", "linux"])
      fireEvent.changeText(input, partial);
    await screen.findByText("A local image post");
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith("linux", "posts", expect.anything());
  });

  it("announces the result count and has a Search heading (A21)", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    expect(screen.getByRole("header", { name: "Search" })).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    await screen.findByText("A local image post");
    await waitFor(() =>
      expect(
        (globalThis as { __announcements?: string[] }).__announcements,
      ).toContain(`${posts.length} result${posts.length === 1 ? "" : "s"}`),
    );
  });

  it("announces No results", async () => {
    const search = jest.fn(async () => ({ items: [] }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByTestId("search-input"), "zzzz");
    await screen.findByText("Try different keywords.");
    await waitFor(() =>
      expect(
        (globalThis as { __announcements?: string[] }).__announcements,
      ).toContain("No results"),
    );
  });

  it("Clear empties the native field and the results", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Clear search"));
    await waitFor(() =>
      expect(screen.queryByText("A local image post")).not.toBeOnTheScreen(),
    );
    expect(screen.queryByLabelText("Clear search")).toBeNull();
  });

  it("a search still in flight when the field is cleared never lands (review-wave34 #5)", async () => {
    let answer: (v: { items: unknown[] }) => void = () => {};
    const search = jest.fn(
      () => new Promise<{ items: unknown[] }>((r) => (answer = r)),
    );
    const adapters = makeAdapters({ lemmy: { search } as any });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    await waitFor(() => expect(search).toHaveBeenCalled());
    fireEvent.press(screen.getByLabelText("Clear search"));
    answer({ items: posts });
    await new Promise((r) => setTimeout(r, 450));
    expect(screen.queryByText("A local image post")).toBeNull();
    expect(
      (globalThis as { __announcements?: string[] }).__announcements ?? [],
    ).not.toContainEqual(expect.stringMatching(/results?$/));
  });

  it("uses a 44pt Back button in the header", async () => {
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({}),
      initialScope: "lemmy",
    });
    fireEvent.press(screen.getByLabelText("Back"));
    expect(mockNavigation.goBack).toHaveBeenCalled();
    await settle();
  });
});

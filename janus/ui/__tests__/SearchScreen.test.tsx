import React from "react";
import { Keyboard, ScrollView, StyleSheet, Text } from "react-native";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";
import {
  NavigationContainer,
  createNavigationContainerRef,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SearchScreen } from "../screens/SearchScreen";
import { AdapterProvider } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { RateLimitError } from "../../core/errors";
import { setInAppUrlRouter } from "../links";
import type { Community } from "../../core/model";
import {
  renderWithAdapters,
  makeAdapters,
  makeMockAdapter,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import {
  lemmyCommentsFixture,
  lemmyListFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";

const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const props = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};

const techCommunity = {
  id: "lemmy:lemmy.world:community:7",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
  subscriberCount: 9000,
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
    const searchCommunities = jest.fn(async () => ({ items: [community] }));
    const adapters = makeAdapters({ lemmy: { searchCommunities } });
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });

    fireEvent.press(screen.getByLabelText("Communities"));
    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    expect(await screen.findByText("cats@lemmy.world")).toBeTruthy();
    expect(searchCommunities).toHaveBeenCalledWith("cats", expect.anything());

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
    const search = jest.fn(async (_q: string, kind: string) => ({
      items: kind === "users" ? [user] : posts,
    }));
    const searchCommunities = jest.fn(async () => ({ items: [community] }));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ lemmy: { search, searchCommunities } as any }),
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
    // Coming back to a tab doesn't ask again.
    expect(search).toHaveBeenCalledTimes(2);
    expect(searchCommunities).toHaveBeenCalledTimes(1);
  });

  describe("comments", () => {
    /** A found comment, on the first fixture post. */
    const said = (source: "reddit" | "lemmy" | "hn", text: string): any => ({
      ...mapLemmyComment(
        lemmyCommentsFixture.comments[0],
        posts[0].id,
        "lemmy.world",
      ),
      id: `${source}:x:comment:${text}`,
      dedupKey: `${source}:${text}`,
      source,
      instance: source === "lemmy" ? "lemmy.world" : `www.${source}.com`,
      body: { text },
      context: {
        community: {
          id: `${source}:c`,
          name: "cats",
          handle: `${source}/cats`,
        },
        postTitle: `A ${source} thread`,
      },
    });
    const open = async (over: any, wrap = (ui: any) => ui) => {
      renderWithAdapters(wrap(<SearchScreen {...props} />), {
        adapters: makeAdapters(over),
        initialScope: "all",
      });
      await settle();
      fireEvent.press(screen.getByLabelText("Comments"));
      expect(screen.getByPlaceholderText("Search comments")).toBeTruthy();
      fireEvent.changeText(screen.getByLabelText("Search"), "purring");
    };

    it("finds them on every network, and opens the thread at the one tapped", async () => {
      mockNavigation.navigate.mockClear();
      const reddit = jest.fn(async () => ({
        items: [said("reddit", "purring heals")],
      }));
      const lemmy = jest.fn(async () => ({
        items: [said("lemmy", "purring is loud")],
      }));
      const getPost = jest.fn(async () => posts[0]);
      await open({
        reddit: { search: reddit },
        lemmy: { search: lemmy, getPost },
      });
      await screen.findByText("purring heals");
      expect(reddit).toHaveBeenLastCalledWith(
        "purring",
        "comments",
        // No sort to pick: Reddit's comment search takes none.
        expect.objectContaining({ sort: undefined }),
      );
      expect(screen.queryByLabelText("Sort by New")).toBeNull();
      expect(screen.getByText("A reddit thread")).toBeTruthy();

      fireEvent.press(screen.getByLabelText(/lemmy\/cats.*purring is loud/));
      await waitFor(() =>
        expect(mockNavigation.navigate).toHaveBeenCalledWith("Post", {
          post: posts[0],
          focusCommentId: "lemmy:x:comment:purring is loud",
        }),
      );
      expect(getPost).toHaveBeenCalledWith(posts[0].id);
    });

    it("says who failed while another answered", async () => {
      await open({
        reddit: {
          search: async () => {
            throw new RateLimitError({ retryAfterSec: 60 } as any);
          },
        },
        lemmy: {
          search: async () => ({ items: [said("lemmy", "purring is loud")] }),
        },
      });
      await screen.findByText("purring is loud");
      expect(screen.getByTestId("search-partial-failure")).toBeTruthy();
    });

    it("tapping a row again while its thread opens doesn't ask again", async () => {
      mockNavigation.navigate.mockClear();
      const answers: ((p: unknown) => void)[] = [];
      const getPost = jest.fn(() => new Promise((r) => answers.push(r)));
      await open({
        lemmy: {
          search: async () => ({
            items: [
              said("lemmy", "purring is loud"),
              said("lemmy", "purring is quiet"),
            ],
          }),
          getPost,
        },
      });
      const loud = await screen.findByLabelText(/purring is loud/);
      fireEvent.press(loud);
      fireEvent.press(loud);
      expect(getPost).toHaveBeenCalledTimes(1);
      // Another row is a change of mind, and back again is another.
      fireEvent.press(screen.getByLabelText(/purring is quiet/));
      fireEvent.press(loud);
      expect(getPost).toHaveBeenCalledTimes(3);
      await act(async () => answers.forEach((a) => a(posts[0])));
      const opened = mockNavigation.navigate.mock.calls.filter(
        ([to]) => to === "Post",
      );
      expect(opened).toEqual([
        [
          "Post",
          { post: posts[0], focusCommentId: "lemmy:x:comment:purring is loud" },
        ],
      ]);
      // Once it's open, the row can be opened again.
      fireEvent.press(loud);
      expect(getPost).toHaveBeenCalledTimes(4);
    });

    it("a thread that finishes opening after you searched on stays shut", async () => {
      mockNavigation.navigate.mockClear();
      let answer!: (p: unknown) => void;
      await open({
        lemmy: {
          search: async (_q: string, kind: string) => ({
            items:
              kind === "comments" ? [said("lemmy", "purring is loud")] : [],
          }),
          getPost: () => new Promise((r) => (answer = r)),
        },
      });
      fireEvent.press(await screen.findByLabelText(/purring is loud/));
      fireEvent.press(screen.getByLabelText("Posts"));
      await act(async () => answer(posts[0]));
      expect(mockNavigation.navigate).not.toHaveBeenCalledWith(
        "Post",
        expect.anything(),
      );
    });

    it("leaves out what your filters hide, and says so", async () => {
      await open(
        {
          lemmy: {
            search: async () => ({
              items: [
                said("lemmy", "purring is loud"),
                said("lemmy", "purring about spoilers"),
              ],
            }),
          },
        },
        (ui) => (
          <SettingsProvider
            initial={{
              ...DEFAULT_SETTINGS,
              filters: { ...DEFAULT_SETTINGS.filters, keywords: ["spoilers"] },
            }}
          >
            {ui}
          </SettingsProvider>
        ),
      );
      await screen.findByText("purring is loud");
      expect(screen.queryByText("purring about spoilers")).toBeNull();
      expect(screen.getByText("1 comment hidden by your filters")).toBeTruthy();
    });

    it("Hide NSFW goes by the thread, not just its community", async () => {
      const nsfw = said("lemmy", "purring after dark");
      nsfw.context.postNSFW = true;
      const place = said("lemmy", "purring in a nsfw place");
      place.context.community.nsfw = true;
      await open(
        {
          lemmy: {
            search: async () => ({
              items: [said("lemmy", "purring is loud"), nsfw, place],
            }),
          },
        },
        (ui) => (
          <SettingsProvider initial={{ ...DEFAULT_SETTINGS, hideNsfw: true }}>
            {ui}
          </SettingsProvider>
        ),
      );
      await screen.findByText("purring is loud");
      expect(screen.queryByText("purring after dark")).toBeNull();
      expect(screen.queryByText("purring in a nsfw place")).toBeNull();
      expect(screen.getByText("2 NSFW comments hidden")).toBeTruthy();
    });
  });

  it("the tabs keep their labels whole, and scroll when they don't fit", () => {
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({}),
      initialScope: "all",
    });
    const row = screen
      .UNSAFE_getAllByType(ScrollView)
      .find((v) => v.props.horizontal)!;
    // The keyboard is up on arrival; it mustn't take a tab's first tap.
    expect(row.props.keyboardShouldPersistTaps).toBe("handled");
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(4);
    for (const tab of tabs)
      expect(StyleSheet.flatten(tab.props.style)).toMatchObject({
        flexShrink: 0,
        flexBasis: "auto",
        minHeight: 44,
      });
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

  it("Return on a pasted share link opens it, and isn't a search", async () => {
    const opened: string[] = [];
    setInAppUrlRouter(async (url) => !!opened.push(url));
    const search = jest.fn(async () => ({ items: [] }));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ reddit: { search } }),
      initialSource: "reddit",
    });
    const url = "https://www.reddit.com/r/pics/s/Ab12Cd";
    const input = screen.getByTestId("search-input");
    fireEvent.changeText(input, url);
    fireEvent(input, "submitEditing");
    await settle();
    expect(opened).toEqual([url]);
    fireEvent.press(screen.getByLabelText("Clear search"));
    await settle();
    expect(screen.queryByText(url)).toBeNull(); // nor a recent one
    setInAppUrlRouter(null);
  });

  it("an address found after you opened something else stays shut", async () => {
    const answers: ((found: object) => void)[] = [];
    const resolveRemoteUrl = () => new Promise((r) => answers.push(r));
    const Stack = createNativeStackNavigator();
    const ref = createNavigationContainerRef<any>();
    renderWithAdapters(
      <NavigationContainer ref={ref}>
        <Stack.Navigator>
          <Stack.Screen name="Search" component={SearchScreen as any} />
          <Stack.Screen name="Post">{() => <Text>The post</Text>}</Stack.Screen>
          <Stack.Screen name="Profile">
            {() => <Text>The profile</Text>}
          </Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>,
      {
        adapters: makeAdapters({
          lemmy: {
            search: async () => ({ items: posts }),
            resolveRemoteUrl,
          } as any,
        }),
        initialScope: "lemmy",
      },
    );
    const alice = { kind: "user", id: "lemmy:lemmy.world:user:4" };
    fireEvent.changeText(
      screen.getByTestId("search-input"),
      "@alice@some.host",
    );
    const row = await screen.findByText("A local image post");
    fireEvent.press(screen.getByText("Go to @alice@some.host"));
    await settle();
    fireEvent.press(row);
    expect(await screen.findByText("The post")).toBeTruthy();
    await act(async () => answers[0](alice));
    expect(screen.queryByText("The profile")).toBeNull();

    // Waited for, it opens.
    await act(async () => ref.goBack());
    fireEvent.press(screen.getByText("Go to @alice@some.host"));
    await settle();
    await act(async () => answers[1](alice));
    expect(screen.getByText("The profile")).toBeTruthy();
  });

  it("loads the next page at the end of the list, and says when there's no more", async () => {
    const second = { ...posts[0], id: "p2", dedupKey: "p2", title: "Page two" };
    const search = jest.fn(async (_q: string, _k: string, page: any) =>
      page.cursor
        ? { items: [second] }
        : { items: posts, nextCursor: "cursor-2" },
    );
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ lemmy: { search } as any }),
      initialScope: "lemmy",
    });
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    await screen.findByText("A local image post");
    expect(screen.queryByText("No more results")).toBeNull();
    act(() => screen.UNSAFE_getByType(FlashList).props.onEndReached());
    expect(await screen.findByText("Page two")).toBeTruthy();
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(search).toHaveBeenLastCalledWith(
      "cats",
      "posts",
      expect.objectContaining({ cursor: "cursor-2", sort: "relevance" }),
    );
    expect(screen.getByText("No more results")).toBeTruthy();
  });

  /** Signed in on lemmy.world (the one being browsed) and hexbear.net. */
  function withHexbear(ui: React.ReactElement, search: Record<string, any>) {
    const signedIn = (instance: string, answer: any) =>
      makeMockAdapter("lemmy", {
        instance,
        account: {
          ...makeMockAdapter("lemmy").account,
          id: `lemmy:${instance}:user:1` as any,
          isGuest: false,
        },
        search: answer,
      });
    const manager = AccountManager.fromAdapters({
      reddit: makeMockAdapter("reddit"),
      lemmy: [
        signedIn("lemmy.world", search.world),
        signedIn("hexbear.net", search.hexbear),
      ],
    });
    return render(
      <AdapterProvider
        manager={manager}
        initialSource="lemmy"
        initialScope="lemmy"
      >
        {ui}
      </AdapterProvider>,
    );
  }

  it("asks every Lemmy account, not just the instance being browsed", async () => {
    const theirs = {
      ...posts[0],
      id: "lemmy:hexbear.net:post:5",
      dedupKey: "hex",
      instance: "hexbear.net",
      title: "Only on hexbear",
    };
    const world = jest.fn(async () => ({ items: posts }));
    const hexbear = jest.fn(async () => ({ items: [theirs] }));
    withHexbear(<SearchScreen {...props} />, { world, hexbear });
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    expect(await screen.findByText("Only on hexbear")).toBeTruthy();
    expect(screen.getByText("A local image post")).toBeTruthy();
  });

  it("searching inside a community asks the instance it came from", async () => {
    const community = {
      id: "lemmy:hexbear.net:community:12",
      source: "lemmy",
      instance: "hexbear.net",
      name: "chat",
      handle: "chat",
    };
    const world = jest.fn(async () => ({ items: posts }));
    const hexbear = jest.fn(async () => ({ items: posts }));
    withHexbear(
      <SearchScreen {...props} route={mockRoute({ community }) as any} />,
      { world, hexbear },
    );
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    await screen.findByText("A local image post");
    expect(hexbear).toHaveBeenCalledWith(
      "cats",
      "posts",
      expect.objectContaining({ communityId: community.id }),
    );
    // Community 12 is someone else's on lemmy.world.
    expect(world).not.toHaveBeenCalled();
  });

  it("searching inside a multireddit asks Reddit for its communities' posts", async () => {
    const reddit = jest.fn(async () => ({ items: posts }));
    const lemmy = jest.fn(async () => ({ items: [] }));
    const multireddit: any = {
      id: "reddit:www.reddit.com:multireddit:user/me/m/news",
      source: "reddit",
      instance: "www.reddit.com",
      name: "News",
      communities: [{ id: "reddit:c:a" }, { id: "reddit:c:b" }],
    };
    renderWithAdapters(
      <SearchScreen
        navigation={mockNavigation as any}
        route={mockRoute({ multireddit }) as any}
      />,
      {
        adapters: makeAdapters({
          reddit: { search: reddit },
          lemmy: { search: lemmy },
        }),
        initialScope: "all",
      },
    );
    expect(screen.getByText("Searching in News")).toBeTruthy();
    expect(screen.queryByLabelText("People")).toBeNull();
    fireEvent.changeText(screen.getByLabelText("Search"), "cats");
    await screen.findByText("A local image post");
    expect(reddit).toHaveBeenCalledWith(
      "cats",
      "posts",
      expect.objectContaining({
        communityIds: ["reddit:c:a", "reddit:c:b"],
        communityId: undefined,
      }),
    );
    expect(lemmy).not.toHaveBeenCalled();
    // A watch can't remember a multireddit, so it isn't offered.
    expect(screen.queryByLabelText("Watch this search")).toBeNull();
  });

  it("keeps the last results up while the next search runs", async () => {
    let answer: (v: { items: unknown[] }) => void = () => {};
    const search = jest
      .fn()
      .mockResolvedValueOnce({ items: posts })
      .mockImplementationOnce(() => new Promise((r) => (answer = r)));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({ lemmy: { search } as any }),
      initialScope: "lemmy",
    });
    const input = screen.getByTestId("search-input");
    fireEvent.changeText(input, "cat");
    await screen.findByText("A local image post");
    fireEvent.changeText(input, "cats");
    expect(await screen.findByLabelText("Searching")).toBeTruthy();
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(screen.queryByText("No results")).toBeNull();
    await act(async () => answer({ items: [] }));
    expect(screen.getByText("No results")).toBeTruthy();
  });

  it("a late network's best hit goes on top in view, or below once you scroll", async () => {
    const hit = (source: "reddit" | "lemmy", handle: string) =>
      ({
        ...techCommunity,
        id: `${source}:x:community:${handle}`,
        source,
        name: handle.replace("r/", ""),
        handle,
      }) as unknown as Community;
    let answer: (v: { items: Community[] }) => void = () => {};
    const searchCommunities = () =>
      new Promise<{ items: Community[] }>((r) => (answer = r));
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({
        reddit: { searchCommunities },
        lemmy: {
          searchCommunities: async () => ({
            items: [hit("lemmy", "linuxfans")],
          }),
        },
      }),
      initialScope: "all",
    });
    const order = () =>
      screen
        .getAllByText(/^(r\/linux|linuxfans)$/)
        .map((n) => n.props.children);
    fireEvent.press(screen.getByRole("tab", { name: "Communities" }));
    fireEvent.changeText(screen.getByTestId("search-input"), "linux");
    await screen.findByText("linuxfans");
    const list = screen.UNSAFE_getByType(FlashList);
    // On by default, it scrolls past anything that lands above the first row.
    expect(list.props.maintainVisibleContentPosition).toEqual({
      disabled: true,
    });
    act(() => list.props.onScrollBeginDrag());
    await act(async () => answer({ items: [hit("reddit", "r/linux")] }));
    expect(order()).toEqual(["linuxfans", "r/linux"]);
  });

  it("asking again after a failure is searching, not 'No results'", async () => {
    let answer: (v: { items: any[] }) => void = () => {};
    const failsOnce = () =>
      jest
        .fn()
        .mockRejectedValueOnce(new Error("down"))
        .mockImplementation(() => new Promise((r) => (answer = r)));
    // People: Lemmy finds nobody and Reddit fails, so only Reddit is asked.
    const search = failsOnce();
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({
        reddit: { search } as any,
        lemmy: {
          searchCommunities: failsOnce(),
          search: async () => ({ items: [] }),
        } as any,
      }),
      initialScope: "all",
    });
    const input = screen.getByTestId("search-input");
    fireEvent.press(screen.getByRole("tab", { name: "People" }));
    fireEvent.changeText(input, "cats");
    expect(await screen.findByText("No results")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Searching…")).toBeTruthy();
    expect(screen.queryByText("No results")).toBeNull();
    await act(async () => answer({ items: [] }));
    expect(screen.getByText("No results")).toBeTruthy();

    // Communities: nobody answered.
    fireEvent.press(screen.getByRole("tab", { name: "Communities" }));
    expect(await screen.findByText("Couldn't search")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Searching…")).toBeTruthy();
    expect(screen.queryByText("No results")).toBeNull();
    await act(async () => answer({ items: [techCommunity] }));
    expect(screen.getByText("technology")).toBeTruthy();
  });

  it("remembers what you searched for, and searches it again on a tap", async () => {
    const search = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({ lemmy: { search } });
    const first = renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    const input = screen.getByTestId("search-input");
    // Paused on, but never meant: not kept.
    fireEvent.changeText(input, "ca");
    await screen.findByText("A local image post");
    fireEvent.changeText(input, "cats");
    fireEvent(input, "submitEditing");
    fireEvent.changeText(input, "cats in hats");
    await waitFor(() =>
      expect(search).toHaveBeenLastCalledWith(
        "cats in hats",
        "posts",
        expect.anything(),
      ),
    );
    fireEvent.press(await screen.findByText("A local image post"));
    await settle();
    first.unmount();

    renderWithAdapters(<SearchScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    expect(screen.getByText("Recent")).toBeTruthy();
    expect(
      screen
        .getAllByLabelText(/^Search for /)
        .map((n) => n.props.accessibilityLabel),
    ).toEqual(["Search for cats in hats", "Search for cats"]);
    fireEvent.press(
      screen.getByLabelText("Remove cats in hats from recent searches"),
    );
    fireEvent.press(screen.getByText("cats"));
    expect(screen.getByTestId("search-input").props.defaultValue).toBe("cats");
    expect(await screen.findByText("A local image post")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Clear search"));
    fireEvent.press(await screen.findByLabelText("Clear"));
    expect(screen.queryByText("Recent")).toBeNull();
  });

  it("the Communities tab says why it's empty when trending fails, and retries", async () => {
    let fail = true;
    const trending = async () => {
      if (fail) throw new RateLimitError(30);
      return [
        { ...techCommunity, handle: "trendingcomm" },
      ] as unknown as Community[];
    };
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({
        lemmy: { getTrendingCommunities: trending },
        reddit: { getTrendingCommunities: trending },
      }),
      initialScope: "all",
    });
    fireEvent.press(screen.getByRole("tab", { name: "Communities" }));
    expect(await screen.findByText("Couldn't load communities")).toBeTruthy();
    fail = false;
    fireEvent.press(screen.getByLabelText("Retry"));
    // Popular in both places, listed once.
    expect(await screen.findByText("trendingcomm")).toBeTruthy();
  });

  it("with Hacker News on, everyone else failing is still a failure", async () => {
    const down = async () => {
      throw new RateLimitError(30);
    };
    const others = {
      getTrendingCommunities: down,
      searchCommunities: down,
    };
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({
        lemmy: others,
        reddit: others,
        hn: {
          getTrendingCommunities: async () => [],
          searchCommunities: async () => ({ items: [] }),
        },
      }),
      initialScope: "all",
    });
    fireEvent.press(screen.getByRole("tab", { name: "Communities" }));
    expect(await screen.findByText("Couldn't load communities")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Search"), "linux");
    expect(await screen.findByText("Couldn't search")).toBeTruthy();
    expect(screen.queryByText(/Hacker News only/)).toBeNull();
    expect(screen.queryByText("No results")).toBeNull();
  });

  it("only names Hacker News as still showing when one of its lists is", async () => {
    renderWithAdapters(<SearchScreen {...props} />, {
      adapters: makeAdapters({
        reddit: {
          searchCommunities: async () => {
            throw new RateLimitError(30);
          },
        },
        lemmy: {
          searchCommunities: async () => ({ items: [techCommunity as any] }),
        },
        hn: { searchCommunities: async () => ({ items: [] }) },
      }),
      initialScope: "all",
    });
    fireEvent.press(screen.getByRole("tab", { name: "Communities" }));
    fireEvent.changeText(screen.getByLabelText("Search"), "tech");
    expect(await screen.findByText(/Showing Lemmy only/)).toBeTruthy();
  });

  it("post results act like the feed's: pictures, long press, your filters", async () => {
    mockNavigation.navigate.mockClear();
    const hidden = {
      ...posts[0],
      id: "h",
      dedupKey: "h",
      title: "Spoilers ahead",
    };
    const [first, ...rest] = posts;
    const captioned = {
      ...first,
      media: [{ ...first.media[0], caption: "Day one" }],
    };
    const search = jest.fn(async () => ({
      items: [captioned, ...rest, hidden],
    }));
    renderWithAdapters(
      <SettingsProvider
        initial={{
          ...DEFAULT_SETTINGS,
          filters: { ...DEFAULT_SETTINGS.filters, keywords: ["spoilers"] },
        }}
      >
        <SearchScreen {...props} />
      </SettingsProvider>,
      {
        adapters: makeAdapters({ lemmy: { search } }),
        initialScope: "lemmy",
      },
    );
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    const title = await screen.findByText("A local image post");
    expect(screen.queryByText("Spoilers ahead")).toBeNull();
    fireEvent.press(screen.getByText("1 post hidden by your filters"));
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("SettingsPage", {
      page: "filters",
    });
    fireEvent.press(
      screen.getAllByLabelText(/^View image/, {
        includeHiddenElements: true,
      })[0],
    );
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith(
      "ImageViewer",
      expect.objectContaining({ index: 0, captions: ["Day one"] }),
    );
    fireEvent(title, "longPress");
    expect(await screen.findByText("Copy link")).toBeTruthy();
    expect(screen.getByText(`Mute ${posts[0].community.handle}`)).toBeTruthy();
  });

  it("Keep looking shows it's at work, and offers a retry when it fails", async () => {
    const found = (id: string, title: string) => ({
      ...posts[0],
      id,
      dedupKey: id,
      title,
    });
    const pages: { ok: (p: any) => void; fail: (e: Error) => void }[] = [];
    const search = jest.fn((_q: string, _k: string, page: any) =>
      page.cursor
        ? new Promise((ok, fail) => pages.push({ ok, fail }))
        : Promise.resolve({
            items: [found("h", "Spoilers ahead")],
            nextCursor: "more",
          }),
    );
    renderWithAdapters(
      <SettingsProvider
        initial={{
          ...DEFAULT_SETTINGS,
          filters: { ...DEFAULT_SETTINGS.filters, keywords: ["spoilers"] },
        }}
      >
        <SearchScreen {...props} />
      </SettingsProvider>,
      {
        adapters: makeAdapters({ lemmy: { search } as any }),
        initialScope: "lemmy",
      },
    );
    fireEvent.changeText(screen.getByTestId("search-input"), "cats");
    fireEvent.press(await screen.findByText("Keep looking"));
    await settle();
    expect(screen.getByTestId("feed-footer-loading")).toBeTruthy();
    expect(screen.queryByText("Keep looking")).toBeNull();
    await act(async () => pages[0].fail(new Error("down")));
    fireEvent.press(screen.getByTestId("feed-footer-retry"));
    await settle();
    expect(screen.getByTestId("feed-footer-loading")).toBeTruthy();
    await act(async () => pages[1].ok({ items: [found("p", "Cats at last")] }));
    expect(screen.getByText("Cats at last")).toBeTruthy();
    expect(screen.queryByText("Everything found is hidden")).toBeNull();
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

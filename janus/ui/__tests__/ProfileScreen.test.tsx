import React from "react";
import { Alert } from "react-native";
import {
  act,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react-native";
import { ProfileScreen } from "../screens/ProfileScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import {
  mapLemmyPost,
  mapLemmyComment,
  mapLemmyPerson,
} from "../../sources/lemmy/mappers";
import {
  lemmyListFixture,
  lemmyCommentsFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { ForbiddenError, NetworkError } from "../../core/errors";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { rememberCommunityIcons } from "../../app/communityIcons";

const userId = buildId({
  source: "lemmy",
  instance: "lemmy.world",
  kind: "user",
  nativeId: "42",
});
const user = mapLemmyPerson(
  {
    person: {
      id: 42,
      name: "alice",
      actor_id: "https://lemmy.world/u/alice",
      local: true,
      published: "2022-01-01T00:00:00Z",
    },
    counts: { post_count: 1234, comment_count: 5678 },
  },
  "lemmy.world",
);
const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const comments = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, posts[0].id, "lemmy.world"),
);

const props = {
  navigation: mockNavigation as any,
  route: mockRoute({ userId, source: "lemmy", handle: "alice" }) as any,
};

describe("ProfileScreen", () => {
  it("renders the user header and their content, switching tabs", async () => {
    const getUserContent = jest.fn(async (_id: unknown, kind: string) => ({
      items: kind === "comments" ? comments : posts,
      nextCursor: undefined,
    }));
    const adapters = makeAdapters({
      lemmy: { getUser: async () => user, getUserContent },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });

    // The card has the name; the header takes it over once it scrolls away.
    const header = within(screen.getByTestId("profile-header"));
    expect(screen.getAllByText("alice")).toHaveLength(1);
    expect(header.queryByText("alice")).toBeNull();
    fireEvent(screen.getByText("alice"), "layout", {
      nativeEvent: { layout: { x: 0, y: 90, width: 100, height: 24 } },
    });
    const scrollTo = (y: number) =>
      act(() =>
        screen.UNSAFE_root.find(
          (n: { props: Record<string, any> }) =>
            typeof n.props.onScroll === "function",
        ).props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } }),
      );
    scrollTo(200);
    expect(header.getByText("alice")).toBeTruthy();
    scrollTo(0);
    expect(header.queryByText("alice")).toBeNull();
    expect(await screen.findByText("1.2k posts")).toBeTruthy(); // post score
    expect(await screen.findByText("A local image post")).toBeTruthy(); // overview default

    fireEvent.press(screen.getByLabelText("Comments"));
    await waitFor(() =>
      expect(getUserContent).toHaveBeenCalledWith(
        userId,
        "comments",
        expect.anything(),
      ),
    );
  });

  it("a post's community name pushes the Community route (X2)", async () => {
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => ({ items: posts, nextCursor: undefined }),
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    await screen.findByText("A local image post");
    fireEvent.press(
      screen.getAllByText(posts[0].community.handle, {
        includeHiddenElements: true,
      })[0],
    );
    expect(mockNavigation.push).toHaveBeenCalledWith("Community", {
      community: expect.objectContaining({
        id: posts[0].community.id,
        handle: posts[0].community.handle,
      }),
    });
  });

  it("a post's picture opens in the image viewer, caption and all", async () => {
    mockNavigation.navigate.mockClear();
    const [first, ...rest] = posts;
    const captioned = {
      ...first,
      media: [{ ...first.media[0], caption: "Day one" }],
    };
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => ({
          items: [captioned, ...rest],
          nextCursor: undefined,
        }),
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    await screen.findByText("A local image post");
    fireEvent.press(
      screen.getAllByLabelText(/^View image/, {
        includeHiddenElements: true,
      })[0],
    );
    expect(mockNavigation.navigate).toHaveBeenCalledWith(
      "ImageViewer",
      expect.objectContaining({ index: 0, captions: ["Day one"] }),
    );
  });

  it("shows a Saved tab only on your own profile, fetching saved content", async () => {
    const getUserContent = jest.fn(async () => ({ items: posts }));
    // Own profile: the adapter's account id matches the viewed user id.
    const ownAccount = {
      id: userId,
      source: "lemmy" as const,
      instance: "lemmy.world",
      username: "alice",
      isGuest: false,
    };
    const adapters = makeAdapters({
      lemmy: { account: ownAccount, getUser: async () => user, getUserContent },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });

    const saved = await screen.findByLabelText("Saved");
    fireEvent.press(saved);
    await waitFor(() =>
      expect(getUserContent).toHaveBeenCalledWith(
        userId,
        "saved",
        expect.anything(),
      ),
    );
  });

  it("your own Reddit profile lists what you upvoted, downvoted and hid", async () => {
    const me = buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "user",
      nativeId: "alice",
    });
    const redditProps = {
      navigation: mockNavigation as any,
      route: mockRoute({
        userId: me,
        source: "reddit",
        handle: "u/alice",
      }) as any,
    };
    const account = {
      id: me,
      source: "reddit" as const,
      instance: "www.reddit.com",
      username: "alice",
      isGuest: false,
    };
    const getOwnPosts = jest.fn(async (list: string) => {
      if (list === "downvoted") throw new ForbiddenError("Reddit said no.");
      return {
        items: list === "upvoted" ? posts : [],
        nextCursor: undefined,
      };
    });
    const reddit = {
      account,
      getUser: async () => user,
      getUserContent: async () => ({ items: [], nextCursor: undefined }),
      getOwnPosts,
      recoverUserContent: jest.fn(),
    };
    const { unmount } = renderWithAdapters(<ProfileScreen {...redditProps} />, {
      adapters: makeAdapters({ reddit }),
      initialSource: "reddit",
    });

    fireEvent.press(await screen.findByLabelText("Upvoted"));
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(getOwnPosts).toHaveBeenCalledWith("upvoted", expect.anything());

    fireEvent.press(screen.getByLabelText("Hidden"));
    expect(await screen.findByText("Nothing here yet")).toBeTruthy();
    expect(screen.getByText(/hide in Janus stays on this device/)).toBeTruthy();

    // A refusal is a fault here: nobody hides their own list from themselves.
    fireEvent.press(screen.getByLabelText("Downvoted"));
    expect(await screen.findByLabelText("Retry")).toBeTruthy();
    expect(screen.queryByText("History is private")).toBeNull();
    unmount();

    // Another account signs in with one open: these aren't alice's any more.
    const adapters = makeAdapters({ reddit });
    const getUserContent = jest.fn(async () => ({ items: [] }));
    adapters.reddit.getUserContent = getUserContent as never;
    const switched = renderWithAdapters(<ProfileScreen {...redditProps} />, {
      adapters,
      initialSource: "reddit",
    });
    fireEvent.press(await screen.findByLabelText("Upvoted"));
    await screen.findByText("A local image post");
    getOwnPosts.mockClear();
    getUserContent.mockClear();
    (adapters.reddit as { account: unknown }).account = {
      ...account,
      id: userId,
    };
    fireEvent.press(screen.getByLabelText("Hidden"));
    await waitFor(() =>
      expect(getUserContent).toHaveBeenCalledWith(
        me,
        "overview",
        expect.anything(),
      ),
    );
    expect(getOwnPosts).not.toHaveBeenCalled();
    switched.unmount();

    // Somebody else's are private, and never offered.
    renderWithAdapters(<ProfileScreen {...redditProps} />, {
      adapters: makeAdapters({
        reddit: { ...reddit, account: { ...account, id: userId } },
      }),
      initialSource: "reddit",
    });
    await screen.findByLabelText("Comments");
    expect(screen.queryByLabelText("Upvoted")).toBeNull();
  });

  it("a saved comment can be filed under a category via a custom action (A19)", async () => {
    const getUserContent = jest.fn(async (_id: unknown, kind: string) => ({
      items: kind === "saved" ? [comments[0]] : posts,
    }));
    const ownAccount = {
      id: userId,
      source: "lemmy" as const,
      instance: "lemmy.world",
      username: "alice",
      isGuest: false,
    };
    const adapters = makeAdapters({
      lemmy: { account: ownAccount, getUser: async () => user, getUserContent },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    fireEvent.press(await screen.findByLabelText("Saved"));
    const row = await screen.findByLabelText(/^Comment in /);
    // The tab bar is a tab list.
    expect(
      screen.root.findAll(
        (n: { type: unknown; props: { accessibilityRole?: string } }) =>
          typeof n.type === "string" && n.props.accessibilityRole === "tablist",
      ).length,
    ).toBe(1);
    expect(
      row.props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toEqual(["File under category"]);
    fireEvent(row, "accessibilityAction", {
      nativeEvent: { actionName: "category" },
    });
    expect(await screen.findByText("File under category")).toBeTruthy();
  });

  it("shows comment context and opens the thread at the comment on tap", async () => {
    const withContext = {
      ...comments[0],
      context: {
        community: {
          id: buildId({
            source: "lemmy",
            instance: "lemmy.world",
            kind: "community",
            nativeId: "3",
          }),
          name: "churning",
          handle: "churning@lemmy.world",
        },
        postTitle: "Daily Question Thread",
      },
    };
    const thread = posts[0];
    const getPost = jest.fn(async () => thread);
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async (_id: unknown, kind: string) => ({
          items: kind === "comments" ? [withContext] : posts,
        }),
        getPost,
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    fireEvent.press(await screen.findByLabelText("Comments"));

    // Context line: community handle + the post title it was made under.
    expect(await screen.findByText("churning@lemmy.world")).toBeTruthy();
    expect(screen.getByText(/Daily Question Thread/)).toBeTruthy();

    // A19: the label carries the comment (time, points, post, excerpt).
    const row = screen.getByLabelText(
      /^Comment in churning@lemmy\.world, .+, -?\d.* points?, on Daily Question Thread/,
    );
    expect(row.props.accessibilityHint).toBe("Opens the thread");
    fireEvent.press(row);
    await waitFor(() =>
      expect(getPost).toHaveBeenCalledWith(withContext.postId),
    );
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Post", {
      post: thread,
      focusCommentId: withContext.id,
    });
  });

  it("hides the Saved tab on other users' profiles", async () => {
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => ({ items: posts }),
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    await screen.findAllByText("alice");
    expect(screen.queryByLabelText("Saved")).toBeNull();
  });

  it("renders a 403 on the listing as 'history is private', not an error", async () => {
    // Reddit's profile-curation setting (hidden post/comment history) can
    // surface as a 403 on the user listing while the profile header still
    // loads. That's the user's choice, not a failure — no retry button.
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => {
          throw new ForbiddenError();
        },
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    expect(await screen.findByText("History is private")).toBeTruthy();
    expect(
      screen.getByText("alice has chosen not to show their post history."),
    ).toBeTruthy();
    expect(screen.queryByText(/retry/i)).toBeNull();
  });

  it("reconstructs hidden history from the archive only after the user taps", async () => {
    const recoverUserContent = jest.fn(async () => ({ items: posts }));
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => {
          throw new ForbiddenError();
        },
        recoverUserContent,
      },
    });
    // archiveRecovery already acknowledged → the tap skips the consent prompt.
    renderWithAdapters(
      <SettingsProvider
        initial={{ ...DEFAULT_SETTINGS, archiveRecovery: true }}
      >
        <ProfileScreen {...props} />
      </SettingsProvider>,
      { adapters },
    );
    // Nothing fetched on load — recovery is on-tap.
    expect(await screen.findByLabelText("Show archived history")).toBeTruthy();
    expect(recoverUserContent).not.toHaveBeenCalled();

    fireEvent.press(screen.getByLabelText("Show archived history"));
    expect(await screen.findByText(/Showing the public archive/)).toBeTruthy();
    expect(recoverUserContent).toHaveBeenCalled();
  });

  it("prompts for consent on the first tap when not yet acknowledged", async () => {
    const spy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const recoverUserContent = jest.fn(async () => ({ items: [] }));
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => {
          throw new ForbiddenError();
        },
        recoverUserContent,
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters }); // off
    fireEvent.press(await screen.findByLabelText("Show archived history"));
    // Discloses the third-party flow and waits — no fetch until the user agrees.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toMatch(/third-party archive services/i);
    expect(recoverUserContent).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("shows no recover affordance when the source has no archive", async () => {
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => {
          throw new ForbiddenError();
        },
        // no recoverUserContent
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    expect(await screen.findByText("History is private")).toBeTruthy();
    expect(screen.queryByLabelText("Show archived history")).toBeNull();
  });

  it("still shows a real error view for non-403 failures", async () => {
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => {
          throw new NetworkError("HTTP 500", 500);
        },
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    expect(await screen.findByText("Server trouble")).toBeTruthy();
    expect(screen.queryByText("History is private")).toBeNull();
  });

  it("shows a graceful empty state when there's no content", async () => {
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => ({ items: [] }),
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    expect(await screen.findByText("Nothing here yet")).toBeTruthy();
  });

  const signedIn = {
    account: {
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "user",
        nativeId: "me",
      }),
      source: "lemmy" as const,
      instance: "lemmy.world",
      username: "me",
      isGuest: false,
    },
  };

  it("messages the user and blocks them when signed in", async () => {
    const sendMessage = jest.fn(async () => {});
    const blockUser = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getUser: async () => user,
        getUserContent: async () => ({ items: [] }),
        sendMessage,
        blockUser,
      },
    });
    renderWithAdapters(<ProfileScreen {...props} />, { adapters });
    await screen.findByText("1.2k posts");

    fireEvent.press(screen.getByLabelText("Message alice"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "hi alice");
    fireEvent.press(screen.getByLabelText("Send"));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        to: userId,
        markdown: "hi alice",
      }),
    );

    const spy = jest
      .spyOn(Alert, "alert")
      .mockImplementation((_t, _m, buttons) => {
        (buttons ?? []).find((b) => b.style === "destructive")?.onPress?.();
      });
    fireEvent.press(screen.getByLabelText("Block alice"));
    await waitFor(() => expect(blockUser).toHaveBeenCalledWith(userId, true));
    spy.mockRestore();
  });

  it("hides message/block on your own profile", async () => {
    const ownProps = {
      navigation: mockNavigation as any,
      route: mockRoute({
        userId: signedIn.account.id,
        source: "lemmy",
        handle: "me",
      }) as any,
    };
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getUser: async () => user,
        getUserContent: async () => ({ items: [] }),
      },
    });
    renderWithAdapters(<ProfileScreen {...ownProps} />, { adapters });
    await screen.findByText("1.2k posts");
    expect(screen.queryByLabelText("Message me")).toBeNull();
  });

  describe("community icons on comment rows", () => {
    const redditUserId = buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "user",
      nativeId: "alice",
    });
    const awwId = buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "community",
      nativeId: "aww",
    });
    const AWW_ICON = "https://styles.redditmedia.com/aww.png";
    // A Reddit /user comment row as the adapter maps it: no sr_detail on
    // comments, so the context names the subreddit without its icon.
    const redditComment = {
      ...comments[0],
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "comment",
        nativeId: "t1_c1",
      }),
      source: "reddit" as const,
      instance: "www.reddit.com",
      context: {
        community: { id: awwId, name: "aww", handle: "r/aww" },
        postTitle: "Cute",
      },
    };
    const redditProps = {
      navigation: mockNavigation as any,
      route: mockRoute({
        userId: redditUserId,
        source: "reddit",
        handle: "u/alice",
      }) as any,
    };
    const iconUri = async () => {
      const img = await screen.findByTestId("community-header-icon", {
        includeHiddenElements: true,
      });
      return img.props.source?.uri;
    };

    it("resolves the subreddit icon a comment's context lacked", async () => {
      const getCommunityIcons = jest.fn(async (ids: string[]) =>
        Object.fromEntries(ids.map((id) => [id, AWW_ICON])),
      );
      const adapters = makeAdapters({
        reddit: {
          getUser: async () => ({ ...user, source: "reddit" as const }),
          getUserContent: async () => ({ items: [redditComment] }),
          getCommunityIcons,
        },
      });
      renderWithAdapters(<ProfileScreen {...redditProps} />, {
        adapters,
        initialSource: "reddit",
      });
      expect(await screen.findByText("r/aww")).toBeTruthy();
      expect(await iconUri()).toBe(AWW_ICON);
      expect(getCommunityIcons).toHaveBeenCalledTimes(1);
      expect(getCommunityIcons.mock.calls[0][0]).toEqual([awwId]);
    });

    it("uses an icon already seen elsewhere without a network lookup", async () => {
      rememberCommunityIcons([{ id: awwId, icon: AWW_ICON }]);
      const getCommunityIcons = jest.fn(async () => ({}));
      const adapters = makeAdapters({
        reddit: {
          getUser: async () => ({ ...user, source: "reddit" as const }),
          getUserContent: async () => ({ items: [redditComment] }),
          getCommunityIcons,
        },
      });
      renderWithAdapters(<ProfileScreen {...redditProps} />, {
        adapters,
        initialSource: "reddit",
      });
      expect(await iconUri()).toBe(AWW_ICON);
      expect(getCommunityIcons).not.toHaveBeenCalled();
    });

    it("keeps the post card's dot when the community has no icon", async () => {
      const getCommunityIcons = jest.fn(async (ids: string[]) =>
        Object.fromEntries(ids.map((id) => [id, null])),
      );
      const adapters = makeAdapters({
        reddit: {
          getUser: async () => ({ ...user, source: "reddit" as const }),
          getUserContent: async () => ({ items: [redditComment] }),
          getCommunityIcons,
        },
      });
      renderWithAdapters(<ProfileScreen {...redditProps} />, {
        adapters,
        initialSource: "reddit",
      });
      expect(await screen.findByText("r/aww")).toBeTruthy();
      await waitFor(() => expect(getCommunityIcons).toHaveBeenCalled());
      expect(
        screen.getByTestId("community-header-dot", {
          includeHiddenElements: true,
        }),
      ).toBeTruthy();
      expect(
        screen.queryByTestId("community-header-icon", {
          includeHiddenElements: true,
        }),
      ).toBeNull();
    });
  });
});

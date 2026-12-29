import React from "react";
import { Text } from "react-native";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { PostScreen } from "../screens/PostScreen";
import { ToastProvider } from "../components/Toast";
import {
  MergedDiscussionScreen,
  discussionsSubtitle,
} from "../screens/MergedDiscussionScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import {
  lemmyCommentsFixture,
  lemmyListFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import { COMMENTS_CACHE, commentsCacheKey } from "../../app/contentCaches";
import type { Post } from "../../core/model";

const a = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const b: Post = {
  ...mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world"),
  community: {
    ...a.community,
    id: "lemmy:lemmy.world:community:77" as never,
    handle: "other",
  },
};
const comments = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, a.id, "lemmy.world"),
);

const show = (getComments: jest.Mock) =>
  renderWithAdapters(
    <MergedDiscussionScreen
      navigation={mockNavigation as any}
      route={mockRoute({ posts: [a, b] }) as any}
    />,
    { adapters: makeAdapters({ lemmy: { getComments } as any }) },
  );

describe("MergedDiscussionScreen (T21)", () => {
  it("shares the thread's cached page, in the thread's sort", async () => {
    const sort = "Top"; // what a thread opens on here
    COMMENTS_CACHE.write(
      commentsCacheKey("lemmy", a.id, sort),
      { items: comments },
      Date.now(),
    );
    const getComments = jest.fn(async (_id: string, _o: object) => ({
      items: [] as typeof comments,
    }));
    show(getComments);
    expect(screen.getByText("OP top comment")).toBeTruthy();
    expect(await screen.findByText("No comments here yet.")).toBeTruthy();
    // Only the other one was asked for, and that page is kept for its thread.
    expect(getComments.mock.calls).toEqual([[b.id, { sort }]]);
    expect(
      COMMENTS_CACHE.read(
        commentsCacheKey("lemmy", b.id, sort),
        Date.now(),
        1e4,
      ),
    ).toMatchObject({ value: { items: [] }, fresh: true });
    await settle();
  });

  it("a comment's menu opens its thread at that comment", async () => {
    show(
      jest.fn(async (id: string) => ({ items: id === a.id ? comments : [] })),
    );
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getAllByLabelText("Comment actions")[0]);
    fireEvent.press(
      await screen.findByLabelText(/^Open in the full discussion/),
    );
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("Post", {
      post: a,
      focusCommentId: comments[0].id,
    });
  });

  it("covers the pictures in an NSFW post's comments, not the other's", async () => {
    const picture = (p: Post, n: number) => ({
      ...comments[0],
      id: `${comments[0].id}${n}` as never,
      postId: p.id,
      body: { text: `![shot ${n}](https://a.com/${n}.png)` },
    });
    renderWithAdapters(
      <MergedDiscussionScreen
        navigation={mockNavigation as any}
        route={mockRoute({ posts: [{ ...a, isNSFW: true }, b] }) as any}
      />,
      {
        adapters: makeAdapters({
          lemmy: {
            getComments: async (id: string) => ({
              items: [id === a.id ? picture(a, 1) : picture(b, 2)],
            }),
          } as any,
        }),
      },
    );
    expect(await screen.findByLabelText("Open image: shot 2")).toBeTruthy();
    expect(screen.queryByLabelText("Open image: shot 1")).toBeNull();
    expect(
      screen.getByLabelText("NSFW image, hidden. Double-tap to reveal."),
    ).toBeTruthy();
  });

  it("names the networks actually involved", () => {
    expect(discussionsSubtitle([a, b])).toBe("2 communities on Lemmy");
    expect(discussionsSubtitle([a, { ...b, source: "reddit" } as Post])).toBe(
      "2 communities across Reddit and Lemmy",
    );
  });

  it("a failed section says so with its own Retry; authors open profiles", async () => {
    let failB = true;
    const getComments = jest.fn(async (id: string) => {
      if (id === b.id && failB) throw new Error("down");
      return { items: id === a.id ? comments : [] };
    });
    renderWithAdapters(
      <MergedDiscussionScreen
        navigation={mockNavigation as any}
        route={mockRoute({ posts: [a, b] }) as any}
      />,
      { adapters: makeAdapters({ lemmy: { getComments } as any }) },
    );
    expect(await screen.findByText("OP top comment")).toBeTruthy();
    expect(
      await screen.findByText("Couldn't load this discussion."),
    ).toBeTruthy();
    // Not mistaken for an empty thread.
    expect(screen.queryByText("No comments here yet.")).toBeNull();
    failB = false;
    fireEvent.press(screen.getByLabelText("Retry other"));
    expect(await screen.findByText("No comments here yet.")).toBeTruthy();
    fireEvent.press(screen.getAllByLabelText(/alice\. Tap for profile/)[0]);
    await waitFor(() =>
      expect(mockNavigation.navigate).toHaveBeenCalledWith(
        "Profile",
        expect.objectContaining({ handle: "alice" }),
      ),
    );
  });
});

describe("a thread you just replied in, covered by another screen", () => {
  // The real stack: the thread stays mounted underneath, and only hears it
  // was covered once the screen on top has drawn.
  const Stack = createNativeStackNavigator<any>();
  const Someone = ({ navigation }: any) => (
    <Text onPress={() => navigation.push("Post", { post: a })}>
      their comment in that thread
    </Text>
  );
  const me = {
    id: "lemmy:lemmy.world:user:me" as never,
    source: "lemmy" as const,
    instance: "lemmy.world",
    username: "me",
    handle: "me",
    isGuest: false,
  };
  const getComments = jest.fn(async (id: string) => ({
    items: id === a.id ? comments : [],
  }));

  async function reply() {
    getComments.mockClear();
    renderWithAdapters(
      <ToastProvider>
        <NavigationContainer>
          <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen
              name="Post"
              component={PostScreen as any}
              initialParams={{ post: a, companions: [b] }}
            />
            <Stack.Screen
              name="MergedDiscussion"
              component={MergedDiscussionScreen as any}
            />
            <Stack.Screen name="Profile" component={Someone} />
          </Stack.Navigator>
        </NavigationContainer>
      </ToastProvider>,
      {
        adapters: makeAdapters({
          lemmy: {
            account: me,
            getComments,
            submitComment: async () => ({
              ...comments[0],
              id: "lemmy:lemmy.world:comment:999",
              author: me,
              body: { text: "my reply" },
            }),
          } as any,
        }),
      },
    );
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("Add a comment"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "my reply");
    fireEvent.press(screen.getByLabelText("Post comment"));
    await waitFor(() =>
      expect(screen.queryByLabelText("Comment text")).toBeNull(),
    );
  }
  /** On the screen in front: the ones it covers are hidden from queries. */
  const hasReply = async () => {
    await settle();
    expect(screen.getAllByText("my reply")).toHaveLength(1);
    // From the kept copy: nothing asked for the thread again.
    expect(getComments.mock.calls.filter(([id]) => id === a.id)).toHaveLength(
      1,
    );
  };

  it("has your reply in Discussions, and opened again from there", async () => {
    await reply();
    fireEvent.press(screen.getByText("Discussed in 1 other community"));
    await screen.findByText("Discussions");
    await hasReply();
    fireEvent.press(
      screen.getByLabelText(new RegExp(`^${a.community.handle} discussion`)),
    );
    await screen.findByTestId("post-title");
    await hasReply();
  });

  it("has your reply opened again from a profile", async () => {
    await reply();
    fireEvent.press(screen.getAllByLabelText(/alice\. Tap for profile/)[0]);
    fireEvent.press(await screen.findByText("their comment in that thread"));
    await screen.findByTestId("post-title");
    await hasReply();
  });
});

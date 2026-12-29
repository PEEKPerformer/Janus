/**
 * Pulling a thread down: the spinner turns until the answer is in, a failure
 * is said out loud, and the post on top is brought up to date with the
 * comments.
 */
import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { PostScreen } from "../screens/PostScreen";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "./testUtils";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import {
  lemmyCommentsFixture,
  lemmyListFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import { NetworkError, RateLimitError } from "../../core/errors";
import { Vote } from "../../core/vote";
import type { Comment, Post } from "../../core/model";

/* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories can't use imports */
jest.mock("@shopify/flash-list", () => {
  const React = require("react");
  const { View } = require("react-native");
  const FlashList = (props: any) => {
    (globalThis as any).__pull = props.refreshControl.props;
    const { data, renderItem, keyExtractor } = props;
    return React.createElement(
      View,
      null,
      props.ListHeaderComponent,
      data.length === 0
        ? props.ListEmptyComponent
        : data.map((item: any, index: number) =>
            React.createElement(
              React.Fragment,
              { key: keyExtractor(item, index) },
              renderItem({ item, index }),
            ),
          ),
    );
  };
  return { FlashList };
});
/* eslint-enable @typescript-eslint/no-require-imports */

const post: Post = {
  ...mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world"),
  body: { text: "as posted", markdown: "as posted" },
};
const comments = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, post.id, "lemmy.world"),
);
const [first] = comments;

const settings = { ...DEFAULT_SETTINGS, rememberCommunitySort: false };

const spinning = () => (globalThis as any).__pull.refreshing as boolean;
const pull = () => act(async () => (globalThis as any).__pull.onRefresh());

type Answer = { items: Comment[] };
/** A thread whose first page is `comments`, then whatever a test answers. */
function openThread(over: object = {}, params: object = {}) {
  let next: { resolve: (a: Answer) => void; reject: (e: Error) => void };
  let calls = 0;
  const getComments = jest.fn((_id: string, _opts: { parentId?: string }) =>
    calls++ === 0
      ? Promise.resolve({ items: comments })
      : new Promise<Answer>((resolve, reject) => (next = { resolve, reject })),
  );
  const getPost = jest.fn(async () => post);
  renderWithAdapters(
    <SettingsProvider initial={settings}>
      <ToastProvider>
        <PostScreen
          navigation={mockNavigation as any}
          route={mockRoute({ post, ...params }) as any}
        />
      </ToastProvider>
    </SettingsProvider>,
    {
      adapters: makeAdapters({
        lemmy: { getComments, getPost, ...over } as never,
      }),
    },
  );
  return {
    getComments,
    getPost,
    answer: (items: Comment[]) => act(async () => next.resolve({ items })),
    fail: (e: Error) => act(async () => next.reject(e)),
  };
}

describe("pull to refresh in a thread", () => {
  it("spins until the new comments are in", async () => {
    const t = openThread();
    await screen.findByText("OP top comment");
    expect(spinning()).toBe(false);
    await pull();
    expect(spinning()).toBe(true);
    await t.answer([{ ...first, body: { text: "newly in" } }]);
    expect(screen.getByText("newly in")).toBeTruthy();
    expect(spinning()).toBe(false);
  });

  it("says when it failed, keeps what's there, and tries again", async () => {
    const t = openThread();
    await screen.findByText("OP top comment");
    await pull();
    await t.fail(new NetworkError("Request timed out."));
    expect(spinning()).toBe(false);
    expect(
      screen.getByText("Couldn't refresh. Showing earlier comments."),
    ).toBeTruthy();
    expect(screen.getByText("OP top comment")).toBeTruthy();
    expect(t.getPost).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(screen.getByText("Retry")));
    expect(spinning()).toBe(true);
    await t.answer(comments);
    expect(spinning()).toBe(false);
  });

  it("a rate limit gives the wait, not a Retry", async () => {
    const t = openThread();
    await screen.findByText("OP top comment");
    await pull();
    await t.fail(new RateLimitError(290));
    expect(
      screen.getByText(
        "Rate-limited by the server. Try again in about 5 minutes.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Retry")).toBeNull();
  });

  it("changing the sort meanwhile doesn't leave it spinning", async () => {
    openThread();
    await screen.findByText("OP top comment");
    await pull();
    expect(spinning()).toBe(true);
    fireEvent.press(screen.getAllByLabelText(/^Sort comments/)[0]);
    fireEvent.press(await screen.findByLabelText("New"));
    await waitFor(() => expect(spinning()).toBe(false));
  });

  it("brings the post up to date: count, lock, the author's edit", async () => {
    const t = openThread({
      getPost: jest.fn(async () => ({
        ...post,
        commentCount: 345,
        interactionStatus: "locked",
        editedAt: post.createdAt + 60_000,
        body: { text: "as edited", markdown: "as edited" },
      })),
    });
    await screen.findByText("OP top comment");
    expect(screen.getByText("as posted")).toBeTruthy();
    await pull();
    await t.answer(comments);
    expect(await screen.findByText("as edited")).toBeTruthy();
    expect(screen.queryByText("as posted")).toBeNull();
    expect(screen.getByText("345 comments")).toBeTruthy();
    expect(screen.getByText("Locked — new comments are off")).toBeTruthy();
  });

  it("in one conversation, reads that conversation again", async () => {
    const lone = {
      ...first,
      id: `${first.id}9`,
      parentId: undefined,
    } as Comment;
    const t = openThread({}, { focusCommentId: lone.id });
    await screen.findByText("Finding that comment…");
    await t.answer([lone]);
    await screen.findByText("Showing one conversation");
    await pull();
    expect(spinning()).toBe(true);
    expect(t.getComments).toHaveBeenLastCalledWith(
      post.id,
      expect.objectContaining({ parentId: lone.id }),
    );
    await t.answer([{ ...lone, body: { text: "still here" } }]);
    expect(screen.getByText("still here")).toBeTruthy();
    expect(screen.getByText("Showing one conversation")).toBeTruthy();
    expect(spinning()).toBe(false);
    await settle();
  });
});

it("pulled while a comment is being looked for, it stops when the thread is in", async () => {
  // Past the first page, so it opens alone, before the refresh is answered.
  const lone = { ...first, id: `${first.id}9`, parentId: undefined } as Comment;
  const answers: ((a: Answer) => void)[] = [];
  let calls = 0;
  openThread(
    {
      getComments: () =>
        calls++ === 0
          ? Promise.resolve({ items: comments })
          : new Promise<Answer>((resolve) => answers.push(resolve)),
    },
    { focusCommentId: lone.id },
  );
  await screen.findByText("Finding that comment…");
  await pull();
  expect(answers).toHaveLength(2);
  await act(async () => answers[0]({ items: [lone] }));
  expect(screen.getByText("Showing one conversation")).toBeTruthy();
  expect(spinning()).toBe(true);
  await act(async () => answers[1]({ items: comments }));
  expect(spinning()).toBe(false);
  await settle();
});

it("the sort chip spins while the sort you picked loads", async () => {
  const t = openThread();
  await screen.findByText("OP top comment");
  // Not for the first load, or a refresh.
  expect(screen.queryByLabelText("Loading comments")).toBeNull();
  await pull();
  expect(screen.queryByLabelText("Loading comments")).toBeNull();
  await t.answer(comments);
  fireEvent.press(screen.getAllByLabelText(/^Sort comments/)[0]);
  fireEvent.press(await screen.findByLabelText("New"));
  expect(await screen.findByLabelText("Loading comments")).toBeTruthy();
  await t.answer(comments);
  expect(screen.queryByLabelText("Loading comments")).toBeNull();
});

it.each([
  ["pulling down", undefined],
  ["filling in a feed's bare row", true],
])(
  "a web page can't show your vote or save: %s keeps both",
  async (_, partial) => {
    const yours = {
      ...post,
      source: "reddit",
      instance: "www.reddit.com",
      id: "reddit:www.reddit.com:post:t3_yours",
      ext: { source: "reddit", partial },
      userVote: Vote.Up,
      saved: true,
      score: 40,
    } as unknown as Post;
    renderWithAdapters(
      <SettingsProvider initial={settings}>
        <PostScreen
          navigation={mockNavigation as any}
          route={mockRoute({ post: yours }) as any}
        />
      </SettingsProvider>,
      {
        adapters: makeAdapters({
          reddit: {
            account: { username: "me", isGuest: false } as never,
            getPost: async () =>
              ({
                ...yours,
                ext: { source: "reddit", viewerUnknown: true },
                userVote: Vote.None,
                saved: false,
                score: 57,
              }) as Post,
          },
        }),
      },
    );
    await screen.findByText("No comments yet");
    if (!partial) await pull();
    expect(await screen.findByLabelText(/57 points/)).toBeTruthy();
    expect(
      screen.getByLabelText("Upvote").props.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(screen.getByLabelText("Remove from saved")).toBeTruthy();
  },
);

it("a search result that was only a title gets its text once the post is read", async () => {
  const thin = {
    ...post,
    source: "reddit",
    instance: "www.reddit.com",
    id: "reddit:www.reddit.com:post:t3_thin",
    body: {},
    ext: { source: "reddit", partial: true },
  } as unknown as Post;
  renderWithAdapters(
    <SettingsProvider initial={settings}>
      <PostScreen
        navigation={mockNavigation as any}
        route={mockRoute({ post: thin }) as any}
      />
    </SettingsProvider>,
    {
      adapters: makeAdapters({
        reddit: {
          getPost: async () =>
            ({
              ...thin,
              ext: { source: "reddit" },
              body: { text: "the whole story" },
            }) as Post,
        },
      }),
    },
  );
  expect(await screen.findByText("the whole story")).toBeTruthy();
});

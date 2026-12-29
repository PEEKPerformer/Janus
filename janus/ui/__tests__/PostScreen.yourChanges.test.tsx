/**
 * What you do to comments sticks: votes sent close together, a thread
 * refreshed after you voted, and a thread opened again from its cached page.
 */
import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";
import { PostScreen } from "../screens/PostScreen";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { __setOffline } from "../../app/offline";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "./testUtils";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { ForbiddenError, RateLimitError } from "../../core/errors";
import { Vote } from "../../core/vote";
import type { Comment, RedditExt } from "../../core/model";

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

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const user = (name: string) => ({
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: name,
  }),
  source: "lemmy" as const,
  instance: "lemmy.world",
  username: name,
  handle: name,
  isGuest: false,
});
const comment = (id: number, content: string, by = "dana"): Comment => ({
  ...mapLemmyComment(
    {
      comment: {
        id,
        content,
        path: `0.${id}`,
        published: "2024-05-01T12:00:00Z",
        ap_id: `https://lemmy.world/comment/${id}`,
      },
      creator: { id: 5, name: by },
      counts: { score: 10 },
    },
    post.id,
    "lemmy.world",
  ),
  author: user(by),
});
const settings = {
  ...DEFAULT_SETTINGS,
  rememberCommunitySort: false,
  showCommentActionBar: true,
  archiveRecovery: true,
};

function open(lemmy: object) {
  const adapters = makeAdapters({
    lemmy: { account: user("me"), ...lemmy } as never,
  });
  return renderWithAdapters(
    <SettingsProvider initial={settings}>
      <ToastProvider>
        <PostScreen
          navigation={mockNavigation as any}
          route={mockRoute({ post }) as any}
        />
      </ToastProvider>
    </SettingsProvider>,
    { adapters },
  );
}
const label = (by = "dana") =>
  screen.getByLabelText(new RegExp(`^${by}[, ].*points?`)).props
    .accessibilityLabel as string;
const press = (name: string) =>
  act(async () => fireEvent.press(screen.getByLabelText(name)));

describe("changing your mind while the first vote is still going out", () => {
  it("a refused second vote goes back to the first, which counted", async () => {
    const answers: { ok: () => void; no: (e: Error) => void }[] = [];
    const vote = jest.fn(
      (_id: string, _v: Vote) =>
        new Promise((ok, no) => answers.push({ ok: ok as () => void, no })),
    );
    open({ getComments: async () => ({ items: [comment(1, "one")] }), vote });
    await screen.findByText("one");
    await press("Upvote comment");
    await press("Downvote comment");
    expect(vote.mock.calls.map(([, v]) => v)).toEqual([Vote.Up, Vote.Down]);
    expect(label()).toContain("9 points");
    await act(async () => answers[0].ok());
    expect(label()).toContain("9 points"); // yours, not the older answer
    await act(async () => answers[1].no(new ForbiddenError()));
    expect(label()).toContain("11 points");
    expect(screen.getByText("Couldn't vote — try again")).toBeTruthy();
  });

  it("a refused first vote says nothing once the second is on its way", async () => {
    const answers: { ok: () => void; no: (e: Error) => void }[] = [];
    open({
      getComments: async () => ({ items: [comment(1, "one")] }),
      vote: () =>
        new Promise((ok, no) => answers.push({ ok: ok as () => void, no })),
    });
    await screen.findByText("one");
    await press("Upvote comment");
    await press("Downvote comment");
    await act(async () => answers[0].no(new ForbiddenError()));
    await act(async () => answers[1].ok());
    expect(label()).toContain("9 points");
    expect(screen.queryByText("Couldn't vote — try again")).toBeNull();
  });
});

it("a refresh shows a comment's score as it is now, not as it was when you voted", async () => {
  const now = jest.spyOn(Date, "now");
  let served = comment(1, "one");
  open({
    getComments: async () => ({ items: [served] }),
    getPost: async () => post,
    vote: async () => ({ userVote: Vote.Up, score: 11 }),
  });
  await screen.findByText("one");
  await press("Upvote comment");
  expect(label()).toContain("11 points");

  // Seconds later the page can still be the one from before your vote.
  await act(async () => (globalThis as any).__pull.onRefresh());
  expect(label()).toContain("11 points");

  served = { ...served, userVote: Vote.Up, score: 57 };
  const at = Date.now();
  now.mockImplementation(() => at + 5 * 60_000);
  await act(async () => (globalThis as any).__pull.onRefresh());
  expect(label()).toContain("57 points");
  now.mockRestore();
});

it.each([
  ["outlives a page that can't show saves", true, true],
  ["gives way to a page that says it's gone", undefined, false],
])("a save from a while ago %s", async (_, savedUnknown, kept) => {
  const now = jest.spyOn(Date, "now");
  let served = comment(1, "one");
  const over = {
    getComments: async () => ({ items: [served] }),
    getPost: async () => post,
    save: async () => {},
  };
  const view = open(over);
  const isSaved = () => label().includes("saved");
  await screen.findByText("one");
  await press("Comment actions");
  await press("Save");
  expect(isSaved()).toBe(true);

  const at = Date.now();
  now.mockImplementation(() => at + 5 * 60_000);
  served = { ...served, ext: { source: "reddit", savedUnknown } as RedditExt };
  await act(async () => (globalThis as any).__pull.onRefresh());
  expect(isSaved()).toBe(kept);
  view.unmount();
  open(over);
  expect(isSaved()).toBe(kept);
  await settle();
  now.mockRestore();
});

describe("a vote from a while ago, when the comment shown is from before it", () => {
  const start = Date.now();
  let now: jest.SpyInstance;
  const minutesLater = (n: number) =>
    now.mockImplementation(() => start + n * 60_000);
  beforeEach(() => {
    now = jest.spyOn(Date, "now");
    minutesLater(0);
  });
  afterEach(() => now.mockRestore());
  const upvoted = { userVote: Vote.Up, score: 57 };
  const vote = async () => ({ userVote: Vote.Up, score: 11 });
  const pull = () => act(async () => (globalThis as any).__pull.onRefresh());
  const sortBy = async (name: string) => {
    fireEvent.press(screen.getAllByLabelText(/^Sort comments/)[0]);
    await act(async () => fireEvent.press(await screen.findByLabelText(name)));
  };

  it("outlives a refresh that fails, and leaving after it", async () => {
    let limited = false;
    const over = {
      getComments: async () => {
        if (limited) throw new RateLimitError(60);
        return { items: [comment(1, "one")] };
      },
      vote,
    };
    const view = open(over);
    await screen.findByText("one");
    await press("Upvote comment");
    minutesLater(5);
    limited = true;
    await pull();
    expect(screen.getByText(/^Rate-limited/)).toBeTruthy();
    expect(label()).toContain("11 points");
    view.unmount();
    open(over);
    expect(label()).toContain("11 points");
    await settle();
  });

  it("outlives a refresh whose page doesn't have that reply", async () => {
    const one = {
      ...comment(1, "one"),
      loadMore: { kind: "lemmy-subtree", parentId: 1, depth: 1 } as const,
    };
    const reply = { ...comment(2, "two", "erin"), parentId: one.id, depth: 1 };
    open({
      getComments: async () => ({ items: [one] }),
      getPost: async () => post,
      loadMoreComments: async () => [reply],
      vote,
    });
    await screen.findByText("one");
    await press("Load more replies, reply level 2");
    await act(async () =>
      fireEvent.press(screen.getAllByLabelText("Upvote comment")[1]),
    );
    expect(label("erin")).toContain("11 points");
    minutesLater(5);
    await pull();
    expect(label("erin")).toContain("11 points");
  });

  it("is in the first sort's page too, once another sort's has it", async () => {
    const getComments = jest.fn(async (_id: string, o: { sort?: string }) => ({
      items: [{ ...comment(1, "one"), ...(o.sort === "New" && upvoted) }],
    }));
    open({ getComments, vote });
    await screen.findByText("one");
    await press("Upvote comment");
    minutesLater(1.5);
    await sortBy("New");
    expect(label()).toContain("57 points");
    await sortBy("Top");
    expect(getComments).toHaveBeenCalledTimes(2);
    expect(label()).toContain("57 points");
    expect(
      screen.getByLabelText("Upvote comment").props.accessibilityState,
    ).toMatchObject({ selected: true });
  });

  it("is in the page the thread opens from, left under another sort", async () => {
    const over = {
      getComments: async () => ({ items: [comment(1, "one")] }),
      vote,
    };
    const view = open(over);
    await screen.findByText("one");
    await press("Upvote comment");
    await sortBy("New");
    view.unmount();
    open(over);
    expect(label()).toContain("11 points");
    await settle();
  });
});

it("opened again from the cached page, the thread still has what you did", async () => {
  jest
    .spyOn(Alert, "alert")
    .mockImplementation((_t, _m, buttons) =>
      buttons?.find((b) => b.style === "destructive")?.onPress?.(),
    );
  const getComments = jest.fn(async () => ({
    items: [comment(1, "one"), comment(2, "mine to delete", "me")],
  }));
  const over = {
    getComments,
    vote: async () => ({ userVote: Vote.Up, score: 11 }),
    save: async () => {},
    deleteContent: async () => {},
    submitComment: async () => comment(3, "my reply", "me"),
  };
  const view = open(over);
  await screen.findByText("one");
  await act(async () =>
    fireEvent.press(screen.getAllByLabelText("Upvote comment")[0]),
  );
  await press("Delete comment");
  fireEvent.press(screen.getByLabelText("Add a comment"));
  fireEvent.changeText(screen.getByLabelText("Comment text"), "my reply");
  await press("Post comment");
  expect(await screen.findByText("my reply")).toBeTruthy();
  await settle();
  view.unmount(); // back to the feed

  open(over);
  expect(getComments).toHaveBeenCalledTimes(1); // no second request
  expect(screen.getByText("my reply")).toBeTruthy();
  expect(label()).toContain("11 points");
  expect(screen.queryByText("mine to delete")).toBeNull();
  await settle();
});

it("offline, saving a comment says it can't, and changes nothing", async () => {
  const save = jest.fn();
  open({ getComments: async () => ({ items: [comment(1, "one")] }), save });
  await screen.findByText("one");
  act(() => __setOffline(true));
  fireEvent.press(screen.getByLabelText("Comment actions"));
  fireEvent.press(await screen.findByLabelText("Save"));
  await waitFor(() => expect(screen.getByText(/^You're offline/)).toBeTruthy());
  expect(save).not.toHaveBeenCalled();
});

it("an archive that can't be reached says so", async () => {
  open({
    getComments: async () => ({ items: [comment(1, "[removed]")] }),
    recoverRemovedComments: async () => {
      throw new Error("503");
    },
  });
  await screen.findByText("Removed by a moderator");
  await press("Recover this comment from a public archive");
  expect(
    screen.getByText("Couldn't reach the archive — try again"),
  ).toBeTruthy();
});

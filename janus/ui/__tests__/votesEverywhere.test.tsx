/**
 * A vote or save made in one place shows in the others: the feed's rows, the
 * open thread (pushed, or the iPad pane beside the list) and any list's card.
 */
import React from "react";
import { act, render, renderHook, screen } from "@testing-library/react-native";

import { PostCard } from "../components/PostCard";
import { useVoteOverlay } from "../screens/feed/useVoteOverlay";
import { usePostActions } from "../screens/post/usePostActions";
import { makeMockAdapter } from "./testUtils";
import { drainOutbox, enqueueVote } from "../../app/outbox";
import { hidePosts } from "../../app/viewerPosts";
import { useUnhidden } from "../postState";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { Vote } from "../../core/vote";
import type { Post } from "../../core/model";

jest.mock("../components/Toast", () => ({ showToast: jest.fn() }));

const post: Post = {
  ...mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world"),
  userVote: Vote.None,
  score: 100,
  saved: false,
};

const signedIn = () => {
  const vote = jest.fn(async (_id: string, userVote: Vote) => ({ userVote }));
  const save = jest.fn(async () => {});
  const adapter = makeMockAdapter("lemmy", {
    account: { ...makeMockAdapter("lemmy").account, isGuest: false },
    vote,
    save,
  } as never);
  return { adapter, vote, save };
};

const thread = (adapter: ReturnType<typeof makeMockAdapter>, p: Post) =>
  renderHook(() =>
    usePostActions({
      post: p,
      adapter,
      archived: false,
      embedded: false,
      requestLogin: jest.fn(),
      onDeleted: jest.fn(),
    }),
  );
const feed = (adapter: ReturnType<typeof makeMockAdapter>) =>
  renderHook(() => useVoteOverlay(() => adapter));

it("from the feed to the thread: opens voted and saved, and Save takes it back", async () => {
  const { adapter, save } = signedIn();
  const list = feed(adapter);
  await act(async () => {
    list.result.current.swipeVotePost(post, Vote.Up);
    list.result.current.swipeSavePost(post);
  });
  // The row opens its raw listing copy.
  const open = thread(adapter, post);
  expect(open.result.current).toMatchObject({
    vote: Vote.Up,
    score: 101,
    saved: true,
  });
  await act(async () => open.result.current.onToggleSave());
  // Used to send "save" again.
  expect(save).toHaveBeenLastCalledWith(post.id, false);
  expect(list.result.current.effectivePost(post).saved).toBe(false);
});

it("from the thread to the feed, and to a card in any other list", async () => {
  const { adapter } = signedIn();
  const list = feed(adapter);
  const open = thread(adapter, post);
  render(<PostCard post={post} onPress={() => {}} />);
  await act(async () => open.result.current.onVote(Vote.Down));
  await act(async () => open.result.current.onToggleSave());
  expect(list.result.current.effectivePost(post)).toMatchObject({
    userVote: Vote.Down,
    score: 99,
    saved: true,
  });
  expect(screen.getByLabelText(/99 points, downvoted.*saved/)).toBeTruthy();
});

it("a thread open as its queued vote is sent keeps it, without the clock", async () => {
  const { adapter, vote } = signedIn();
  // Cast before a relaunch: only the outbox knows of it.
  enqueueVote(post.id, Vote.Up);
  const open = thread(adapter, post);
  expect(open.result.current).toMatchObject({
    vote: Vote.Up,
    score: 101,
    votePending: true,
  });
  await act(async () => void (await drainOutbox(() => adapter)));
  expect(vote).toHaveBeenCalledWith(post.id, Vote.Up);
  expect(open.result.current).toMatchObject({
    vote: Vote.Up,
    score: 101,
    votePending: false,
  });
});

it("with a post hidden, a vote doesn't rebuild the list; another hide does", async () => {
  const { adapter } = signedIn();
  const other = { ...post, id: `${post.id}2` as Post["id"] };
  const third = { ...post, id: `${post.id}3` as Post["id"] };
  const posts = [post, other, third];
  hidePosts([other.id]);
  const { result } = renderHook(() => ({
    shown: useUnhidden(posts),
    // Re-renders with every vote, as the feed screen does.
    list: useVoteOverlay(() => adapter),
  }));
  const before = result.current.shown;
  expect(before).toEqual([post, third]);
  await act(async () => result.current.list.swipeVotePost(post, Vote.Up));
  expect(result.current.list.effectivePost(post).userVote).toBe(Vote.Up);
  expect(result.current.shown).toBe(before);
  act(() => hidePosts([third.id]));
  expect(result.current.shown).toEqual([post]);
});

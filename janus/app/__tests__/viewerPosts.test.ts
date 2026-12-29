/**
 * Your votes, saves and hides, shared by every screen (app/viewerPosts).
 */
import { readFileSync } from "fs";
import { join } from "path";

import {
  __resetViewerPosts,
  castPostVote,
  hiddenPostCount,
  hidePosts,
  isPostHidden,
  noteServerPosts,
  setPostSaved,
  setViewerAccountResolver,
  subscribeViewerPosts,
  unhidePosts,
  viewerStateOf,
  withViewerState,
} from "../viewerPosts";
import { __setOffline } from "../offline";
import { enqueueVote, queuedVoteFor, removeOutboxEntry } from "../outbox";
import { NetworkError, NotAuthenticatedError } from "../../core/errors";
import type { Post } from "../../core/model";
import { Vote } from "../../core/vote";
import { parseListingPartial } from "../../sources/reddit/shredditPage";

const ID = "lemmy:lemmy.world:post:1";
const copy = (over: Partial<Post> = {}): Post =>
  ({
    id: ID,
    source: "lemmy",
    instance: "lemmy.world",
    title: "A post",
    userVote: Vote.None,
    score: 10,
    saved: false,
    ...over,
  }) as Post;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const votes = (fn: (id: string, v: Vote) => Promise<unknown>) =>
  ({ vote: jest.fn(fn) }) as any;
const saves = (fn: (id: string, v: boolean) => Promise<unknown>) =>
  ({ save: jest.fn(fn) }) as any;
const taken = votes(async (_id, userVote) => ({ userVote }));

const MIN = 60_000;
let now = 1_800_000_000_000;
beforeEach(() => {
  now = 1_800_000_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

describe("one vote, every copy", () => {
  it("shows on a copy another screen holds, and on the raw one you voted on", async () => {
    const inFeed = copy();
    const inSearch = copy({ score: 14 });
    await castPostVote(taken, inFeed, Vote.Up);
    expect(viewerStateOf(inFeed)).toMatchObject({
      userVote: Vote.Up,
      score: 11,
    });
    expect(viewerStateOf(inSearch)).toMatchObject({
      userVote: Vote.Up,
      score: 15,
    });
  });

  it("the server's score replaces the guess, and survives taking the vote back", async () => {
    const p = copy();
    await castPostVote(
      votes(async () => ({ userVote: Vote.Up, score: 42 })),
      p,
      Vote.Up,
    );
    expect(viewerStateOf(p).score).toBe(42);
    // The thread opened from the card holds the shown copy, not the raw one.
    const opened = withViewerState(p);
    await castPostVote(taken, opened, Vote.None);
    expect(viewerStateOf(p)).toMatchObject({ userVote: Vote.None, score: 41 });
    expect(viewerStateOf(opened).score).toBe(41);
  });

  it("a refreshed copy that already counts the vote shows its own score", async () => {
    await castPostVote(taken, copy(), Vote.Up);
    const refreshed = copy({ userVote: Vote.Up, score: 350 });
    expect(withViewerState(refreshed)).toBe(refreshed);
  });

  it("a copy that lags behind the vote keeps it", async () => {
    await castPostVote(taken, copy(), Vote.Up);
    expect(viewerStateOf(copy({ score: 20 }))).toMatchObject({
      userVote: Vote.Up,
      score: 21,
    });
  });

  it("saving doesn't touch the score, and shows everywhere", async () => {
    await setPostSaved(
      saves(async () => {}),
      copy(),
      true,
    );
    expect(viewerStateOf(copy({ score: 99 }))).toEqual({
      userVote: Vote.None,
      score: 99,
      saved: true,
    });
  });

  it("hands back the same object until something changes", async () => {
    const p = copy();
    expect(withViewerState(p)).toBe(p);
    await castPostVote(taken, p, Vote.Up);
    const shown = withViewerState(p);
    await castPostVote(
      taken,
      copy({ id: "lemmy:lemmy.world:post:2" as Post["id"] }),
      Vote.Up,
    );
    expect(withViewerState(p)).toBe(shown);
  });
});

describe("answers", () => {
  it("a refusal puts back what the server last agreed to", async () => {
    const p = copy();
    await castPostVote(taken, p, Vote.Up);
    const error = new NotAuthenticatedError();
    const res = await castPostVote(
      votes(() => Promise.reject(error)),
      p,
      Vote.Down,
    );
    expect(res).toEqual({ status: "failed", error });
    expect(viewerStateOf(p)).toMatchObject({ userVote: Vote.Up, score: 11 });
  });

  it("with nothing agreed yet, a refusal goes back to the copy itself", async () => {
    const p = copy();
    await castPostVote(
      votes(() => Promise.reject(new NotAuthenticatedError())),
      p,
      Vote.Up,
    );
    expect(withViewerState(p)).toBe(p);
  });

  it("a refusal also comes off a copy kept with the write counted in", async () => {
    const p = copy();
    const [vote, save] = [deferred<unknown>(), deferred<unknown>()];
    const voting = castPostVote(
      votes(() => vote.promise),
      p,
      Vote.Up,
    );
    const saving = setPostSaved(
      saves(() => save.promise),
      p,
      true,
    );
    // The feed's cached page, or a thread opened before the answer.
    const kept = withViewerState(p);
    expect(kept).toMatchObject({ userVote: Vote.Up, score: 11, saved: true });
    vote.reject(new NotAuthenticatedError());
    save.reject(new NotAuthenticatedError());
    await Promise.all([voting, saving]);
    expect(viewerStateOf(kept)).toEqual({
      userVote: Vote.None,
      score: 10,
      saved: false,
    });
    expect(withViewerState(p)).toBe(p);
  });

  it("a refusal after a refresh goes back to the refreshed score", async () => {
    const refuse = votes(() => Promise.reject(new NotAuthenticatedError()));
    await castPostVote(refuse, copy(), Vote.Up);
    const refreshed = copy({ score: 500 });
    await castPostVote(refuse, refreshed, Vote.Up);
    expect(withViewerState(refreshed)).toBe(refreshed);
  });

  it("an older vote's late refusal says nothing about the newer one", async () => {
    const p = copy();
    const up = deferred<unknown>();
    const first = castPostVote(
      votes(() => up.promise),
      p,
      Vote.Up,
    );
    await castPostVote(taken, p, Vote.Down);
    up.reject(new NotAuthenticatedError());
    expect(await first).toEqual({ status: "superseded" });
    expect(viewerStateOf(p)).toMatchObject({ userVote: Vote.Down, score: 9 });
  });

  it("offline, votes queue with their title and saves are refused", async () => {
    __setOffline(true);
    const p = copy();
    const adapter = { ...taken, ...saves(async () => {}) };
    expect(await castPostVote(adapter, p, Vote.Up)).toEqual({
      status: "queued",
    });
    expect(queuedVoteFor(ID)).toBe(Vote.Up);
    expect(viewerStateOf(p).userVote).toBe(Vote.Up);
    expect(await setPostSaved(adapter, p, true)).toEqual({ status: "offline" });
    expect(adapter.save).not.toHaveBeenCalled();
    expect(viewerStateOf(p).saved).toBe(false);
  });

  it("a dropped connection queues the vote instead of losing it", async () => {
    const res = await castPostVote(
      votes(() => Promise.reject(new NetworkError("down"))),
      copy(),
      Vote.Up,
    );
    expect(res).toEqual({ status: "queued" });
    expect(queuedVoteFor(ID)).toBe(Vote.Up);
  });

  it("a vote queued before a relaunch still shows", () => {
    enqueueVote(ID, Vote.Down);
    __resetViewerPosts();
    expect(viewerStateOf(copy())).toMatchObject({
      userVote: Vote.Down,
      score: 9,
    });
  });
});

describe("catching up with the server", () => {
  it("a page fetched well after the vote wins: you changed it elsewhere", async () => {
    const old = copy();
    await castPostVote(taken, old, Vote.Up);
    await setPostSaved(
      saves(async () => {}),
      old,
      true,
    );
    now += 10 * MIN;
    noteServerPosts([copy({ userVote: Vote.Down, score: 30 })], now);
    // Copies fetched before the vote follow too.
    expect(viewerStateOf(old)).toEqual({
      userVote: Vote.Down,
      score: 30,
      saved: false,
    });
  });

  it("a page requested around the vote doesn't flash it away", async () => {
    const p = copy();
    const requestedAt = now;
    await castPostVote(taken, p, Vote.Up);
    noteServerPosts([copy()], requestedAt);
    now += 20_000; // Reddit's listings lag its own votes
    noteServerPosts([copy()], now);
    expect(viewerStateOf(p).userVote).toBe(Vote.Up);
  });

  it("a web page that can't say how you voted or what you saved changes nothing", async () => {
    const read = () =>
      parseListingPartial(
        readFileSync(
          join(
            __dirname,
            "../../sources/reddit/__fixtures__/shredditListing.html",
          ),
          "utf8",
        ),
      ).items;
    const [p] = read();
    await castPostVote(taken, p, Vote.Up);
    await setPostSaved(
      saves(async () => {}),
      p,
      true,
    );
    now += 2 * MIN;
    noteServerPosts(read(), now);
    expect(viewerStateOf(p)).toEqual({
      userVote: Vote.Up,
      score: p.score + 1,
      saved: true,
    });
  });

  it("a feed's bare cells can say how you voted, but not what you saved", async () => {
    const ext = { source: "reddit" as const, partial: true };
    const p = copy({ ext });
    await castPostVote(taken, p, Vote.Up);
    await setPostSaved(
      saves(async () => {}),
      p,
      true,
    );
    now += 2 * MIN;
    noteServerPosts([copy({ ext })], now);
    expect(viewerStateOf(p)).toMatchObject({
      userVote: Vote.None,
      saved: true,
    });
  });

  it("a queued vote is yours until it's sent, and for a while after", async () => {
    __setOffline(true);
    const p = copy();
    await castPostVote(taken, p, Vote.Up);
    __setOffline(false);
    now += 60 * MIN;
    noteServerPosts([copy()], now);
    expect(viewerStateOf(p).userVote).toBe(Vote.Up);
    // Landing: the outbox sends while the feed refetches the old page.
    removeOutboxEntry(`vote:${ID}`);
    noteServerPosts([copy()], now);
    expect(viewerStateOf(p).userVote).toBe(Vote.Up);
    now += 10 * MIN;
    noteServerPosts([copy()], now);
    expect(viewerStateOf(p).userVote).toBe(Vote.None);
  });
});

it("one account's votes never show as another's", async () => {
  let me = "reddit:www.reddit.com:user:alice";
  setViewerAccountResolver(() => me);
  const p = copy();
  await castPostVote(taken, p, Vote.Up);
  me = "reddit:www.reddit.com:user:bob";
  expect(viewerStateOf(p).userVote).toBe(Vote.None);
  me = "reddit:www.reddit.com:user:Alice";
  expect(viewerStateOf(p).userVote).toBe(Vote.Up);
});

it("hidden posts stay hidden across a relaunch, until undone", () => {
  const fn = jest.fn();
  const off = subscribeViewerPosts(fn);
  hidePosts([ID, "lemmy:lemmy.world:post:2"]);
  expect(fn).toHaveBeenCalledTimes(1);
  __resetViewerPosts();
  expect(isPostHidden(ID)).toBe(true);
  expect(hiddenPostCount()).toBe(2);
  unhidePosts([ID]);
  expect(isPostHidden(ID)).toBe(false);
  off();
});

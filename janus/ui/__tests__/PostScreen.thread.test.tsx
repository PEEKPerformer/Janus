/**
 * PostScreen behaviours that need a list with a ref (jump FAB, search
 * scrolling, W32 scroll-to-new) plus W2 routing and locked/archived gating.
 * The FlashList mock here extends the global one with an imperative handle
 * and exposes the latest props so a test can drive viewability.
 */
import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { PostScreen } from "../screens/PostScreen";
import { AdapterProvider } from "../AdapterContext";
import { AccountManager } from "../../app/AccountManager";
import { ToastProvider } from "../components/Toast";
import * as reportFlow from "../reportFlow";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import {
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
import { buildId } from "../../core/ids";
import { NetworkError, NotAuthenticatedError } from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import type { Comment, Post } from "../../core/model";
import { COMMENTS_CACHE, commentsCacheKey } from "../../app/contentCaches";
import * as am from "../../app/aiLensAutoMute";
import {
  initThreadVisits,
  recordVisit,
  updateVisitScroll,
} from "../../app/threadVisits";
import { setAutoMuteEnabled } from "../../app/aiLensPolicy";

type FlashApi = {
  scrollToIndex: jest.Mock;
  scrollToOffset: jest.Mock;
  props: Record<string, any> | null;
};
const flash = (): FlashApi => (globalThis as any).__flash;

/* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories can't use imports */
jest.mock("@shopify/flash-list", () => {
  const React = require("react");
  const { View } = require("react-native");
  const resolve = (C: any) =>
    typeof C === "function" ? React.createElement(C) : (C ?? null);
  const FlashList = React.forwardRef((props: any, ref: any) => {
    React.useImperativeHandle(ref, () => ({
      scrollToIndex: (a: unknown) =>
        (globalThis as any).__flash.scrollToIndex(a),
      scrollToOffset: (a: unknown) =>
        (globalThis as any).__flash.scrollToOffset(a),
      getLayout: (i: number) => ({ y: i * 100, height: 100 }),
    }));
    (globalThis as any).__flash.props = props;
    const { data = [], renderItem, keyExtractor } = props;
    return React.createElement(
      View,
      null,
      resolve(props.ListHeaderComponent),
      data.length === 0
        ? resolve(props.ListEmptyComponent)
        : data.map((item: any, index: number) =>
            React.createElement(
              React.Fragment,
              { key: keyExtractor ? keyExtractor(item, index) : index },
              renderItem({ item, index }),
            ),
          ),
    );
  });
  return { FlashList };
});
/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => {
  (globalThis as any).__flash = {
    scrollToIndex: jest.fn(),
    scrollToOffset: jest.fn(),
    props: null,
  } satisfies FlashApi;
});

const worldPost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const comments = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, worldPost.id, "lemmy.world"),
);

function signedIn(instance: string) {
  return {
    id: buildId({ source: "lemmy", instance, kind: "user", nativeId: "me" }),
    source: "lemmy" as const,
    instance,
    username: "me",
    isGuest: false,
  };
}

function renderPost(
  post: Post,
  opts: {
    adapters?: ReturnType<typeof makeAdapters>;
    manager?: AccountManager;
    settings?: Partial<JanusSettings>;
    params?: Record<string, unknown>;
  } = {},
) {
  const provider = opts.manager
    ? { manager: opts.manager }
    : { adapters: opts.adapters ?? makeAdapters() };
  return render(
    <AdapterProvider {...provider} initialSource="lemmy" initialScope="lemmy">
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...opts.settings }}>
        <ToastProvider>
          <PostScreen
            navigation={mockNavigation as any}
            route={mockRoute({ post, ...opts.params }) as any}
          />
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
}

describe("W2: writes go through the adapter that owns the post", () => {
  it("a lemmy.ml post opened while lemmy.world is focused uses lemmy.ml", async () => {
    const mlPost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.ml");
    const mlComments = lemmyCommentsFixture.comments.map((cv: unknown) =>
      mapLemmyComment(cv, mlPost.id, "lemmy.ml"),
    );
    const world = makeMockAdapter("lemmy", {
      account: signedIn("lemmy.world"),
      getComments: jest.fn(async () => ({ items: [] })),
      vote: jest.fn(async () => {}),
    } as unknown as Partial<SourceAdapter>);
    const ml = makeMockAdapter("lemmy", {
      instance: "lemmy.ml",
      account: signedIn("lemmy.ml"),
      getComments: jest.fn(async () => ({ items: mlComments })),
      vote: jest.fn(async () => {}),
    } as unknown as Partial<SourceAdapter>);
    const manager = AccountManager.fromAdapters({
      reddit: makeMockAdapter("reddit"),
      lemmy: [world, ml],
    });
    // Sanity: lemmy.world is the focused ("back-compat") Lemmy adapter.
    expect(manager.primaryLemmy().instance).toBe("lemmy.world");

    renderPost(mlPost, { manager });
    expect(await screen.findByText("OP top comment")).toBeTruthy();
    expect(ml.getComments).toHaveBeenCalledWith(mlPost.id, expect.anything());
    expect(world.getComments).not.toHaveBeenCalled();

    fireEvent.press(screen.getAllByLabelText("Upvote")[0]);
    await waitFor(() =>
      expect(ml.vote).toHaveBeenCalledWith(mlPost.id, expect.any(Number)),
    );
    expect(world.vote).not.toHaveBeenCalled();
  });
});

describe("locked / archived threads (T2 / W16)", () => {
  const signed = { account: signedIn("lemmy.world") };

  it("shows the lock, closes replies, and says why", async () => {
    const lockedPost: Post = { ...worldPost, interactionStatus: "locked" };
    const submitComment = jest.fn();
    renderPost(lockedPost, {
      adapters: makeAdapters({
        lemmy: {
          ...signed,
          getComments: async () => ({ items: comments }),
          submitComment,
        },
      }),
    });
    await screen.findByText("OP top comment");
    expect(screen.getByText("Locked — new comments are off")).toBeTruthy();
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
    fireEvent.press(screen.getByLabelText(/Comments are locked/));
    expect(await screen.findByText("This thread is locked")).toBeTruthy();
    expect(screen.queryByLabelText("Comment text")).toBeNull();
    // The comment menu has no Reply either.
    fireEvent.press(screen.getAllByLabelText("Comment actions")[0]);
    await screen.findByLabelText("Share comment");
    expect(screen.queryByLabelText("Reply")).toBeNull();
    expect(submitComment).not.toHaveBeenCalled();
  });

  it("archived: voting is closed too", async () => {
    const archivedPost: Post = { ...worldPost, interactionStatus: "archived" };
    renderPost(archivedPost, {
      adapters: makeAdapters({
        lemmy: { ...signed, getComments: async () => ({ items: [] }) },
      }),
    });
    expect(
      await screen.findByText("Archived — voting and replies are closed"),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Upvote")).toBeNull();
    expect(await screen.findByText("Comments are locked")).toBeTruthy();
  });

  it("a guest's comment attempt offers Sign in", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
    });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("Add a comment"));
    expect(await screen.findByText("Sign in to comment")).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
  });
});

describe("jump button (T8)", () => {
  it("moves relative to the viewport, never wraps, long-press goes back", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
    });
    await screen.findByText("OP top comment");
    // Rows: 0 = c10 (root), 1 = c11 (reply), 2 = c12 (root).
    const fab = screen.getByTestId("jump-fab");
    fireEvent.press(fab);
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 0 }),
    );
    // The reader scrolls down into c11 by hand.
    act(() => {
      flash().props!.onViewableItemsChanged({
        viewableItems: [{ index: 1 }, { index: 2 }],
      });
    });
    fireEvent.press(fab);
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 2 }),
    );
    // Already at the last root: nothing (a warning haptic), no wrap to 0.
    const calls = flash().scrollToIndex.mock.calls.length;
    fireEvent.press(fab);
    expect(flash().scrollToIndex.mock.calls.length).toBe(calls);
    // Long-press: the previous root.
    fireEvent(fab, "longPress");
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 0 }),
    );
  });
});

describe("where the jump button is", () => {
  const open = async (settings: Partial<JanusSettings>) => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
      settings,
    });
    await screen.findByText("OP top comment");
  };

  it("can be hidden", async () => {
    await open({ jumpButton: "hidden" });
    expect(screen.queryByTestId("jump-fab")).toBeNull();
  });

  it("moves to the other side and still jumps", async () => {
    await open({});
    const actions = () =>
      screen
        .getByTestId("jump-fab")
        .props.accessibilityActions.map((a: any) => a.name);
    expect(actions()).toContain("Move to the left");
    fireEvent(screen.getByTestId("jump-fab"), "accessibilityAction", {
      nativeEvent: { actionName: "Move to the left" },
    });
    expect(actions()).toContain("Move to the right");
    fireEvent.press(screen.getByTestId("jump-fab"));
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 0 }),
    );
  });
});

describe("fold thread", () => {
  const shown = () =>
    flash().props!.data.map(
      (r: any) => `${r.comment.body.text}${r.collapsed ? " (folded)" : ""}`,
    );
  const fold = async () => {
    // Rows: 0 = c10 (root), 1 = c11 (its reply), 2 = c12 (root).
    fireEvent.press(screen.getAllByLabelText("Comment actions")[1]);
    fireEvent.press(await screen.findByLabelText("Fold thread"));
  };
  const open = async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
    });
    await screen.findByText("OP top comment");
  };

  it("deep in one, folds it up to the top and brings the next to where you were", async () => {
    await open();
    const [root, reply, next] = shown();
    act(() => {
      flash().props!.onScroll({ nativeEvent: { contentOffset: { y: 20 } } });
      flash().props!.onViewableItemsChanged({
        viewableItems: [{ index: 0 }, { index: 1 }, { index: 2 }],
      });
    });
    await fold();
    expect(shown()).toEqual([`${root} (folded)`, next]);
    expect(shown()).not.toContain(reply);
    // The reply was 100 - 20 below the top: that's where the next one goes.
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith({
      index: 1,
      animated: false,
      viewPosition: 0,
      viewOffset: -80,
    });
    expect((globalThis as any).__announcements).toContain("Thread folded");
  });

  it("with its top-level comment in view, nothing scrolls", async () => {
    await open();
    const before = flash().scrollToIndex.mock.calls.length;
    await fold();
    expect(shown()[0]).toMatch(/\(folded\)$/);
    expect(flash().scrollToIndex.mock.calls.length).toBe(before);
  });

  it("the last one comes back to its own line", async () => {
    await open();
    act(() => {
      flash().props!.onViewableItemsChanged({ viewableItems: [{ index: 2 }] });
    });
    fireEvent.press(screen.getAllByLabelText("Comment actions")[2]);
    fireEvent.press(await screen.findByLabelText("Fold thread"));
    expect(shown()[2]).toMatch(/\(folded\)$/);
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 2, viewPosition: 0 }),
    );
  });
});

describe("replies that start folded", () => {
  it("open where you are, without going back up to the comment's start", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
      settings: { startRepliesFolded: true },
    });
    const top = await screen.findByText("OP top comment");
    expect(screen.queryByText("A reply")).toBeNull();
    // Read down to its last line: it's the first row, its top off the screen.
    act(() => {
      flash().props!.onViewableItemsChanged({ viewableItems: [{ index: 0 }] });
    });
    fireEvent.press(top);
    expect(screen.getByText("A reply")).toBeTruthy();
    expect(flash().scrollToIndex).not.toHaveBeenCalled();
    // Folding it from there still brings its line back (T9).
    fireEvent.press(top);
    expect(screen.queryByText("A reply")).toBeNull();
    expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 0 }),
    );
  });

  it("don't take you to where you were when more of it was open", async () => {
    await initThreadVisits();
    recordVisit(worldPost, Date.now() - 60_000);
    updateVisitScroll(worldPost.id, 9000);
    const open = async (startRepliesFolded: boolean) => {
      flash().scrollToOffset.mockClear();
      const view = renderPost(worldPost, {
        adapters: makeAdapters({
          lemmy: { getComments: async () => ({ items: comments }) },
        }),
        settings: { startRepliesFolded },
      });
      await screen.findByText("OP top comment");
      await settle();
      // The restore waits a moment for the rows to be laid out.
      await act(() => new Promise<void>((done) => setTimeout(done, 200)));
      const [to] = flash().scrollToOffset.mock.calls;
      // You read on, and leave.
      updateVisitScroll(worldPost.id, 1500);
      view.unmount();
      return to?.[0].offset;
    };
    // Read in full, on another day or before you turned this on.
    expect(await open(true)).toBeUndefined();
    // Left and opened again: it has what you opened, so the place is right.
    expect(await open(true)).toBe(1500);
    expect(await open(false)).toBe(1500);
    expect(await open(true)).toBeUndefined();
  });
});

describe("find in thread (T19)", () => {
  const automod = mapLemmyComment(
    {
      comment: {
        id: 300,
        content: "Please follow the rules.",
        path: "0.300",
        published: "2024-05-01T12:20:00",
        ap_id: "https://lemmy.world/comment/300",
      },
      creator: { name: "AutoModerator" },
      counts: { score: 1, child_count: 1 },
    },
    worldPost.id,
    "lemmy.world",
  );
  const buried = mapLemmyComment(
    {
      comment: {
        id: 301,
        content: "a needle under the bot",
        path: "0.300.301",
        published: "2024-05-01T12:21:00",
        ap_id: "https://lemmy.world/comment/301",
      },
      creator: { name: "carol" },
      counts: { score: 1 },
    },
    worldPost.id,
    "lemmy.world",
  );

  it("searches collapsed subtrees, expands them and jumps to the hit", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: {
          getComments: async () => ({ items: [...comments, automod, buried] }),
        },
      }),
      settings: { collapseAutoModerator: true },
    });
    await screen.findByText("OP top comment");
    // AutoModerator starts collapsed — its reply isn't rendered.
    await waitFor(() =>
      expect(
        screen.queryByText("a needle under the bot"),
      ).not.toBeOnTheScreen(),
    );
    fireEvent.press(screen.getByLabelText("Search comments"));
    fireEvent.changeText(screen.getByLabelText("Find in thread"), "needle");
    // Debounced: no Return needed. The hit's ancestors expand, then scroll.
    expect(await screen.findByText("a needle under the bot")).toBeTruthy();
    expect(await screen.findByText("1 of 1")).toBeTruthy();
    await waitFor(() =>
      expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ index: 4 }),
      ),
    );
  });

  it("reaches a hit under replies that start folded", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: {
          getComments: async () => ({ items: [...comments, automod, buried] }),
        },
      }),
      settings: { startRepliesFolded: true },
    });
    await screen.findByText("OP top comment");
    // Only the top level, each with its count.
    expect(screen.getAllByText("1 reply")).toHaveLength(2);
    expect(screen.queryByText("a needle under the bot")).toBeNull();
    fireEvent.press(screen.getByLabelText("Search comments"));
    fireEvent.changeText(screen.getByLabelText("Find in thread"), "needle");
    expect(await screen.findByText("a needle under the bot")).toBeTruthy();
    // The other one stays folded.
    expect(screen.getAllByText("1 reply")).toHaveLength(1);
    await waitFor(() =>
      expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ index: 3 }),
      ),
    );
  });

  it("says 'No matches' instead of '0'", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
    });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("Search comments"));
    fireEvent.changeText(screen.getByLabelText("Find in thread"), "zzzz");
    expect(await screen.findByText("No matches")).toBeTruthy();
  });
});

describe("focus + posting feedback (T25 / W32)", () => {
  it("toasts when the deep-linked comment is nowhere to be found", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
      params: { focusCommentId: "lemmy:lemmy.world:comment:999999" },
    });
    expect(
      await screen.findByText("That comment was deleted or removed"),
    ).toBeTruthy();
  });

  it("a stale cached thread refetches for an inbox reply it doesn't have yet", async () => {
    const reply = mapLemmyComment(
      {
        comment: {
          id: 777,
          content: "the reply you were notified about",
          path: "0.777",
          published: "2024-06-01T00:00:00Z",
          ap_id: "https://lemmy.world/comment/777",
        },
        creator: { id: 5, name: "dana" },
        counts: { score: 1 },
      },
      worldPost.id,
      "lemmy.world",
    );
    // Opened before: a FRESH cached copy (cache-first would skip the network).
    COMMENTS_CACHE.write(
      commentsCacheKey("lemmy", worldPost.id, "Top"),
      { items: comments },
      Date.now(),
    );
    const getComments = jest.fn(async () => ({
      items: [...comments, reply],
    }));
    renderPost(worldPost, {
      adapters: makeAdapters({ lemmy: { getComments } }),
      params: { focusCommentId: reply.id },
    });
    expect(
      await screen.findByText("the reply you were notified about"),
    ).toBeTruthy();
    await waitFor(
      () =>
        expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
          expect.objectContaining({ index: 3 }),
        ),
      { timeout: 2000 },
    );
    expect(
      screen.queryByText("That comment was deleted or removed"),
    ).toBeNull();
  });

  it("scrolls to a freshly posted reply", async () => {
    const created = mapLemmyComment(
      {
        comment: {
          id: 999,
          content: "my new reply",
          path: "0.999",
          published: "2024-06-01T00:00:00Z",
          ap_id: "https://lemmy.world/comment/999",
        },
        creator: { name: "me" },
        counts: { score: 1 },
      },
      worldPost.id,
      "lemmy.world",
    );
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: {
          account: signedIn("lemmy.world"),
          getComments: async () => ({ items: comments }),
          submitComment: jest.fn(async () => created),
        },
      }),
    });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("Add a comment"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "my new reply");
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(await screen.findByText("Comment posted")).toBeTruthy();
    await waitFor(() =>
      expect(flash().scrollToIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ index: 3 }),
      ),
    );
  });
});

describe("embedded in the split view (T13)", () => {
  it("has no Back button", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: [] }) },
      }),
      params: { embedded: true },
    });
    await screen.findByText("No comments yet");
    expect(screen.queryByLabelText("Back")).toBeNull();
  });
});

describe("composer + report wiring (W1/W3/W7/W17)", () => {
  const signedAdapters = (over: Partial<SourceAdapter> = {}) =>
    makeAdapters({
      lemmy: {
        account: signedIn("lemmy.world"),
        getComments: async () => ({ items: comments }),
        ...over,
      },
    });

  it("a reply shows what it answers; Quote in reply pre-fills a blockquote", async () => {
    renderPost(worldPost, { adapters: signedAdapters() });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getAllByLabelText("Comment actions")[0]);
    fireEvent.press(await screen.findByLabelText("Quote in reply"));
    const input = await screen.findByLabelText("Comment text");
    expect(String(input.props.value)).toMatch(/^> OP top comment/);
    expect(screen.getByLabelText("alice wrote")).toBeTruthy();
    expect(screen.getByTestId("composer-identity")).toBeTruthy();
  });

  it("a failed reply stays open with an inline error + Retry (and a Sign in for auth)", async () => {
    const submitComment = jest
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new NotAuthenticatedError());
    renderPost(worldPost, { adapters: signedAdapters({ submitComment }) });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("Add a comment"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "my reply");
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(await screen.findByLabelText("Retry")).toBeTruthy();
    // Still open, text kept (the composer keeps the draft on rejection).
    expect(screen.getByLabelText("Comment text").props.value).toBe("my reply");
    fireEvent.press(screen.getByLabelText("Retry"));
    await waitFor(() => expect(submitComment).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Sign in")).toBeTruthy();
  });

  it("a reply that may have posted has no Retry beside that warning", async () => {
    const submitComment = jest
      .fn()
      .mockRejectedValue(new NetworkError("lemmy.world timed out."));
    renderPost(worldPost, { adapters: signedAdapters({ submitComment }) });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("Add a comment"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "my reply");
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(await screen.findByText(/your reply may have posted/)).toBeTruthy();
    expect(screen.queryByLabelText("Retry")).toBeNull();
    // Looked, and it isn't there: sending it again is still possible.
    fireEvent.press(screen.getByLabelText("Post comment"));
    await waitFor(() => expect(submitComment).toHaveBeenCalledTimes(2));
  });

  it("reports open the report sheet through the owning adapter", async () => {
    const spy = jest
      .spyOn(reportFlow, "openReportFor")
      .mockImplementation(() => {});
    const adapters = signedAdapters({ reportContent: jest.fn() });
    renderPost(worldPost, { adapters });
    await screen.findByText("OP top comment");
    fireEvent.press(screen.getByLabelText("More"));
    fireEvent.press(await screen.findByLabelText("Report post"));
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "post",
          target: worldPost.id,
          adapter: adapters.lemmy,
          community: worldPost.community,
        }),
      ),
    );
    spy.mockRestore();
  });
});

describe("pictures in the comments of a covered post", () => {
  const withPicture = comments.map((c: Comment, i: number) =>
    i ? c : { ...c, body: { text: "![proof](https://i.redd.it/proof.png)" } },
  );
  const show = (over: Partial<Post>, settings: Partial<JanusSettings> = {}) =>
    renderPost(
      { ...worldPost, ...over },
      {
        adapters: makeAdapters({
          lemmy: {
            account: signedIn("lemmy.world"),
            getComments: async () => ({ items: withPicture }),
          },
        }),
        settings,
      },
    );

  it("wait for a tap, as the post's own do", async () => {
    show({ isNSFW: true });
    fireEvent.press(await screen.findByText("NSFW image · tap to view"));
    expect(screen.getByLabelText("Open image: proof")).toBeTruthy();
  });

  it("a spoiler's too, and in the reply box's excerpt", async () => {
    show({ isSpoiler: true });
    await screen.findByText("SPOILER image · tap to view");
    fireEvent.press(screen.getAllByLabelText("Comment actions")[0]);
    fireEvent.press(await screen.findByLabelText("Quote in reply"));
    fireEvent.press(await screen.findByLabelText("alice wrote"));
    expect(screen.getAllByText("SPOILER image · tap to view")).toHaveLength(2);
    expect(screen.queryByLabelText("Open image: proof")).toBeNull();
  });

  it("are just there when you've turned the blur off", async () => {
    show({ isNSFW: true }, { blurNsfw: false });
    expect(await screen.findByLabelText("Open image: proof")).toBeTruthy();
  });
});

describe("muted authors' comments fold into a stub", () => {
  const carol = comments.find((c: Comment) => c.author.handle === "carol")!;
  const muted = (handle = "carol") => ({
    filters: {
      ...DEFAULT_SETTINGS.filters,
      mutedUsers: [carol.author.id],
      mutedLabels: { [carol.author.id]: handle },
    },
  });

  it("a muted user's comment is a tappable stub, never silently gone", async () => {
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
      settings: muted(),
    });
    await screen.findByText("OP top comment");
    expect(screen.queryByText("A reply")).toBeNull();
    fireEvent.press(
      screen.getByLabelText(
        "Comment hidden: from a muted user. Tap to show it.",
      ),
    );
    expect(await screen.findByText("A reply")).toBeTruthy();
  });

  it("an AI Lens auto-mute says so", async () => {
    setAutoMuteEnabled(true);
    am.setAutoMuteContext({ ownKeys: [] });
    const text = (n: number) =>
      `Honestly I think that the best way to handle this is to ask your landlord about it first, because they would know what the rules are for the building and what you can do. ${n}`;
    for (const n of [1, 2])
      am.noteAiVerdict(
        {
          itemId: `lemmy:lemmy.world:comment:9${n}`,
          kind: "comment",
          postId: worldPost.id,
          text: text(n),
          author: { id: carol.author.id, handle: "carol" },
        },
        {
          index: 3,
          label: "Fully AI-generated",
          probs: [0.01, 0.01, 0.02, 0.96],
          confidence: 0.96,
          peakIndex: 3,
          windows: 1,
          tokens: 200,
          truncated: false,
        },
      );
    am.markApplied(am.listAutoMutes()[0].key);
    renderPost(worldPost, {
      adapters: makeAdapters({
        lemmy: { getComments: async () => ({ items: comments }) },
      }),
      settings: muted(),
    });
    await screen.findByText("OP top comment");
    expect(screen.getByText("Muted by AI Lens — show")).toBeTruthy();
    expect(screen.queryByText("A reply")).toBeNull();
  });
});

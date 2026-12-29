/**
 * A thread opened at one comment (an inbox reply, a profile's comment, a
 * watch hit) gets you to that comment, whether or not the thread's first
 * page has it. The FlashList mock adds the imperative handle, so a test can
 * see where the list was sent.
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
import { ToastProvider } from "../components/Toast";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { COMMENTS_CACHE, commentsCacheKey } from "../../app/contentCaches";
import { __resetOffline, __setOffline } from "../../app/offline";
import { makeAdapters, mockNavigation, mockRoute, settle } from "./testUtils";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { NetworkError, NotFoundError } from "../../core/errors";
import type { Comment } from "../../core/model";

const list = () =>
  (globalThis as any).__list as {
    sentTo: jest.Mock;
    props: any;
    mounts: number;
  };

/* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories can't use imports */
jest.mock("@shopify/flash-list", () => {
  const React = require("react");
  const { View } = require("react-native");
  const FlashList = React.forwardRef((props: any, ref: any) => {
    const l = (globalThis as any).__list;
    React.useImperativeHandle(ref, () => ({
      scrollToIndex: ({ index }: { index: number }) =>
        l.sentTo(l.props.data[index].comment.body.text),
      scrollToOffset: ({ offset }: { offset: number }) => l.sentTo(offset),
    }));
    l.props = props;
    React.useEffect(() => void l.mounts++, []);
    const { data = [], renderItem, keyExtractor } = props;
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
  });
  return { FlashList };
});
/* eslint-enable @typescript-eslint/no-require-imports */

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
/** `at("1.2.3")` is comment 3, answering 2, answering 1; its text is "c3". */
const at = (path: string, more = false): Comment => {
  const id = Number(path.split(".").pop());
  return {
    ...mapLemmyComment(
      {
        comment: {
          id,
          content: `c${id}`,
          path: `0.${path}`,
          published: "2024-05-01T12:00:00Z",
          ap_id: `https://lemmy.world/comment/${id}`,
        },
        creator: { id: 5, name: "dana" },
        counts: { score: 1 },
      },
      post.id,
      "lemmy.world",
    ),
    ...(more && {
      loadMore: { kind: "lemmy-subtree", parentId: id, depth: 1 } as const,
    }),
  };
};

/** getComments: the thread's page, or `alone` for one comment. */
function source(page: Comment[] | (() => Comment[]), alone?: () => unknown) {
  return jest.fn(async (_id: string, opts: { parentId?: string }) => {
    if (opts.parentId) return { items: (await alone?.()) as Comment[] };
    return { items: typeof page === "function" ? page() : page };
  });
}

let show: (params: object) => void;
function open(
  getComments: jest.Mock,
  focus: Comment,
  over: object = {},
  settings: Partial<JanusSettings> = {},
) {
  const adapters = makeAdapters({ lemmy: { getComments, ...over } });
  const ui = (params: object) => (
    <AdapterProvider
      adapters={adapters}
      initialSource="lemmy"
      initialScope="lemmy"
    >
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
        <ToastProvider>
          <PostScreen
            navigation={mockNavigation as any}
            route={mockRoute({ post, ...params }) as any}
          />
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>
  );
  const view = render(ui({ focusCommentId: focus.id }));
  show = (params) => view.rerender(ui(params));
}
const rows = () =>
  list().props.data.map(
    (r: any) => `${r.loadMore ? "more of " : ""}${r.comment.body.text}`,
  );
const singles = (getComments: jest.Mock) =>
  getComments.mock.calls.filter(([, o]) => o.parentId);
const landedOn = (text: string) =>
  waitFor(() => expect(list().sentTo).toHaveBeenLastCalledWith(text), {
    timeout: 2000,
  });
const cached = (items: Comment[]) =>
  COMMENTS_CACHE.write(
    commentsCacheKey("lemmy", post.id, "Top"),
    { items },
    Date.now(),
  );

beforeEach(() => {
  (globalThis as any).__list = { sentTo: jest.fn(), props: null, mounts: 0 };
});
afterEach(() => __resetOffline());

describe("a comment the loaded thread has", () => {
  it("is scrolled to, and costs nothing more", async () => {
    const get = source([at("1"), at("1.2"), at("3")]);
    open(get, at("3"));
    await landedOn("c3");
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("conversation-bar")).toBeNull();
  });

  it("is unfolded to, in threads that start with replies folded", async () => {
    const get = source([at("1"), at("1.2"), at("1.2.3"), at("4"), at("4.5")]);
    open(get, at("1.2.3"), {}, { startRepliesFolded: true });
    await landedOn("c3");
    // Only its own way there: the other thread is as it started.
    expect(rows()).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("another comment asked for in the same thread (a notification) goes there too", async () => {
    open(source([at("1"), at("1.2"), at("3")]), at("3"));
    await landedOn("c3");
    show({ focusCommentId: at("2").id });
    await landedOn("c2");
    // …and the first one again.
    show({ focusCommentId: at("3").id });
    await landedOn("c3");
  });
});

describe("a comment it doesn't have", () => {
  const busy = [at("1", true), at("5", true)];

  it("under one it does: joins the thread there, even under a folded comment", async () => {
    const get = source(busy, () => [at("1"), at("1.2"), at("1.2.3")]);
    open(get, at("3"));
    await landedOn("c3");
    // All of c1's replies came along, so its "load more" is gone; c5's isn't.
    expect(rows()).toEqual(["c1", "c2", "c3", "c5", "more of c5"]);
    expect(screen.queryByTestId("conversation-bar")).toBeNull();
    expect(singles(get)).toHaveLength(1);

    // Folded: the thread opens up for it.
    fireEvent.press(screen.getByText("c5"));
    get.mockImplementation(async () => ({ items: [at("5"), at("5.6")] }));
    show({ focusCommentId: at("5.6").id });
    await landedOn("c6");
  });

  it('a "load more" stays while the answer says there is more', async () => {
    open(
      source(busy, () => [at("1", true), at("1.2"), at("1.2.3")]),
      at("3"),
    );
    await landedOn("c3");
    expect(rows()).toEqual([
      "c1",
      "c2",
      "c3",
      "more of c1",
      "c5",
      "more of c5",
    ]);
  });

  it("shown alone, there's nothing else in it", async () => {
    // A reply joined the thread first; it isn't part of the next conversation.
    let alone = [at("1", true), at("1.2")];
    open(
      source(busy, () => alone),
      at("2"),
    );
    await landedOn("c2");
    alone = [at("7"), at("7.9")];
    show({ focusCommentId: at("9").id });
    await landedOn("c9");
    expect(rows()).toEqual(["c7", "c9"]);
    fireEvent.press(screen.getByLabelText("Show full thread"));
    expect(rows()).toContain("c2");
  });

  it("shown alone, it takes the replies you load and what you say to the post", async () => {
    open(
      source(busy, () => [at("7"), at("7.9", true)]),
      at("9"),
      {
        account: {
          id: "me",
          source: "lemmy",
          instance: "lemmy.world",
          username: "me",
          isGuest: false,
        },
        loadMoreComments: async () => [at("7.9"), at("7.9.10")],
        submitComment: async () => at("11"),
      },
    );
    await landedOn("c9");
    await act(async () =>
      fireEvent.press(screen.getByLabelText(/^Load more replies/)),
    );
    fireEvent.press(screen.getByLabelText("Add a comment"));
    fireEvent.changeText(screen.getByLabelText("Comment text"), "hello");
    await act(async () =>
      fireEvent.press(screen.getByLabelText("Post comment")),
    );
    expect(rows()).toEqual(["c7", "c9", "c10", "c11"]);
    await settle();
  });

  it('shown alone: what it brought leaves no "load more" in the full thread', async () => {
    // Pulled down while it's looked for; c7 is on the first page by then, but
    // the conversation is in first.
    const answers: ((items: Comment[]) => void)[] = [];
    let calls = 0;
    open(
      jest.fn(() =>
        calls++ === 0
          ? Promise.resolve({ items: busy })
          : new Promise((r) => answers.push((items) => r({ items }))),
      ),
      at("9"),
    );
    await screen.findByText("Finding that comment…");
    await act(async () => list().props.refreshControl.props.onRefresh());
    await act(async () => answers[0]([at("7"), at("7.8"), at("7.8.9")]));
    await act(async () => answers[1]([at("7", true), at("1", true)]));
    await landedOn("c9");
    fireEvent.press(screen.getByLabelText("Show full thread"));
    expect(rows()).toEqual(["c7", "c8", "c9", "c1", "more of c1"]);
  });

  it("past its first page: shown as one conversation, with a way to the full thread", async () => {
    let answer: (c: Comment[]) => void = () => {};
    const get = source(busy, () => new Promise<Comment[]>((r) => (answer = r)));
    open(get, at("9"));
    // The top of the thread is up, and it says it's looking.
    expect(await screen.findByText("Finding that comment…")).toBeTruthy();
    expect(screen.getByText("c1")).toBeTruthy();
    await act(async () => answer([at("7"), at("7.8"), at("7.8.9")]));
    await landedOn("c9");
    expect(screen.getByText("Showing one conversation")).toBeTruthy();
    expect(screen.queryByText("c1")).toBeNull();

    fireEvent.press(screen.getByLabelText("Show full thread"));
    expect(screen.getByText("c1")).toBeTruthy();
    // What you just read hasn't gone anywhere.
    expect(screen.getByText("c9")).toBeTruthy();
    // At its top: a list of its own, not this one scrolled about.
    expect(list().mounts).toBe(3);
    expect(screen.queryByTestId("conversation-bar")).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("newer than a cached copy that had the whole thread: reads the thread again", async () => {
    cached([at("1")]);
    const get = source([at("1"), at("4")]);
    open(get, at("4"));
    await landedOn("c4");
    expect(get).toHaveBeenCalledTimes(1);
    expect(singles(get)).toHaveLength(0);
  });

  it("a cached copy of part of a thread isn't read again for it", async () => {
    cached(busy);
    const get = source(busy, () => [at("7"), at("7.9")]);
    open(get, at("9"));
    await landedOn("c9");
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("that's gone: says so and leaves you in the thread", async () => {
    const get = source(busy, () => Promise.reject(new NotFoundError()));
    open(get, at("9"));
    expect(
      await screen.findByText("That comment was deleted or removed"),
    ).toBeTruthy();
    expect(screen.getByText("c1")).toBeTruthy();
    expect(screen.queryByTestId("conversation-bar")).toBeNull();
  });

  it("that couldn't be read can be tried again", async () => {
    let up = false;
    const get = source(busy, () =>
      up
        ? [at("7"), at("7.9")]
        : Promise.reject(new NetworkError("Request timed out.")),
    );
    open(get, at("9"));
    expect(await screen.findByText("Couldn't load that comment")).toBeTruthy();
    up = true;
    await act(async () => fireEvent.press(screen.getByText("Retry")));
    await landedOn("c9");
  });

  it("offline, says it isn't in the saved copy", async () => {
    cached(busy);
    __setOffline(true);
    open(
      source(busy, () => Promise.reject(new NetworkError("offline"))),
      at("9"),
    );
    expect(await screen.findByText(/isn't in your saved copy/)).toBeTruthy();
    await settle();
  });
});

import React from "react";
import { act, screen, waitFor } from "@testing-library/react-native";
import { StackActions } from "@react-navigation/native";
import * as WebBrowser from "expo-web-browser";
import { DeepLinkHandler, __resetInitialUrlForTests } from "../DeepLinkHandler";
import { useAdapters } from "../AdapterContext";
import { AccountManager } from "../../app/AccountManager";
import { openLink } from "../links";
import { makeAdapters, renderWithAdapters } from "./testUtils";
import { ToastProvider, showToast } from "../components/Toast";

const mockInitialUrl: { current: string | null } = { current: null };
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(async () => mockInitialUrl.current),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  openURL: jest.fn(async () => true),
  canOpenURL: jest.fn(async () => true),
}));

function makeNavRef(ready = true) {
  const state = { ready, listeners: [] as (() => void)[], route: "r1" };
  return {
    state,
    isReady: () => state.ready,
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: () => ({ key: state.route }),
    addListener: jest.fn((_event: string, cb: () => void) => {
      state.listeners.push(cb);
      return () => {
        state.listeners = state.listeners.filter((l) => l !== cb);
      };
    }),
    becomeReady() {
      state.ready = true;
      state.listeners.forEach((l) => l());
    },
  };
}

/** Exposes the context so a test can force it to recompute. */
let ctx: ReturnType<typeof useAdapters> | null = null;
function CtxProbe() {
  ctx = useAdapters();
  return null;
}

let remount: () => void = () => {};
/** Remounts the handler (new instance, fresh refs) on demand. */
function RemountableHandler({ navRef }: { navRef: unknown }) {
  const [key, setKey] = React.useState(0);
  remount = () => setKey((k) => k + 1);
  return <DeepLinkHandler key={key} navRef={navRef as any} />;
}

const flush = () => act(async () => {});

/** r/pics by its name alone, for the feed to fill in. */
const pics = {
  id: "reddit:www.reddit.com:community:pics",
  source: "reddit",
  instance: "www.reddit.com",
  name: "pics",
  handle: "r/pics",
};

describe("DeepLinkHandler", () => {
  beforeEach(() => {
    mockInitialUrl.current = null;
    __resetInitialUrlForTests();
  });

  it("a recognised link that can't be resolved shows a toast (A36)", async () => {
    const getPost = jest.fn(async () => {
      throw new Error("404");
    });
    const navRef = makeNavRef();
    mockInitialUrl.current = "https://redd.it/abc123";
    renderWithAdapters(
      <ToastProvider>
        <DeepLinkHandler navRef={navRef as any} />
      </ToastProvider>,
      { adapters: makeAdapters({ reddit: { getPost } as any }) },
    );
    expect(await screen.findByText("Couldn't open that link")).toBeTruthy();
    expect(navRef.dispatch).not.toHaveBeenCalled();
  });

  it("a Reddit community link pushes the Community route (X2)", async () => {
    const navRef = makeNavRef();
    mockInitialUrl.current = "https://www.reddit.com/r/pics";
    renderWithAdapters(<DeepLinkHandler navRef={navRef as any} />);
    await waitFor(() =>
      expect(navRef.dispatch).toHaveBeenCalledWith(
        StackActions.push("Community", { community: pics as any }),
      ),
    );
    expect(navRef.navigate).not.toHaveBeenCalledWith("Feed", expect.anything());
  });

  it("a Lemmy community link (in-app router) resolves then pushes Community", async () => {
    const tech = { id: "lemmy:lemmy.world:community:7", name: "technology" };
    const resolveRemoteUrl = jest.fn(async () => ({
      kind: "community",
      id: tech.id,
    }));
    const getCommunity = jest.fn(async () => tech);
    const navRef = makeNavRef();
    renderWithAdapters(<DeepLinkHandler navRef={navRef as any} />, {
      adapters: makeAdapters({
        lemmy: { resolveRemoteUrl, getCommunity } as any,
      }),
    });
    // The provider's feed-group load lands in act, not mid-link-handling.
    await flush();
    // Tapping a link in a comment goes through the registered in-app router.
    await expect(openLink("https://lemmy.world/c/technology")).resolves.toBe(
      true,
    );
    expect(getCommunity).toHaveBeenCalledWith(tech.id);
    expect(navRef.dispatch).toHaveBeenCalledWith(
      StackActions.push("Community", { community: tech as any }),
    );
  });

  it("handles the launch URL once — context recomputes and remounts never re-push", async () => {
    const getPost = jest.fn(async () => ({ id: "p" }));
    const navRef = makeNavRef();
    mockInitialUrl.current = "https://redd.it/abc123";
    const adapters = makeAdapters({ reddit: { getPost } as any });
    renderWithAdapters(
      <>
        <CtxProbe />
        <RemountableHandler navRef={navRef} />
      </>,
      { adapters },
    );
    await waitFor(() => expect(navRef.dispatch).toHaveBeenCalledTimes(1));

    // Scope switch + login sheet open/close each rebuild the context value
    // (a new `adapters` object) — none of them may re-read the launch URL.
    await act(async () => ctx!.setFeedScope("reddit"));
    await act(async () => ctx!.requestLogin("lemmy"));
    await act(async () => ctx!.clearLogin());
    await flush();
    // A remount (new handler instance) doesn't re-handle it either.
    await act(async () => remount());
    await flush();
    expect(getPost).toHaveBeenCalledTimes(1);
    expect(navRef.dispatch).toHaveBeenCalledTimes(1);
  });

  it("defers a cold-start link until the navigator is ready instead of dropping it", async () => {
    const navRef = makeNavRef(false);
    mockInitialUrl.current = "https://www.reddit.com/r/pics";
    renderWithAdapters(<DeepLinkHandler navRef={navRef as any} />);
    await flush();
    expect(navRef.dispatch).not.toHaveBeenCalled();
    expect(navRef.addListener).toHaveBeenCalledWith(
      "ready",
      expect.any(Function),
    );
    act(() => navRef.becomeReady());
    await waitFor(() =>
      expect(navRef.dispatch).toHaveBeenCalledWith(
        StackActions.push("Community", { community: pics as any }),
      ),
    );
    expect(navRef.dispatch).toHaveBeenCalledTimes(1);
  });

  describe("links tapped in a post or comment", () => {
    const REDDIT = "reddit:www.reddit.com";
    const post = { id: `${REDDIT}:post:t3_abc123`, title: "A cat" };

    async function mount(over: Parameters<typeof makeAdapters>[0]) {
      const navRef = makeNavRef();
      renderWithAdapters(
        <ToastProvider>
          <DeepLinkHandler navRef={navRef as any} />
        </ToastProvider>,
        { adapters: makeAdapters(over) },
      );
      await flush();
      return navRef;
    }
    const pushed = (navRef: ReturnType<typeof makeNavRef>) =>
      navRef.dispatch.mock.calls.map(([a]) => [
        a.payload.name,
        a.payload.params,
      ]);

    it("a comment permalink opens the thread at that comment, on top", async () => {
      const getPost = jest.fn(async () => post);
      const navRef = await mount({ reddit: { getPost } as any });
      await openLink("https://www.reddit.com/r/aww/comments/abc123/a_cat/k9z/");
      expect(getPost).toHaveBeenCalledWith(`${REDDIT}:post:abc123`);
      expect(pushed(navRef)).toEqual([
        ["Post", { post, focusCommentId: `${REDDIT}:comment:t1_k9z` }],
      ]);
      // navigate() would replace the thread you're reading.
      expect(navRef.navigate).not.toHaveBeenCalled();
    });

    it("a share link opens what it stands for", async () => {
      const getCommunity = jest.fn();
      const resolveShareLink = jest.fn(
        async () => "https://www.reddit.com/r/aww/comments/abc123/a_cat/",
      );
      const navRef = await mount({
        reddit: {
          getPost: async () => post,
          getCommunity,
          resolveShareLink,
        } as any,
      });
      await openLink("https://www.reddit.com/r/aww/s/Ab12Cd");
      expect(pushed(navRef)).toEqual([["Post", { post }]]);
      expect(getCommunity).not.toHaveBeenCalled();
    });

    it("a share link Reddit won't explain goes to the browser, not the community", async () => {
      const getCommunity = jest.fn();
      const navRef = await mount({
        reddit: { getCommunity, resolveShareLink: async () => null } as any,
      });
      const browser = jest.spyOn(WebBrowser, "openBrowserAsync");
      await openLink("https://www.reddit.com/r/aww/s/Ab12Cd");
      expect(browser).toHaveBeenCalledWith(
        "https://www.reddit.com/r/aww/s/Ab12Cd",
        expect.anything(),
      );
      browser.mockRestore();
      expect(navRef.dispatch).not.toHaveBeenCalled();
      expect(getCommunity).not.toHaveBeenCalled();
    });

    it("a community opens at once, whether or not it can be looked up", async () => {
      const navRef = await mount({
        reddit: {
          getCommunity: async () => {
            throw new Error("offline");
          },
        } as any,
      });
      const browser = jest.spyOn(WebBrowser, "openBrowserAsync");
      browser.mockClear();
      await openLink("/r/pics");
      expect(pushed(navRef)).toEqual([["Community", { community: pics }]]);
      expect(browser).not.toHaveBeenCalled();
      browser.mockRestore();
    });

    it("wiki, rules and search links open their screens without a lookup", async () => {
      const navRef = await mount({});
      const aww = {
        id: `${REDDIT}:community:aww`,
        source: "reddit",
        instance: "www.reddit.com",
        name: "aww",
        handle: "r/aww",
      };
      await openLink("/r/aww/wiki/faq");
      await openLink("https://www.reddit.com/r/aww/about/rules");
      await openLink("https://www.reddit.com/r/aww/search?q=cats");
      expect(pushed(navRef)).toEqual([
        ["Wiki", { community: aww, page: "faq" }],
        ["CommunityAbout", { community: aww }],
        ["Search", { community: aww, query: "cats" }],
      ]);
    });

    it("a Lemmy comment link opens its post at the comment", async () => {
      const comment = "lemmy:lemmy.world:comment:9";
      const lemmyPost = { id: "lemmy:lemmy.world:post:4" };
      const resolveRemoteUrl = jest.fn(async (_url: string) => ({
        kind: "comment",
        id: comment,
        postId: lemmyPost.id,
      }));
      const getPost = jest.fn(async () => lemmyPost);
      const navRef = await mount({
        lemmy: { resolveRemoteUrl, getPost } as any,
      });
      await openLink("https://lemmy.world/comment/9");
      expect(getPost).toHaveBeenCalledWith(lemmyPost.id);
      expect(pushed(navRef)).toEqual([
        ["Post", { post: lemmyPost, focusCommentId: comment }],
      ]);
      // Under its post, it's still looked up by the address it federates by.
      await openLink("https://lemmy.world/post/4/9");
      expect(resolveRemoteUrl.mock.calls).toEqual([
        ["https://lemmy.world/comment/9"],
        ["https://lemmy.world/comment/9"],
      ]);
      expect(pushed(navRef)).toHaveLength(2);
    });

    it("asks for a remote community by its home address", async () => {
      const resolveRemoteUrl = jest.fn(async () => ({
        kind: "community",
        id: "lemmy:lemmy.world:community:7",
      }));
      await mount({
        lemmy: { resolveRemoteUrl, getCommunity: async () => ({}) } as any,
      });
      await openLink("https://lemmy.world/c/memes@lemmy.ml");
      expect(resolveRemoteUrl).toHaveBeenCalledWith("https://lemmy.ml/c/memes");
    });

    describe("a Lemmy-looking address that never answers", () => {
      const never = () => new Promise<never>(() => {});
      let browser: jest.SpyInstance;
      beforeEach(() => {
        browser = jest.spyOn(WebBrowser, "openBrowserAsync");
        browser.mockClear();
      });
      afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
      });
      /** Let `ms` pass, promises included. */
      const pass = (ms: number) =>
        act(async () => {
          await jest.advanceTimersByTimeAsync(ms);
        });
      /** The guest session for the link's own site. */
      const guest = (instance: string, over: object) =>
        jest
          .spyOn(AccountManager.prototype, "adapterForEntity")
          .mockReturnValue({ source: "lemmy", instance, ...over } as any);

      it("goes to the browser in seconds, and can be tapped again", async () => {
        const resolveRemoteUrl = jest.fn(never);
        const navRef = await mount({ lemmy: { resolveRemoteUrl } as any });
        const other = guest("lemmy.ml", { resolveRemoteUrl: jest.fn(never) });
        jest.useFakeTimers();
        const url = "https://lemmy.ml/post/1234";
        void openLink(url);
        await pass(7000);
        expect(other).toHaveBeenCalled();
        expect(browser).not.toHaveBeenCalled();
        await pass(1500);
        expect(browser).toHaveBeenCalledWith(url, expect.anything());
        expect(navRef.dispatch).not.toHaveBeenCalled();
        void openLink(url);
        await pass(0);
        expect(resolveRemoteUrl).toHaveBeenCalledTimes(2);
        await pass(9000);
      });

      it("gives a site that may not be Lemmy less time, and ignores a late answer", async () => {
        const navRef = await mount({
          lemmy: {
            resolveRemoteUrl: async () => {
              throw new Error("couldnt_find_object");
            },
          } as any,
        });
        let answer: (r: unknown) => void = () => {};
        guest("someblog.com", {
          resolveRemoteUrl: () => new Promise((r) => (answer = r)),
          getPost: async () => post,
        });
        jest.useFakeTimers();
        void openLink("https://someblog.com/post/1234");
        await pass(3100);
        expect(browser).toHaveBeenCalledTimes(1);
        answer({ kind: "post", id: "lemmy:someblog.com:post:1234" });
        await pass(100);
        expect(navRef.dispatch).not.toHaveBeenCalled();
      });
    });

    it("says it's opening when that takes a moment, and ignores a second tap", async () => {
      let answer: (p: unknown) => void = () => {};
      const getPost = jest.fn(() => new Promise((r) => (answer = r)));
      const navRef = await mount({ reddit: { getPost } as any });
      const url = "https://www.reddit.com/r/aww/comments/abc123/a_cat/";
      const first = openLink(url);
      expect(await screen.findByText("Opening…")).toBeTruthy();
      await openLink(url);
      expect(getPost).toHaveBeenCalledTimes(1);
      await act(async () => {
        answer(post);
        await first;
      });
      expect(screen.queryByText("Opening…")).toBeNull();
      expect(navRef.dispatch).toHaveBeenCalledTimes(1);
    });

    it("then leaves up whatever was said while it was opening", async () => {
      let answer: (p: unknown) => void = () => {};
      const navRef = await mount({
        reddit: { getPost: () => new Promise((r) => (answer = r)) } as any,
      });
      const opening = openLink("https://redd.it/abc123");
      await screen.findByText("Opening…");
      act(() => showToast({ message: "Couldn't vote — try again" }));
      await act(async () => {
        answer(post);
        await opening;
      });
      expect(navRef.dispatch).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Couldn't vote — try again")).toBeTruthy();
    });

    it("doesn't open on top of a screen you've since moved to", async () => {
      let answer: (p: unknown) => void = () => {};
      const navRef = await mount({
        reddit: { getPost: () => new Promise((r) => (answer = r)) } as any,
      });
      const opening = openLink("https://redd.it/abc123");
      await flush();
      navRef.state.route = "r2";
      answer(post);
      await expect(opening).resolves.toBe(true);
      expect(navRef.dispatch).not.toHaveBeenCalled();
    });

    it("nor sends the browser up over it when the link can't be loaded", async () => {
      let fail: (e: Error) => void = () => {};
      const navRef = await mount({
        reddit: { getPost: () => new Promise((_, no) => (fail = no)) } as any,
      });
      const browser = jest.spyOn(WebBrowser, "openBrowserAsync");
      browser.mockClear();
      const url = "https://redd.it/abc123";
      const opening = openLink(url);
      await flush();
      navRef.state.route = "r2";
      fail(new Error("offline"));
      await opening;
      expect(browser).not.toHaveBeenCalled();
      expect(screen.queryByText("Couldn't open that link")).toBeNull();
      // Still there, it does.
      const again = openLink(url);
      await flush();
      fail(new Error("offline"));
      await again;
      expect(browser).toHaveBeenCalledTimes(1);
      browser.mockRestore();
    });
  });
});

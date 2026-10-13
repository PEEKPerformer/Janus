import React from "react";
import { act, screen, waitFor } from "@testing-library/react-native";
import { StackActions } from "@react-navigation/native";
import { DeepLinkHandler, __resetInitialUrlForTests } from "../DeepLinkHandler";
import { useAdapters } from "../AdapterContext";
import { openLink } from "../links";
import { makeAdapters, renderWithAdapters } from "./testUtils";
import { ToastProvider } from "../components/Toast";

const mockInitialUrl: { current: string | null } = { current: null };
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(async () => mockInitialUrl.current),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  openURL: jest.fn(async () => true),
  canOpenURL: jest.fn(async () => true),
}));

function makeNavRef(ready = true) {
  const state = { ready, listeners: [] as (() => void)[] };
  return {
    state,
    isReady: () => state.ready,
    navigate: jest.fn(),
    dispatch: jest.fn(),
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

describe("DeepLinkHandler", () => {
  beforeEach(() => {
    mockInitialUrl.current = null;
    __resetInitialUrlForTests();
  });

  it("a recognised link that can't be resolved shows a toast (A36)", async () => {
    const getCommunity = jest.fn(async () => {
      throw new Error("404");
    });
    const navRef = makeNavRef();
    mockInitialUrl.current = "https://www.reddit.com/r/doesnotexist";
    renderWithAdapters(
      <ToastProvider>
        <DeepLinkHandler navRef={navRef as any} />
      </ToastProvider>,
      { adapters: makeAdapters({ reddit: { getCommunity } as any }) },
    );
    expect(await screen.findByText("Couldn't open that link")).toBeTruthy();
    expect(navRef.dispatch).not.toHaveBeenCalled();
  });

  it("a Reddit community link pushes the Community route (X2)", async () => {
    const pics = { id: "reddit:www.reddit.com:community:pics", name: "pics" };
    const getCommunity = jest.fn(async () => pics);
    const navRef = makeNavRef();
    mockInitialUrl.current = "https://www.reddit.com/r/pics";
    renderWithAdapters(<DeepLinkHandler navRef={navRef as any} />, {
      adapters: makeAdapters({ reddit: { getCommunity } as any }),
    });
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
    const pics = { id: "reddit:www.reddit.com:community:pics", name: "pics" };
    const getCommunity = jest.fn(async () => pics);
    const navRef = makeNavRef();
    mockInitialUrl.current = "https://www.reddit.com/r/pics";
    const adapters = makeAdapters({ reddit: { getCommunity } as any });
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
    expect(getCommunity).toHaveBeenCalledTimes(1);
    expect(navRef.dispatch).toHaveBeenCalledTimes(1);
  });

  it("defers a cold-start link until the navigator is ready instead of dropping it", async () => {
    const pics = { id: "reddit:www.reddit.com:community:pics", name: "pics" };
    const getCommunity = jest.fn(async () => pics);
    const navRef = makeNavRef(false);
    mockInitialUrl.current = "https://www.reddit.com/r/pics";
    renderWithAdapters(<DeepLinkHandler navRef={navRef as any} />, {
      adapters: makeAdapters({ reddit: { getCommunity } as any }),
    });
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
});

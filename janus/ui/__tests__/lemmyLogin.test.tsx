import React from "react";
import * as SecureStore from "expo-secure-store";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import { loadBrowseInstances } from "../../app/accountStore";
import type { SourceAdapter } from "../../core/adapter";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { NotAuthenticatedError } from "../../core/errors";
import { buildId } from "../../core/ids";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { CommunityDrawer } from "../components/CommunityDrawer";
import { ToastProvider } from "../components/Toast";
import { LemmyLoginModal } from "../components/LemmyLoginModal";
import { InboxScreen } from "../screens/InboxScreen";
import { PostScreen } from "../screens/PostScreen";
import { ProfileScreen } from "../screens/ProfileScreen";
import { SettingsProvider } from "../SettingsContext";
import { makeMockAdapter, mockNavigation, mockRoute } from "./testUtils";

jest.mock("../components/RedditLoginModal", () => ({
  RedditLoginModal: () => null,
}));
jest.mock("../../sources/reddit/RedditCookies", () => ({
  __esModule: true,
  default: {},
}));

// eslint-disable-next-line import/first
import { LoginHost } from "../JanusApp";
// eslint-disable-next-line import/first
import { AccountsPage } from "../screens/settings/AccountsPage";

const refOn = (instance: string, username = "bob") => ({
  id: buildId({ source: "lemmy", instance, kind: "user", nativeId: "7" }),
  source: "lemmy" as const,
  instance,
  username,
  isGuest: false,
});

function lemmyOn(instance: string): SourceAdapter {
  const a = makeMockAdapter("lemmy", {
    instance,
    completeLogin: jest.fn(async () => {
      (a as { account: unknown }).account = refOn(instance);
      return {
        account: refOn(instance),
        secret: { source: "lemmy" as const, jwt: "jwt" },
      };
    }),
  } as Partial<SourceAdapter>);
  return a;
}

let ctx: ReturnType<typeof useAdapters>;
function Spy() {
  ctx = useAdapters();
  return null;
}

async function renderHost(children?: React.ReactNode) {
  const manager = new AccountManager({
    factories: {
      createReddit: () => makeMockAdapter("reddit"),
      createLemmy: (instance) => lemmyOn(instance),
    },
    defaultLemmyInstance: "hexbear.net",
  });
  await manager.init();
  render(
    <AdapterProvider manager={manager}>
      <ToastProvider>
        <Spy />
        {children}
        <LoginHost />
      </ToastProvider>
    </AdapterProvider>,
  );
  await act(async () => {});
  return manager;
}

beforeEach(async () => {
  for (const k of ["accounts", "lemmyInstances", "lemmyHome"])
    await SecureStore.deleteItemAsync(`janus.${k}.v1`);
});

const listed = () => ctx.lemmyAdapters.map((a) => a.instance);
const pick = (host: string) => {
  fireEvent.press(screen.getByLabelText(/^Instance: /));
  fireEvent.press(screen.getByRole("radio", { name: host }));
};

describe("Lemmy login: choosing the server", () => {
  it("a server picked and then cancelled leaves feeds and focus alone", async () => {
    await renderHost();
    act(() => ctx.requestLogin("lemmy"));
    pick("lemmy.world");
    expect(screen.getByLabelText("Instance: lemmy.world")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Cancel login" }));
    await act(async () => {});
    expect(listed()).toEqual(["hexbear.net"]);
    expect(ctx.adapters.lemmy.instance).toBe("hexbear.net");
    expect(await loadBrowseInstances()).toEqual([]);
  });

  it("signing in there lists it, focuses it and says so", async () => {
    await renderHost();
    act(() => ctx.requestLogin("lemmy"));
    pick("lemmy.world");
    fireEvent.changeText(screen.getByLabelText("Username or email"), "bob");
    fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: "Log in" }));
    });
    expect(screen.queryByTestId("lemmy-login")).toBeNull();
    expect(listed()).toEqual(["hexbear.net", "lemmy.world"]);
    expect(ctx.adapters.lemmy.instance).toBe("lemmy.world");
    expect(screen.getByText("Signed in as bob@lemmy.world")).toBeTruthy();
  });

  // Signed in on the focused server, with a guest one listed as well.
  async function renderSignedIn(children?: React.ReactNode) {
    const manager = await renderHost(children);
    await act(async () => {
      await manager.addBrowseInstance("lemmy.zip");
      await manager
        .get("lemmy:hexbear.net")!
        .completeLogin({ mode: "credentials" } as never);
      ctx.bumpAccountVersion();
    });
  }

  it("Sign in with no server named opens on the one you browse from", async () => {
    await renderSignedIn();
    act(() => ctx.requestLogin("lemmy"));
    expect(screen.getByLabelText("Instance: hexbear.net")).toBeTruthy();
  });

  it("adding an account in Settings starts on a server you aren't signed in to", async () => {
    await renderSignedIn(<AccountsPage navigation={mockNavigation as never} />);
    fireEvent.press(screen.getByTestId("add-lemmy-account"));
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
  });

  it("so does adding one from the drawer", async () => {
    await renderSignedIn(
      <CommunityDrawer
        open
        onOpenChange={() => {}}
        groups={[]}
        currentMode="subscribed"
        hasActiveSelection={false}
        onSelectScope={() => {}}
        onSelectGroup={() => {}}
        onSelectCommunity={() => {}}
        onSelectFavorite={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    fireEvent.press(screen.getByLabelText(/Switch account$/));
    fireEvent.press(screen.getByText("Add account"));
    await act(async () => {
      fireEvent.press(await screen.findByLabelText("Lemmy"));
    });
    expect(await screen.findByLabelText("Instance: lemmy.zip")).toBeTruthy();
  });

  it("Sign in on an instance's row opens its login without focusing it first", async () => {
    const manager = await renderHost(
      <AccountsPage navigation={mockNavigation as never} />,
    );
    await act(async () => {
      await manager.addBrowseInstance("lemmy.zip");
      ctx.bumpAccountVersion();
    });
    fireEvent.press(screen.getByLabelText("lemmy.zip, guest"));
    fireEvent.press(screen.getByLabelText("Sign in"));
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
    expect(ctx.adapters.lemmy.instance).toBe("hexbear.net");
  });
});

/**
 * The password goes to whichever server the login opens on, so "Sign in" next
 * to something refused has to open on the server that refused it.
 */
describe("Lemmy login: Sign in after something was refused", () => {
  const refuse = async () => {
    throw new NotAuthenticatedError();
  };
  const reply = {
    id: buildId({
      source: "lemmy",
      instance: "lemmy.zip",
      kind: "message",
      nativeId: "reply:1",
    }),
    dedupKey: "dk-1",
    source: "lemmy",
    instance: "lemmy.zip",
    kind: "commentReply",
    read: true,
    createdAt: 1700000000000,
    author: {
      id: "lemmy:lemmy.zip:user:bob",
      username: "bob",
      handle: "bob",
    },
    body: { text: "a reply" },
    contextRoute: {
      source: "lemmy",
      instance: "lemmy.zip",
      kind: "comment",
      params: { id: "1", commentId: "5" },
    },
    ext: { source: "lemmy", apId: "x", local: true },
  };

  /** Browsing as bob@lemmy.world, with lemmy.ml a guest and lemmy.zip as told. */
  async function renderOn(
    ui: React.ReactNode,
    zip: Partial<SourceAdapter>,
    world: Partial<SourceAdapter> = {},
  ) {
    const on = (instance: string, over: Partial<SourceAdapter>) =>
      makeMockAdapter("lemmy", { instance, ...over });
    const manager = AccountManager.fromAdapters({
      reddit: makeMockAdapter("reddit"),
      lemmy: [
        on("lemmy.ml", {}),
        on("lemmy.world", { account: refOn("lemmy.world"), ...world }),
        on("lemmy.zip", zip),
      ],
    });
    render(
      <AdapterProvider manager={manager}>
        <SettingsProvider initial={DEFAULT_SETTINGS}>
          <ToastProvider>
            <Spy />
            {ui}
            <LoginHost />
          </ToastProvider>
        </SettingsProvider>
      </AdapterProvider>,
    );
    await act(async () => {});
    expect(ctx.adapters.lemmy.instance).toBe("lemmy.world");
  }
  const thread = (instance: string) => (
    <PostScreen
      navigation={mockNavigation as never}
      route={
        mockRoute({
          post: mapLemmyPost(lemmyListFixture.posts[0], instance),
        }) as never
      }
    />
  );
  const send = async (text: string, button: string) => {
    fireEvent.changeText(await screen.findByLabelText("Comment text"), text);
    await act(async () => {
      fireEvent.press(screen.getByLabelText(button));
    });
  };
  const signIn = async () =>
    fireEvent.press(await screen.findByLabelText("Sign in"));

  it("a comment your own server refused", async () => {
    await renderOn(thread("lemmy.world"), {}, { submitComment: refuse });
    fireEvent.press(screen.getByLabelText("Add a comment"));
    await send("hello", "Post comment");
    await signIn();
    expect(screen.getByLabelText("Instance: lemmy.world")).toBeTruthy();
  });

  it("a post on a server you're a guest on: its thread, and a vote", async () => {
    await renderOn(thread("lemmy.zip"), {});
    await signIn(); // under "No comments yet"
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Cancel login" }));
    fireEvent.press(screen.getByLabelText("Upvote"));
    expect(await screen.findByText("Sign in to vote")).toBeTruthy();
    // The toast's, drawn over the thread's.
    fireEvent.press(screen.getAllByLabelText("Sign in").at(-1)!);
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
  });

  it("a reply from the inbox, through another of your accounts", async () => {
    await renderOn(
      <InboxScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
      {
        account: refOn("lemmy.zip"),
        getInbox: async () => ({ items: [reply as never] }),
        submitComment: refuse,
      },
      { getInbox: async () => ({ items: [] }) },
    );
    await screen.findByText("a reply");
    fireEvent(
      screen.getByLabelText(/^bob replied to your comment/),
      "accessibilityAction",
      { nativeEvent: { actionName: "reply" } },
    );
    await send("thanks", "Post comment");
    await signIn();
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
  });

  it("a message to someone on another of your servers", async () => {
    const userId = buildId({
      source: "lemmy",
      instance: "lemmy.zip",
      kind: "user",
      nativeId: "9",
    });
    await renderOn(
      <ProfileScreen
        navigation={mockNavigation as never}
        route={mockRoute({ userId, source: "lemmy", handle: "alice" }) as never}
      />,
      {
        account: refOn("lemmy.zip"),
        getUser: async () =>
          ({
            id: userId,
            dedupKey: "u9",
            source: "lemmy",
            instance: "lemmy.zip",
            username: "alice",
            handle: "alice",
            createdAt: 0,
            isBot: false,
            isAdmin: false,
            postScore: 1,
            commentScore: 1,
          }) as never,
        getUserContent: async () => ({ items: [] }),
        sendMessage: refuse,
      } as never,
    );
    fireEvent.press(await screen.findByLabelText("Message alice"));
    await send("hi", "Send");
    await signIn();
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
  });
});

describe("Lemmy login: the form", () => {
  const input = (label: string) => {
    let host: any = screen.getByLabelText(label);
    while (host && !host.instance?.focus) host = host.parent;
    return host.instance as { focus: jest.Mock };
  };

  it("Next on the username goes to the password", () => {
    render(
      <LemmyLoginModal
        adapter={lemmyOn("lemmy.world")}
        onSuccess={() => {}}
        onClose={() => {}}
      />,
    );
    const { focus } = input("Password");
    focus.mockClear();
    fireEvent(screen.getByLabelText("Username or email"), "submitEditing");
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("says a wrong 2FA code was wrong, not that one is needed", async () => {
    const adapter = {
      ...lemmyOn("lemmy.world"),
      completeLogin: jest.fn(async () => {
        throw new Error("Enter your 2FA code to continue.");
      }),
    } as unknown as SourceAdapter;
    render(
      <LemmyLoginModal
        adapter={adapter}
        onSuccess={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.changeText(screen.getByLabelText("Username or email"), "bob");
    fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    const submit = () =>
      act(async () => {
        fireEvent.press(screen.getByRole("button", { name: "Log in" }));
      });
    await submit();
    expect(screen.getByText("Enter your 2FA code to continue.")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Two-factor code"), "123456");
    await submit();
    expect(screen.getByText(/That code didn't work/)).toBeTruthy();
  });

  it("warns that a second account on a server replaces the first", () => {
    const adapter = {
      ...lemmyOn("lemmy.world"),
      account: refOn("lemmy.world", "alice"),
    } as unknown as SourceAdapter;
    render(
      <LemmyLoginModal
        adapter={adapter}
        onSuccess={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(/signed in here as alice/)).toBeTruthy();
  });
});

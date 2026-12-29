import React from "react";
import * as SecureStore from "expo-secure-store";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import { loadBrowseInstances } from "../../app/accountStore";
import type { SourceAdapter } from "../../core/adapter";
import { buildId } from "../../core/ids";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { LemmyLoginModal } from "../components/LemmyLoginModal";
import { makeMockAdapter, mockNavigation } from "./testUtils";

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

  it("adding another account starts on a server you aren't signed in to", async () => {
    const manager = await renderHost();
    await act(async () => {
      await manager.addBrowseInstance("lemmy.zip");
      await manager
        .get("lemmy:hexbear.net")!
        .completeLogin({ mode: "credentials" } as never);
      ctx.bumpAccountVersion();
    });
    act(() => ctx.requestLogin("lemmy"));
    expect(screen.getByLabelText("Instance: lemmy.zip")).toBeTruthy();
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

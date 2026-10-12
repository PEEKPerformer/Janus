import React from "react";
import { waitFor } from "@testing-library/react-native";
import { StackActions } from "@react-navigation/native";
import { DeepLinkHandler } from "../DeepLinkHandler";
import { openLink } from "../links";
import { makeAdapters, renderWithAdapters } from "./testUtils";

const mockInitialUrl: { current: string | null } = { current: null };
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(async () => mockInitialUrl.current),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  openURL: jest.fn(async () => true),
  canOpenURL: jest.fn(async () => true),
}));

function makeNavRef() {
  return {
    isReady: () => true,
    navigate: jest.fn(),
    dispatch: jest.fn(),
  };
}

describe("DeepLinkHandler", () => {
  beforeEach(() => {
    mockInitialUrl.current = null;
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
    // Tapping a link in a comment goes through the registered in-app router.
    await expect(openLink("https://lemmy.world/c/technology")).resolves.toBe(
      true,
    );
    expect(getCommunity).toHaveBeenCalledWith(tech.id);
    expect(navRef.dispatch).toHaveBeenCalledWith(
      StackActions.push("Community", { community: tech as any }),
    );
  });
});

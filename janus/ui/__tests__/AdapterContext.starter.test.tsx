import React from "react";
import { act, render, waitFor } from "@testing-library/react-native";

import { AdapterProvider, useAdapters } from "../AdapterContext";
import {
  __resetFirstRunForTests,
  getFirstRun,
  initFirstRun,
  updateFirstRun,
} from "../../app/firstRun";
import { makeAdapters } from "./testUtils";

/**
 * Wave-2 review: onboarding's MMKV picks seed the starter home until groups
 * load, but nothing ever cleared them — a deleted or edited "Your
 * communities" kept fetching the old picks on every cold launch.
 */
const mockKeychain = new Map<string, string>();
let mockKeychainBroken = false;
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => {
    if (mockKeychainBroken) throw new Error("locked");
    return mockKeychain.get(k) ?? null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockKeychain.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockKeychain.delete(k);
  }),
}));

const GROUPS = "janus.feedGroups.v1";
const memes = { source: "lemmy", instance: "lemmy.ml", name: "memes" };
const news = { source: "lemmy", instance: "lemmy.ml", name: "news" };

let ctx: ReturnType<typeof useAdapters>;
function Grab() {
  ctx = useAdapters();
  return null;
}

async function mount() {
  render(
    <AdapterProvider adapters={makeAdapters()}>
      <Grab />
    </AdapterProvider>,
  );
  await waitFor(() => expect(ctx.groupsLoaded).toBe(true));
}

beforeEach(() => {
  mockKeychain.clear();
  mockKeychainBroken = false;
  __resetFirstRunForTests();
  initFirstRun({
    priorSettings: false,
    legacyKeychainSettings: false,
    storedAccounts: 0,
  });
  updateFirstRun({ choices: { picks: [memes as never, news as never] } });
});

describe("AdapterProvider — starter picks reconcile", () => {
  it("a deleted starter group clears the picks", async () => {
    mockKeychain.set(GROUPS, "[]");
    await mount();
    expect(getFirstRun().choices.picks).toEqual([]);
  });

  it("an edited starter group becomes the picks", async () => {
    mockKeychain.set(
      GROUPS,
      JSON.stringify([
        { id: "starter", name: "Your communities", members: [news] },
      ]),
    );
    await mount();
    expect(getFirstRun().choices.picks).toEqual([news]);
  });

  it("deleting it later in the session clears them too", async () => {
    mockKeychain.set(
      GROUPS,
      JSON.stringify([
        { id: "starter", name: "Your communities", members: [memes, news] },
      ]),
    );
    await mount();
    expect(getFirstRun().choices.picks).toHaveLength(2);
    mockKeychain.set(GROUPS, "[]");
    await act(async () => {
      await ctx.reloadGroups();
    });
    expect(getFirstRun().choices.picks).toEqual([]);
  });

  it("a Keychain error never wipes the picks", async () => {
    mockKeychainBroken = true;
    await mount();
    expect(ctx.groups).toEqual([]);
    expect(getFirstRun().choices.picks).toHaveLength(2);
  });
});

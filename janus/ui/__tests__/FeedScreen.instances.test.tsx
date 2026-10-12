import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { FeedScreen } from "../screens/FeedScreen";
import { makeAdapters, mockNavigation, mockRoute } from "./testUtils";
import { AdapterProvider } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { getReelSession, __resetReelSession } from "../reelSession";
import { __resetCommunityPrefs } from "../../app/communityPrefs";
import { hasSeenHint, resetHints } from "../../app/hints";
import { setPangramState } from "../../app/pangramModel";
import { aiQueue } from "../../app/aiLensQueue";
import * as aiLensReminder from "../../app/aiLensReminder";
import type { Community } from "../../core/model";
import { __resetFirstRunForTests, updateFirstRun } from "../../app/firstRun";

/**
 * Characterization: the root feed and a pushed Community feed are two live
 * FeedScreen instances at once (X2). Everything that rides a module singleton
 * (reel sessions, the AI queue, hints, the approval reminder) must stay
 * scoped the way it is today — per instance, shared on purpose, or root-only.
 */

jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => true),
}));

const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);

const tech = {
  id: posts[0].community.id,
  dedupKey: "technology@lemmy.world",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
  subscriberCount: 12345,
  subscription: "notSubscribed",
  isNSFW: false,
  isModerator: false,
  postingRestrictedToMods: false,
  ext: {
    source: "lemmy",
    apId: "https://lemmy.world/c/technology",
    local: true,
  },
} as unknown as Community;

const rootRoute = mockRoute(undefined);
const communityRoute = {
  key: "community-1",
  name: "Community",
  params: { community: tech },
};

let setShowCommunity: (v: boolean) => void = () => {};
let setShowRoot: (v: boolean) => void = () => {};

/** Root + Community side by side, each independently unmountable. */
function Pair() {
  const [showRoot, sr] = useState(true);
  const [showCommunity, sc] = useState(true);
  setShowRoot = sr;
  setShowCommunity = sc;
  return (
    <>
      {showRoot ? (
        <FeedScreen
          navigation={mockNavigation as any}
          route={rootRoute as any}
        />
      ) : null}
      {showCommunity ? (
        <FeedScreen
          navigation={mockNavigation as any}
          route={communityRoute as any}
        />
      ) : null}
    </>
  );
}

function renderPair(over: Partial<JanusSettings> = {}) {
  const adapters = makeAdapters({
    lemmy: {
      getFeed: async () => ({ items: posts, nextCursor: undefined }),
    },
  });
  return render(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...over }}>
      <AdapterProvider
        adapters={adapters}
        initialSource="lemmy"
        initialScope="lemmy"
      >
        <Pair />
      </AdapterProvider>
    </SettingsProvider>,
  );
}

const reelCalls = () =>
  (mockNavigation.navigate as jest.Mock).mock.calls.filter(
    (c) => c[0] === "Reel",
  );

describe("FeedScreen — two mounted instances (root + Community)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // A legacy install: the root's promos behave as before onboarding.
    __resetFirstRunForTests();
    updateFirstRun({ status: "legacy" });
    __resetReelSession();
    __resetCommunityPrefs();
    resetHints();
  });
  afterEach(() => jest.restoreAllMocks());

  it("each instance owns its own reel session; unmounting one leaves the other's", async () => {
    renderPair({ defaultFeedView: "gallery" });
    const cells = await screen.findAllByLabelText(
      /image post: A local image post/,
    );
    expect(cells).toHaveLength(2);
    fireEvent.press(cells[0]); // root
    fireEvent.press(cells[1]); // community
    const [rootCall, communityCall] = reelCalls();
    const rootId = rootCall[1].sessionId as string;
    const communityId = communityCall[1].sessionId as string;
    expect(rootId).not.toBe(communityId);
    expect(getReelSession(rootId)).not.toBeNull();
    expect(getReelSession(communityId)).not.toBeNull();

    act(() => setShowCommunity(false));
    expect(getReelSession(communityId)).toBeNull();
    expect(getReelSession(rootId)).not.toBeNull();

    // Re-opening on the root replaces only the root's previous session.
    fireEvent.press(
      (await screen.findAllByLabelText(/image post: A local image post/))[0],
    );
    const reopened = reelCalls()[2][1].sessionId as string;
    expect(getReelSession(rootId)).toBeNull();
    expect(getReelSession(reopened)).not.toBeNull();
  });

  it("unmounting the Community instance sheds only its own AI prefetch owner", async () => {
    const shed = jest.spyOn(aiQueue, "shedPrefetch");
    renderPair();
    await screen.findAllByText("A local image post");
    act(() => setShowCommunity(false));
    expect(shed).toHaveBeenCalledTimes(1);
    const communityOwner = shed.mock.calls[0][0];
    expect(communityOwner).toEqual(expect.any(Object));

    act(() => setShowRoot(false));
    expect(shed).toHaveBeenCalledTimes(2);
    const rootOwner = shed.mock.calls[1][0];
    expect(rootOwner).toEqual(expect.any(Object));
    expect(rootOwner).not.toBe(communityOwner);
  });

  it("the long-press hint is shared: opening a menu on the Community feed retires the root's tip", async () => {
    setPangramState({ phase: "ready" }); // no AI pitch: the root shows the tip
    renderPair();
    const titles = await screen.findAllByText("A local image post");
    expect(titles).toHaveLength(2);
    // Only the root pitches the tip; the pushed community never does.
    expect(screen.getAllByTestId("promo-tip")).toHaveLength(1);

    fireEvent(titles[1], "longPress"); // the Community instance
    expect(await screen.findByText("Copy link")).toBeTruthy();
    expect(hasSeenHint("feed.longPress")).toBe(true);
    expect(screen.queryByTestId("promo-tip")).toBeNull();
  });

  it("only the root renders the drawer and checks the approval reminder", async () => {
    const check = jest
      .spyOn(aiLensReminder, "maybeCheckApproval")
      .mockResolvedValue(true);
    renderPair();
    await screen.findAllByText("A local image post");
    expect(
      screen.getAllByTestId("community-drawer", {
        includeHiddenElements: true,
      }),
    ).toHaveLength(1);
    expect(screen.getAllByLabelText("Open menu")).toHaveLength(1);
    expect(screen.getAllByTestId("feed-header-back")).toHaveLength(1);
    expect(check).toHaveBeenCalledTimes(1);
    // The approval card shows once, on the root only.
    expect(await screen.findAllByTestId("promo-approval")).toHaveLength(1);
  });
});

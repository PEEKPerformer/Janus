/**
 * A feed whose loaded posts are all hidden (read, filtered, one flair, NSFW):
 * it looks a few pages further, then says what hid them and how to go on —
 * never "This feed has no posts".
 */
import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

import { FeedScreen } from "../../screens/FeedScreen";
import { filteredEmptyCopy } from "../../screens/feed/FilteredEmptyView";
import { MAX_AUTO_CHAIN } from "../../hooks";
import { SettingsProvider } from "../../SettingsContext";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import type { JanusSettings } from "../../../app/settingsStore";
import {
  __resetSeenPosts,
  initSeenPosts,
  markSeen,
} from "../../../app/seenPosts";
import { __resetFirstRunForTests, updateFirstRun } from "../../../app/firstRun";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../../core/ids";
import type { Page, PageRequest } from "../../../core/pagination";
import type { Post } from "../../../core/model";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "../testUtils";

const template: Post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const post = (n: number, over: Partial<Post> = {}): Post => ({
  ...template,
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "post",
    nativeId: `${n}`,
  }),
  title: `Post ${n}`,
  // Text posts: the repost collapse would fold copies of one image.
  media: [],
  externalLink: undefined,
  ...over,
});

/** One post per page, `pages` pages. */
function pager(pages: number, make: (n: number) => Post = post) {
  return jest.fn(async (_q: unknown, req: PageRequest): Promise<Page<Post>> => {
    const n = req.cursor ? Number(req.cursor) : 1;
    return {
      items: [make(n)],
      nextCursor: n < pages ? String(n + 1) : undefined,
    };
  });
}

function renderFeed(
  getFeed: ReturnType<typeof pager>,
  settings: Partial<JanusSettings>,
) {
  return renderWithAdapters(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
      <FeedScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />
    </SettingsProvider>,
    { adapters: makeAdapters({ lemmy: { getFeed } }), initialSource: "lemmy" },
  );
}

const keyword = (word: string): Partial<JanusSettings> => ({
  filters: { ...DEFAULT_SETTINGS.filters, keywords: [word] },
});

beforeEach(async () => {
  __resetFirstRunForTests();
  updateFirstRun({ status: "legacy" });
  __resetSeenPosts();
  await initSeenPosts();
});

describe("a feed whose loaded posts are all hidden", () => {
  it.each(["list", "gallery"] as const)(
    "%s: looks further by itself until something shows",
    async (view) => {
      markSeen(post(1).id);
      markSeen(post(2).id);
      const getFeed = pager(9, (n) => post(n, { media: template.media }));
      renderFeed(getFeed, {
        hideSeenPosts: true,
        defaultFeedView: view,
        collapseCrossNetwork: false,
      });
      await waitFor(() =>
        expect(
          view === "gallery"
            ? screen.queryByLabelText(/Post 3\./)
            : screen.queryByText("Post 3"),
        ).toBeTruthy(),
      );
      expect(screen.queryByText("Nothing here yet")).toBeNull();
      await settle();
    },
  );

  it("stops after a few pages, says why, and 'Load more posts' goes on", async () => {
    const getFeed = pager(50);
    renderFeed(getFeed, keyword("post"));
    expect(
      await screen.findByText("Your filters hide everything loaded so far"),
    ).toBeTruthy();
    // Bounded: page 1 plus the guard's run, never the whole listing.
    expect(getFeed).toHaveBeenCalledTimes(1 + MAX_AUTO_CHAIN);
    expect(screen.queryByText("Nothing here yet")).toBeNull();

    await act(async () =>
      fireEvent.press(screen.getByLabelText("Load more posts")),
    );
    await screen.findByText("Your filters hide everything loaded so far");
    expect(getFeed.mock.calls.length).toBeGreaterThan(1 + MAX_AUTO_CHAIN);

    fireEvent.press(screen.getByLabelText("Edit filters"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("SettingsPage", {
      page: "filters",
    });
  });

  it("read to the end: says so, and Show read posts brings them back", async () => {
    markSeen(post(1).id);
    renderFeed(pager(1), { hideSeenPosts: true });
    expect(await screen.findByText("You've read everything here")).toBeTruthy();
    // Nothing more to load, and no "all caught up" under it.
    expect(screen.queryByLabelText("Load more posts")).toBeNull();
    expect(screen.queryByText("You're all caught up")).toBeNull();
    fireEvent.press(screen.getByLabelText("Show read posts"));
    expect(await screen.findByText("Post 1")).toBeTruthy();
  });

  it("a feed that is only NSFW points at Hide NSFW", async () => {
    renderFeed(
      pager(1, (n) => post(n, { isNSFW: true })),
      { hideNsfw: true },
    );
    expect(await screen.findByText("Everything here is NSFW")).toBeTruthy();
  });
});

describe("filteredEmptyCopy", () => {
  it("names the flair and clears it", () => {
    const clearFlair = jest.fn();
    const hidden = {
      by: "flair" as const,
      flair: "Discussion",
      showRead: jest.fn(),
      clearFlair,
      editFilters: jest.fn(),
      editNsfw: jest.fn(),
    };
    const copy = filteredEmptyCopy(hidden, false);
    expect(copy.title).toBe("No Discussion posts loaded so far");
    expect(filteredEmptyCopy(hidden, true).title).toBe(
      "No Discussion posts here",
    );
    copy.action.onPress();
    expect(clearFlair).toHaveBeenCalled();
  });
});

/**
 * Hacker News in the UI: out of sight when it's switched off, never the
 * reason another source's feed doesn't load, and with an account that votes
 * and replies but has no follows, saves or inbox. Served by demo mode's
 * adapter, which is the real one over invented answers.
 */
import React from "react";
import { Alert } from "react-native";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { StackActions } from "@react-navigation/native";

import { AdapterProvider, useAdapters } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import { ToastProvider } from "../components/Toast";
import { PostCard } from "../components/PostCard";
import { SourcePill } from "../components/SourcePill";
import { CommunityDrawer } from "../components/CommunityDrawer";
import { CommunityPicker } from "../components/CommunityPicker";
import { CommunityRow } from "../components/CommunityRow";
import { moreLabel } from "../components/LoadMoreRow";
import { FeedScreen } from "../screens/FeedScreen";
import { PostScreen } from "../screens/PostScreen";
import { ProfileScreen } from "../screens/ProfileScreen";
import { AccountsPage } from "../screens/settings/AccountsPage";
import { SearchScreen } from "../screens/SearchScreen";
import { discussionsSubtitle } from "../screens/MergedDiscussionScreen";
import { communityShareUrl } from "../screens/feed/constants";
import {
  buildFeedMoreItems,
  type MoreMenuInput,
} from "../screens/feed/moreMenu";
import { deriveFeedLabels } from "../screens/feed/feedLabels";
import { FEED_ROUTE_CAPS } from "../screens/feed/feedRoute";
import { allowedSwipe } from "../screens/post/allowedSwipe";
import { useThreadNavigation } from "../screens/post/useThreadNavigation";
import { communityToAddress } from "../screens/settings/GroupDetailPage";
import { DeepLinkHandler } from "../DeepLinkHandler";
import { listingFor } from "../feedSources";
import { createGroupFeed } from "../groupFeed";
import * as links from "../links";
import { commentShareUrl, openLink, postShareUrl } from "../links";
import { communityMuteIdsFor, describeMute } from "../postFilters";
import { nameMatchTier, useCommunitySearch } from "../useCommunitySearch";
import { useHnDiscussion } from "../useHnDiscussion";
import { postHits, watchPlace } from "../usePostHits";
import { AccountManager } from "../../app/AccountManager";
import {
  loadFavorites,
  pinCommunity,
  recordCommunityVisit,
} from "../../app/communityAffinity";
import { loadGroups } from "../../app/feedGroups";
import {
  DEFAULT_COMMENT_SWIPE,
  DEFAULT_SETTINGS,
  type JanusSettings,
} from "../../app/settingsStore";
import { createDemoHnAdapter } from "../../sources/demo/hn";
import { hnId } from "../../sources/hn";
import { hnHtmlToMarkdown } from "../../sources/hn/html";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { NetworkError } from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import type { Community, Post } from "../../core/model";
import { makeAdapters, mockNavigation, mockRoute } from "./testUtils";

const TOP =
  "Janus: the Roman god of doorways, and of reading two sites at once";
const ASK = "Ask HN: What small tool do you miss when it's not there?";

const lemmyPost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const lemmyFeed = async () => ({ items: [lemmyPost], nextCursor: undefined });

const hn = createDemoHnAdapter();
const section = (id: string): Promise<Community> =>
  hn.getCommunity(hnId("community", id));
const topPost = async (): Promise<Post> =>
  (await hn.getFeed({ communityId: hnId("community", "top") }, {})).items[0];

function mount(
  ui: React.ReactElement,
  {
    settings = {},
    reddit = {},
    lemmy = {},
    adapter = hn,
  }: {
    settings?: Partial<JanusSettings>;
    reddit?: Partial<SourceAdapter>;
    lemmy?: Partial<SourceAdapter>;
    adapter?: SourceAdapter;
  } = {},
) {
  return render(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
      <AdapterProvider
        adapters={{ ...makeAdapters({ reddit, lemmy }), hn: adapter }}
        initialScope="all"
      >
        <ToastProvider>{ui}</ToastProvider>
      </AdapterProvider>
    </SettingsProvider>,
  );
}

const feed = (community?: Community) => (
  <FeedScreen
    navigation={mockNavigation as never}
    route={
      (community
        ? { key: "c", name: "Community", params: { community } }
        : mockRoute(undefined)) as never
    }
  />
);

const thread = (post: Post) => (
  <PostScreen
    navigation={mockNavigation as never}
    route={mockRoute({ post }) as never}
  />
);

describe("the merged feed", () => {
  it("has the front page in it only when asked", async () => {
    const view = mount(feed(), { lemmy: { getFeed: lemmyFeed } });
    expect(await screen.findByText(lemmyPost.title)).toBeTruthy();
    expect(screen.queryByText(TOP)).toBeNull();
    view.unmount();

    mount(feed(), {
      lemmy: { getFeed: lemmyFeed },
      settings: { hackerNewsInAll: true },
    });
    expect(await screen.findByText(TOP)).toBeTruthy();
    expect(screen.getByText(lemmyPost.title)).toBeTruthy();
    expect(screen.getByText("Lemmy + HN")).toBeTruthy();
  });

  it("is off when Hacker News is, whatever the second switch says", async () => {
    mount(feed(), {
      lemmy: { getFeed: lemmyFeed },
      settings: { hackerNews: false, hackerNewsInAll: true },
    });
    expect(await screen.findByText(lemmyPost.title)).toBeTruthy();
    expect(screen.queryByText(TOP)).toBeNull();
  });

  it("goes on without it when it fails, and says so", async () => {
    const down = createDemoHnAdapter();
    down.getFeed = async () => {
      throw new NetworkError("Couldn't reach Hacker News.");
    };
    mount(feed(), {
      lemmy: { getFeed: lemmyFeed },
      settings: { hackerNewsInAll: true },
      adapter: down,
    });
    expect(await screen.findByText(lemmyPost.title)).toBeTruthy();
    expect(
      await screen.findByText(
        "Hacker News isn't responding. Showing Lemmy only.",
      ),
    ).toBeTruthy();
  });

  it("joins Subscribed and All, but has nothing local", () => {
    expect(listingFor("hn", "subscribed")).toBe("front");
    expect(listingFor("hn", "all")).toBe("front");
    expect(listingFor("hn", "local")).toBeNull();
  });
});

describe("the drawer", () => {
  const onSelectCommunity = jest.fn();
  const drawer = (
    <CommunityDrawer
      open
      onOpenChange={jest.fn()}
      groups={[]}
      currentMode="all"
      currentCommunityId={hnId("community", "ask")}
      hasActiveSelection
      onSelectScope={jest.fn()}
      onSelectGroup={jest.fn()}
      onSelectCommunity={onSelectCommunity}
      onSelectFavorite={jest.fn()}
    />
  );
  const row = (id: string) => screen.queryByTestId(`drawer-hn-${id}`);

  it("lists the six sections, each a feed to open, pin or group", async () => {
    mount(drawer);
    expect(await screen.findByText("Hacker News")).toBeTruthy();
    expect(
      ["top", "new", "best", "ask", "show", "jobs"].map(
        (id) => row(id)?.props.accessibilityLabel,
      ),
    ).toEqual([
      "Hacker News",
      "HN New",
      "HN Best",
      "Ask HN",
      "Show HN",
      "HN Jobs",
    ]);
    expect(row("ask")!.props.accessibilityState.selected).toBe(true);

    fireEvent(row("show")!, "longPress");
    expect(await screen.findByText("Pin to top")).toBeTruthy();
    expect(screen.getByText("Add to custom feed…")).toBeTruthy();
    expect(screen.queryByText("About community")).toBeNull();
    expect(screen.queryByText("Follow")).toBeNull();

    fireEvent.press(row("show")!);
    expect(onSelectCommunity).toHaveBeenCalledWith(await section("show"));
  });

  it("folds away, and stays that way", async () => {
    const view = mount(drawer);
    await screen.findByText("Hacker News");
    fireEvent.press(screen.getByLabelText("Hide Hacker News"));
    await waitFor(() => expect(row("top")).toBeNull());
    view.unmount();
    mount(drawer);
    await screen.findByText("Hacker News");
    expect(row("top")).toBeNull();
    fireEvent.press(screen.getByLabelText("Show Hacker News"));
    await waitFor(() => expect(row("top")).toBeTruthy());
  });

  it("has none of it, pins included, when it's switched off", async () => {
    await pinCommunity(await section("ask"), 1);
    const view = mount(drawer);
    // Pinned, it goes by its full name: "ask" alone says nothing up there.
    expect(await screen.findByText("Pinned")).toBeTruthy();
    expect(screen.getByText("Ask HN")).toBeTruthy();
    view.unmount();

    mount(drawer, { settings: { hackerNews: false } });
    expect(await screen.findByText("Custom feeds")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByText("Pinned")).toBeNull();
    expect(row("top")).toBeNull();
    // Nor does Plane Mode pack it by itself.
    const ids = async (hackerNews: boolean) =>
      (await loadFavorites(1, 5, { hackerNews })).map((f) => f.id);
    expect(await ids(true)).toEqual([hnId("community", "ask")]);
    expect(await ids(false)).toEqual([]);
  });

  it("in search: a list goes by its full name, and has no members", async () => {
    const ask = await section("ask");
    expect(nameMatchTier(ask, "ask hn")).toBe(0);
    expect(nameMatchTier(ask, "ask")).toBe(1);
    expect(nameMatchTier(await section("new"), "new")).toBe(2);
    render(<CommunityRow community={ask} showMembers />);
    expect(screen.getByText("Ask HN")).toBeTruthy();
    expect(screen.getByText("HN")).toBeTruthy();
    expect(screen.queryByText(/member/)).toBeNull();
    expect(screen.getByLabelText("Ask HN")).toBeTruthy();
  });

  /** Makes a custom feed out of the Frequent row, and loads it. */
  const groupFromFrequent = async () => {
    const prompt = jest.spyOn(Alert, "prompt").mockImplementation(() => {});
    const view = mount(drawer);
    await screen.findByText("Frequent");
    // The first of that name: Frequent is above the site's own section.
    fireEvent(screen.getAllByLabelText("Hacker News")[0], "longPress");
    fireEvent.press(await screen.findByText("Add to custom feed…"));
    fireEvent.press(await screen.findByText("New custom feed…"));
    const answer = prompt.mock.calls.at(-1)![2] as (v: string) => unknown;
    await act(async () => void (await answer("Morning")));
    prompt.mockRestore();
    view.unmount();
    const made = (await loadGroups()).at(-1)!;
    const { reddit, lemmy } = makeAdapters();
    const manager = AccountManager.fromAdapters({ reddit, lemmy, hn });
    const page = await createGroupFeed(manager, made.members, {})({});
    return { made, titles: page.items.map((p) => p.title) };
  };

  it("a front page you read often makes a custom feed that loads", async () => {
    const view = mount(feed(await section("top")));
    fireEvent.press(await screen.findByText(TOP));
    await act(async () => {}); // the visit is written
    view.unmount();
    const [visit] = await loadFavorites(Date.now(), 1);
    // A post names the front page just as the page does itself.
    expect(visit).toMatchObject({ name: "top", handle: "Hacker News" });
    const { made, titles } = await groupFromFrequent();
    expect(made.members).toEqual([{ source: "hn", name: "top" }]);
    expect(titles).toContain(TOP);
  });

  it("so does one stored under the site's name, before posts knew better", async () => {
    const old = { ...(await section("top")), name: "Hacker News" };
    await recordCommunityVisit(old, Date.now());
    expect((await loadFavorites(Date.now(), 1))[0].name).toBe("Hacker News");
    const { made, titles } = await groupFromFrequent();
    expect(made.members).toEqual([{ source: "hn", name: "top" }]);
    expect(titles).toContain(TOP);
    expect(communityToAddress(old)).toEqual({ source: "hn", name: "top" });
  });
});

it("the picker offers its lists to read, never to post to", async () => {
  const onSelect = jest.fn();
  const picker = (toRead: boolean) => (
    <CommunityPicker
      scope="all"
      toRead={toRead}
      onSelect={onSelect}
      onClose={jest.fn()}
    />
  );
  const view = mount(picker(false));
  await act(async () => {});
  expect(screen.queryByText("Ask HN")).toBeNull();
  view.unmount();
  mount(picker(true));
  fireEvent.press(await screen.findByText("Ask HN"));
  expect(onSelect).toHaveBeenCalledWith(await section("ask"));
});

describe("a section", () => {
  it("opens as a feed with one order, and nothing to join or post to", async () => {
    // Signed in to Lemmy, so there would be a compose button.
    const lemmy = makeAdapters().lemmy;
    mount(feed(await section("ask")), {
      lemmy: { account: { ...lemmy.account, isGuest: false } },
    });
    expect(await screen.findByText(ASK)).toBeTruthy();
    expect(screen.getByText("Ask HN")).toBeTruthy();
    const header = screen.getByTestId("feed-header");
    expect(within(header).getByText("Hacker News")).toBeTruthy();
    expect(screen.queryByTestId("feed-sort")).toBeNull();
    expect(screen.queryByTestId("feed-follow")).toBeNull();
    expect(screen.queryByLabelText(/New post|Compose/)).toBeNull();
  });

  it("is a list even if feeds open as a gallery: it has no pictures", async () => {
    mount(feed(await section("ask")), {
      settings: { defaultFeedView: "gallery" },
    });
    expect(await screen.findByText(ASK)).toBeTruthy();
  });

  it("opens from the drawer in place, like a community", async () => {
    mount(feed(), { lemmy: { getFeed: lemmyFeed } });
    expect(await screen.findByText(lemmyPost.title)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Open menu"));
    fireEvent.press(await screen.findByTestId("drawer-hn-ask"));
    expect(await screen.findByText(ASK)).toBeTruthy();
    expect(
      within(screen.getByTestId("feed-header")).getByText("Ask HN"),
    ).toBeTruthy();
    expect(screen.queryByText(lemmyPost.title)).toBeNull();
  });

  it("the front page is titled by the site's name", async () => {
    const labels = deriveFeedLabels({
      community: await section("top"),
      communityAdapter: hn,
      multi: null,
      group: null,
      effectiveMode: "all",
      mixed: false,
      multiOrigin: false,
      activePool: [],
      feedScope: "all",
    });
    expect(labels).toMatchObject({
      targetLabel: "Hacker News",
      headerSubtitle: "Front page",
      sourceLabel: "Hacker News",
    });
  });

  it("its menu has no About and no Mute, but can undo a mute of the site", async () => {
    const ask = await section("ask");
    const filters = {
      ...DEFAULT_SETTINGS.filters,
      // From the menu of a card in the merged feed.
      mutedCommunities: [hnId("community", "top")],
    };
    const labels = (communityMuteIds: MoreMenuInput["communityMuteIds"]) =>
      buildFeedMoreItems({
        caps: FEED_ROUTE_CAPS.community,
        community: ask,
        communityAdapter: hn,
        targetLabel: "Ask HN",
        reddit: makeAdapters().reddit,
        communityMuteIds,
      } as unknown as MoreMenuInput).map((i) => i.label);
    expect(labels([])).toContain("Share");
    expect(labels([])).not.toContain("About");
    expect(labels([])).toContain("Compact");
    expect(labels([])).not.toContain("Gallery");
    expect(labels([]).some((l) => l.startsWith("Mute"))).toBe(false);
    expect(labels(communityMuteIdsFor(filters, ask))).toContain(
      "Unmute Ask HN",
    );
  });

  it("can be a member of a custom feed", async () => {
    const { reddit, lemmy } = makeAdapters();
    const manager = AccountManager.fromAdapters({ reddit, lemmy, hn });
    const page = await createGroupFeed(
      manager,
      [{ source: "hn", name: "ask" }],
      { sort: "top", timeWindow: "week" },
    )({});
    expect(page.items.map((p) => p.title)).toEqual([ASK]);
  });
});

describe("a card", () => {
  // The card is one stop for VoiceOver: what's in it is hidden from it.
  const seen = { includeHiddenElements: true };
  const card = (post: Post, over: Partial<Parameters<typeof PostCard>[0]>) => (
    <PostCard post={post} onPress={jest.fn()} {...over} />
  );

  it("in a merged feed says HN once, and still opens the front page", async () => {
    const onOpenCommunity = jest.fn();
    mount(card(await topPost(), { showSource: true, onOpenCommunity }));
    expect(screen.getByText("HN", seen)).toBeTruthy();
    expect(screen.queryByText("Hacker News", seen)).toBeNull();
    expect(screen.getByText("512 points", seen)).toBeTruthy();
    const { accessibilityLabel } = screen.getByTestId("post-card").props;
    expect(accessibilityLabel).toMatch(/\. Hacker News, /);
    expect(accessibilityLabel).not.toMatch(/on HN/);
    fireEvent.press(screen.getByText("HN", seen));
    expect(onOpenCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ id: hnId("community", "top") }),
    );
  });

  it("in its own feed goes by the site's name, with no tag", async () => {
    mount(card(await topPost(), { compact: true }));
    expect(screen.getByText("Hacker News", seen)).toBeTruthy();
    expect(screen.queryByText("HN", seen)).toBeNull();
    // Compact and without a picture: the link, and whose site it goes to.
    expect(screen.getByLabelText("Open link: en.wikipedia.org")).toBeTruthy();
    expect(screen.getByText(/^en\.wikipedia\.org · /, seen)).toBeTruthy();
  });

  it("for a job counts nothing: no points, no comments", async () => {
    const [job] = (
      await hn.getFeed({ communityId: hnId("community", "jobs") }, {})
    ).items;
    mount(card(job, {}));
    expect(screen.getByText("Job", seen)).toBeTruthy();
    expect(screen.queryByText(/points/, seen)).toBeNull();
    expect(
      screen.getByTestId("post-card").props.accessibilityLabel,
    ).not.toMatch(/point|comment/);
  });
});

describe("a thread", () => {
  it("offers a guest who votes or replies the way to sign in", async () => {
    let context: ReturnType<typeof useAdapters> | undefined;
    const Probe = () => {
      context = useAdapters();
      return null;
    };
    mount(
      <>
        {thread(await topPost())}
        <Probe />
      </>,
    );
    expect(await screen.findByText(/it was a pun about portals/)).toBeTruthy();
    fireEvent.press(screen.getByTestId("post-reply"));
    expect(await screen.findByText("Sign in to comment")).toBeTruthy();
    fireEvent.press(screen.getAllByLabelText("Upvote")[0]);
    expect(await screen.findByText("Sign in to vote")).toBeTruthy();
    fireEvent.press(screen.getByText("Sign in"));
    expect(context!.loginSource).toBe("hn");
    // There's nowhere to save it to, signed in or not.
    expect(screen.queryByLabelText("Save post")).toBeNull();
  });

  it("a job ad takes neither, and has the site itself instead", async () => {
    const browser = jest.spyOn(links, "openExternal").mockResolvedValue(true);
    const [post] = (
      await hn.getFeed({ communityId: hnId("community", "jobs") }, {})
    ).items;
    mount(thread(post));
    fireEvent.press(await screen.findByText("Open on Hacker News"));
    expect(browser).toHaveBeenLastCalledWith(postShareUrl(post), {
      linkHandling: "browser",
    });
    // What the bar has for a post you can act on.
    expect(screen.queryByTestId("post-reply")).toBeNull();
    expect(screen.queryByLabelText("Save post")).toBeNull();
    expect(screen.getByLabelText("Share post")).toBeTruthy();
    browser.mockRestore();
  });

  it("lets a swipe back start anywhere, unless a swipe right still folds", async () => {
    const fromAnywhere = () =>
      mockNavigation.setOptions.mock.lastCall?.[0].fullScreenGestureEnabled;
    const [job] = (
      await hn.getFeed({ communityId: hnId("community", "jobs") }, {})
    ).items;
    mount(thread(job));
    await screen.findByText("Job ads don't take comments.");
    expect(fromAnywhere()).toBe(true);
    screen.unmount();
    mount(thread(job), {
      settings: {
        commentSwipe: { ...DEFAULT_COMMENT_SWIPE, rightLong: "collapse" },
      },
    });
    await screen.findByText("Job ads don't take comments.");
    expect(fromAnywhere()).toBe(false);
    screen.unmount();
    // Where a vote can be sent, the drag is the row's.
    mount(thread(lemmyPost));
    await screen.findByText("No comments yet");
    expect(fromAnywhere()).toBe(false);
  });

  it("finds and selects what was typed, not the markdown it's kept as", async () => {
    const post = await topPost();
    const typed = "set max_retries, or foo[0] is *ptr";
    const { items } = await hn.getComments(post.id, {});
    const text = hnHtmlToMarkdown(typed);
    expect(text).toContain("\\_");
    mount(thread(post), {
      adapter: {
        ...hn,
        getComments: async () => ({ items: [{ ...items[0], body: { text } }] }),
      } as SourceAdapter,
    });
    await screen.findByText(typed);
    fireEvent.press(screen.getByLabelText("Search comments"));
    for (const query of ["max_retries", "foo[0]"]) {
      fireEvent.changeText(screen.getByLabelText("Find in thread"), query);
      expect(await screen.findByText("1 of 1")).toBeTruthy();
      fireEvent.changeText(screen.getByLabelText("Find in thread"), "zzzz");
      expect(await screen.findByText("No matches")).toBeTruthy();
    }
    fireEvent.press(screen.getByLabelText("Comment actions"));
    fireEvent.press(await screen.findByLabelText("Select text"));
    expect(await screen.findByDisplayValue(typed)).toBeTruthy();
  });

  it("doesn't ask you to sign in for a job ad", async () => {
    const [job] = (
      await hn.getFeed({ communityId: hnId("community", "jobs") }, {})
    ).items;
    mount(thread(job));
    expect(
      await screen.findByText("Job ads don't take comments."),
    ).toBeTruthy();
    expect(screen.queryByText("Sign in")).toBeNull();
  });

  it("keeps the comment swipes that do something there", () => {
    const mine = {
      rightShort: "upvote",
      rightLong: "save",
      leftShort: "reply",
      leftLong: "collapse",
    } as const;
    expect(
      allowedSwipe(mine, { vote: true, save: false, reply: true }),
    ).toEqual({ ...mine, rightLong: "none" });
    expect(
      allowedSwipe(mine, { vote: false, save: false, reply: false }),
    ).toEqual({
      rightShort: "none",
      rightLong: "none",
      leftShort: "none",
      leftLong: "collapse",
    });
  });
});

describe("signed in to Hacker News", () => {
  const signedIn = () => createDemoHnAdapter("demo_reader");
  const top = async (a: SourceAdapter) =>
    (await a.getFeed({ communityId: hnId("community", "top") }, {})).items[0];

  it("upvotes a post and a comment, and keeps their points to itself", async () => {
    const me = signedIn();
    const vote = jest.spyOn(me, "vote");
    const post = await top(me);
    mount(thread(post), {
      adapter: me,
      settings: { showCommentActionBar: true },
    });
    const line = await screen.findByText(/it was a pun about portals/);
    expect(line).toBeTruthy();
    expect(screen.queryByLabelText("Downvote")).toBeNull();
    fireEvent.press(screen.getAllByLabelText("Upvote")[0]);
    await waitFor(() => expect(vote).toHaveBeenCalledWith(post.id, 1));
    await expect(vote.mock.results[0].value).resolves.toEqual({ userVote: 1 });
    fireEvent.press(screen.getAllByLabelText("Upvote comment")[0]);
    await waitFor(() => expect(vote).toHaveBeenCalledTimes(2));
    expect(vote.mock.lastCall![0]).toMatch(/:comment:/);
    await expect(vote.mock.results[1].value).resolves.toEqual({ userVote: 1 });
    // Only its author sees a comment's points, so there's no number to show.
    expect(screen.queryByLabelText("Score hidden")).toBeNull();
    expect(screen.getAllByLabelText(/^Score/)).toHaveLength(1);
  });

  it("posts a reply into the thread", async () => {
    const me = signedIn();
    mount(thread(await top(me)), { adapter: me });
    await screen.findByText(/it was a pun about portals/);
    fireEvent.press(screen.getByTestId("post-reply"));
    expect(await screen.findByText(/demo_reader · Hacker News/)).toBeTruthy();
    // Only what the site can show is on offer.
    expect(screen.getByLabelText("Italic")).toBeTruthy();
    expect(screen.queryByLabelText("Bold")).toBeNull();
    expect(screen.queryByLabelText("Spoiler")).toBeNull();
    fireEvent.changeText(
      screen.getByPlaceholderText("Share your thoughts…"),
      "Two faces, one inbox.",
    );
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(await screen.findByText("Comment posted")).toBeTruthy();
    expect(await screen.findByText("Two faces, one inbox.")).toBeTruthy();
  });

  it("sends you to the site to change what you wrote", async () => {
    const me = signedIn();
    const post = await top(me);
    const made = await me.submitComment({
      postId: post.id,
      parentId: post.id,
      markdown: "Mine, with a tpyo.",
    });
    mount(thread(post), {
      adapter: Object.assign(Object.create(me), {
        getComments: async () => ({ items: [made] }),
      }),
    });
    await screen.findByText("Mine, with a tpyo.");
    fireEvent.press(screen.getByLabelText("Comment actions"));
    expect(await screen.findByLabelText("Edit on Hacker News")).toBeTruthy();
    expect(screen.queryByLabelText("Delete comment")).toBeNull();
    expect(screen.queryByLabelText("Save")).toBeNull();
  });

  it("knows what is too old to answer", async () => {
    const me = signedIn();
    const post = await top(me);
    mount(thread({ ...post, createdAt: Date.now() - 15 * 86_400_000 }), {
      adapter: me,
    });
    await screen.findByText(/it was a pun about portals/);
    fireEvent.press(screen.getByTestId("post-reply"));
    expect(
      await screen.findByText("Too old. Hacker News has closed replies"),
    ).toBeTruthy();
    // The comments are newer, and still take one.
    fireEvent.press(screen.getAllByLabelText("Comment actions")[0]);
    expect(await screen.findByLabelText("Reply")).toBeTruthy();
  });

  it("a post's menu has a vote up, and none down or save", async () => {
    const me = signedIn();
    mount(feed(await section("top")), { adapter: me });
    fireEvent(await screen.findByText(TOP), "longPress");
    expect(await screen.findByLabelText("Upvote")).toBeTruthy();
    expect(screen.queryByLabelText("Downvote")).toBeNull();
    expect(screen.queryByLabelText("Save")).toBeNull();
  });

  it("isn't a home: no Subscribed feed, inbox or follows come with it", async () => {
    const me = signedIn();
    const manager = AccountManager.fromAdapters({
      ...makeAdapters({}),
      hn: me,
    } as never);
    expect(manager.accounts().map((a) => a.id)).toContain(
      hnId("user", "demo_reader"),
    );
    expect(manager.signedInAdapters()).not.toContain(me);
    const drawer = mount(
      <CommunityDrawer
        open
        onOpenChange={jest.fn()}
        groups={[]}
        currentMode="all"
        currentCommunityId={undefined}
        hasActiveSelection
        onSelectScope={jest.fn()}
        onSelectGroup={jest.fn()}
        onSelectCommunity={jest.fn()}
        onSelectFavorite={jest.fn()}
      />,
      { adapter: me },
    );
    expect(await screen.findByText("demo_reader")).toBeTruthy();
    expect(screen.getByText("Sign in to see your Home feed")).toBeTruthy();
    expect(screen.queryByText("Subscribed")).toBeNull();
    drawer.unmount();
    mount(feed(await section("top")), { adapter: me });
    await screen.findByText(TOP);
    expect(screen.queryByLabelText(/^Follow/)).toBeNull();
    expect(screen.queryByTestId("feed-compose")).toBeNull();
  });

  it("is in Settings, where you can sign in and out", async () => {
    let context: ReturnType<typeof useAdapters> | undefined;
    const Probe = () => {
      context = useAdapters();
      return null;
    };
    const page = (
      <>
        <AccountsPage navigation={mockNavigation as never} />
        <Probe />
      </>
    );
    const guest = mount(page, { adapter: createDemoHnAdapter() });
    fireEvent.press(await screen.findByTestId("account-hn"));
    expect(context!.loginSource).toBe("hn");
    guest.unmount();

    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const me = signedIn();
    mount(page, { adapter: me });
    expect(await screen.findByText("demo_reader")).toBeTruthy();
    fireEvent.press(screen.getByTestId("account-hn"));
    fireEvent.press(await screen.findByText("Sign out demo_reader"));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.lastCall![0]).toBe(
      "Sign out of demo_reader on Hacker News?",
    );
    await act(async () => {
      await alert.mock.lastCall![2]!.find((b) => b.text === "Sign out")!
        .onPress!();
    });
    expect(me.account.isGuest).toBe(true);
    alert.mockRestore();
  });
});

it("a profile has one karma, no points on comments, and no way to write", async () => {
  mount(
    <ProfileScreen
      navigation={mockNavigation as never}
      route={
        mockRoute({
          userId: hnId("user", "numismatist"),
          source: "hn",
          handle: "numismatist",
        }) as never
      }
    />,
  );
  expect(await screen.findByText("8.4k karma")).toBeTruthy();
  expect(await screen.findByText(/Nero put the closed doors/)).toBeTruthy();
  // The post's own points are there; the comment has none to show.
  expect(screen.queryByText("0")).toBeNull();
  expect(screen.queryByLabelText("Message numismatist")).toBeNull();
  expect(screen.queryByLabelText("Block numismatist")).toBeNull();
});

describe("links to the site", () => {
  const navRef = () => ({
    isReady: () => true,
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: () => ({ key: "r1" }),
    addListener: jest.fn(() => () => {}),
  });

  it("open the thread at the comment, the person and the section", async () => {
    const nav = navRef();
    // Switched off: hidden, but a link still belongs here.
    mount(<DeepLinkHandler navRef={nav as never} />, {
      settings: { hackerNews: false },
    });
    await act(async () => {});
    const post = await topPost();
    const { items } = await hn.getComments(post.id, {});
    const reply = items.find((c) => c.depth === 1)!;
    const open = (path: string) =>
      openLink(`https://news.ycombinator.com/${path}`);

    await expect(open(`item?id=${reply.id.split(":").pop()}`)).resolves.toBe(
      true,
    );
    expect(nav.dispatch).toHaveBeenLastCalledWith(
      StackActions.push("Post", { post, focusCommentId: reply.id }),
    );
    await open("user?id=numismatist");
    expect(nav.dispatch).toHaveBeenLastCalledWith(
      StackActions.push("Profile", {
        userId: hnId("user", "numismatist"),
        source: "hn",
        handle: "numismatist",
      }),
    );
    await open("show");
    expect(nav.dispatch).toHaveBeenLastCalledWith(
      StackActions.push("Community", { community: await section("show") }),
    );
  });

  it("are what sharing gives", async () => {
    const post = await topPost();
    const [comment] = (await hn.getComments(post.id, {})).items;
    const page = (id: string) =>
      `https://news.ycombinator.com/item?id=${id.split(":").pop()}`;
    expect(postShareUrl(post)).toBe(page(post.id));
    expect(commentShareUrl(comment)).toBe(page(comment.id));
    expect(communityShareUrl(await section("new"))).toBe(
      "https://news.ycombinator.com/newest",
    );
  });
});

describe("search", () => {
  const search = (
    <SearchScreen
      navigation={mockNavigation as never}
      route={mockRoute(undefined) as never}
    />
  );
  const others = {
    reddit: { search: async () => ({ items: [] }) },
    lemmy: { search: async () => ({ items: [lemmyPost] }) },
  };
  const type = (q: string) =>
    fireEvent.changeText(screen.getByLabelText("Search"), q);

  it("finds stories there, next to the others", async () => {
    mount(search, others);
    type("doorways");
    expect(await screen.findByText(TOP, {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(lemmyPost.title)).toBeTruthy();
  });

  it("leaves it out when it's switched off", async () => {
    mount(search, { ...others, settings: { hackerNews: false } });
    type("doorways");
    expect(
      await screen.findByText(lemmyPost.title, {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.queryByText(TOP)).toBeNull();
  });

  it("in a section offers the orders it has, and finds its posts", async () => {
    const community = await section("ask");
    mount(
      <SearchScreen
        navigation={mockNavigation as never}
        route={mockRoute({ community }) as never}
      />,
    );
    const sorts = screen
      .getAllByLabelText(/^Sort by/)
      .map((b) => b.props.accessibilityLabel);
    expect(sorts).toEqual(["Sort by Relevance", "Sort by Top", "Sort by New"]);
    type("small tool");
    expect(await screen.findByText(ASK, {}, { timeout: 5000 })).toBeTruthy();
  });

  it("in a section finds what's there with the site muted", async () => {
    const community = await section("ask");
    const filters = {
      ...DEFAULT_SETTINGS.filters,
      // From a card's menu: every post says it's from the front page.
      mutedCommunities: [hnId("community", "top")],
    };
    mount(
      <SearchScreen
        navigation={mockNavigation as never}
        route={mockRoute({ community }) as never}
      />,
      { settings: { filters } },
    );
    type("small tool");
    expect(await screen.findByText(ASK, {}, { timeout: 5000 })).toBeTruthy();

    // A saved search made there, too; everywhere else the mute holds.
    const found = [await topPost()];
    const hits = (within: Parameters<typeof postHits>[2]) =>
      postHits(found, { filters, hideNsfw: false }, within).hidden;
    const watch = { communityId: community.id, communityHandle: "Ask HN" };
    expect(hits(watchPlace(watch))).toBe(0);
    expect(hits(null)).toBe(1);
    expect(hits(lemmyPost.community)).toBe(1);
  });

  it("finds its sections, but not for picking where to post", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AdapterProvider
        adapters={{
          ...makeAdapters({
            reddit: { searchCommunities: async () => ({ items: [] }) },
            lemmy: { searchCommunities: async () => ({ items: [] }) },
          }),
          hn,
        }}
      >
        {children}
      </AdapterProvider>
    );
    const run = (withHn: boolean) =>
      renderHook(
        () =>
          useCommunitySearch("ask hn", {
            debounceMs: 0,
            hn: withHn ? hn : null,
          }),
        { wrapper },
      ).result;
    const found = run(true);
    await waitFor(() => expect(found.current.resultsQuery).toBe("ask hn"));
    expect(found.current.results.map((c) => c.handle)).toEqual(["Ask HN"]);
    const picking = run(false);
    await waitFor(() => expect(picking.current.resultsQuery).toBe("ask hn"));
    expect(picking.current.results).toEqual([]);
  });
});

describe("a link post Hacker News talked about", () => {
  const til = (n: number, over: Partial<Post> = {}): Post => ({
    ...lemmyPost,
    id: `lemmy:lemmy.world:post:${n}` as Post["id"],
    media: [],
    externalLink: "https://en.wikipedia.org/wiki/Janus",
    ...over,
  });
  const open = (
    post: Post,
    params: object = {},
    settings: Partial<JanusSettings> = { hackerNewsLookup: true },
  ) =>
    mount(
      <PostScreen
        navigation={mockNavigation as never}
        route={mockRoute({ post, ...params }) as never}
      />,
      { settings },
    );
  const LINE = "post-hacker-news";

  it("says so, with the count, and opens that thread", async () => {
    const view = open(til(81));
    const line = await screen.findByTestId(LINE, {}, { timeout: 3000 });
    const post = await topPost();
    expect(within(line).getByText("Discussed on Hacker News")).toBeTruthy();
    expect(
      within(line).getByText(`${post.commentCount} comments`),
    ).toBeTruthy();
    fireEvent.press(line);
    expect(mockNavigation.push).toHaveBeenLastCalledWith("Post", {
      post: expect.objectContaining({ id: post.id }),
    });
    view.unmount();

    // Known now, so another post of the same link has it from the start.
    open(til(82));
    expect(screen.getByTestId(LINE)).toBeTruthy();
    await act(async () => {});
  });

  it("not when it's switched off, or it's one of the discussions", async () => {
    const view = open(til(83), {}, { hackerNews: false });
    await act(async () => {});
    expect(screen.queryByTestId(LINE)).toBeNull();
    view.unmount();
    open(til(84), { companions: [await topPost()] });
    await act(async () => {});
    expect(screen.getByText("Discussed in 1 other community")).toBeTruthy();
    expect(screen.queryByTestId(LINE)).toBeNull();
  });
});

describe("useHnDiscussion", () => {
  const til: Post = {
    ...lemmyPost,
    id: "lemmy:lemmy.world:post:77" as Post["id"],
    media: [],
    externalLink: "https://en.wikipedia.org/wiki/Janus",
  };
  const inApp = (settings: Partial<JanusSettings>, adapter: SourceAdapter) =>
    function InApp({ children }: { children: React.ReactNode }) {
      return (
        <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
          <AdapterProvider adapters={{ ...makeAdapters(), hn: adapter }}>
            {children}
          </AdapterProvider>
        </SettingsProvider>
      );
    };
  const run = (settings: Partial<JanusSettings>, adapter: SourceAdapter) =>
    renderHook(() => useHnDiscussion(til, useThreadNavigation([]).whenAtTop), {
      wrapper: inApp(settings, adapter),
    }).result;

  it("asks nothing while switched off, then finds the thread", async () => {
    const adapter = createDemoHnAdapter();
    const asked = jest.spyOn(adapter, "findByUrl" as never);
    // By default, and with the source itself off: which links you open is
    // told to nobody unless you ask for it.
    const byDefault = run({}, adapter);
    const off = run({ hackerNews: false, hackerNewsLookup: true }, adapter);
    await act(() => new Promise((r) => setTimeout(r, 900)));
    expect(byDefault.current).toBeNull();
    expect(off.current).toBeNull();
    expect(asked).not.toHaveBeenCalled();

    const on = run({ hackerNewsLookup: true }, createDemoHnAdapter());
    await waitFor(() => expect(on.current?.title).toBe(TOP), {
      timeout: 3000,
    });
    expect(on.current?.source).toBe("hn");
  });

  it("doesn't move what you're reading: found while scrolled, it waits", async () => {
    const elsewhere = { ...til, externalLink: "https://showhn.example/x" };
    const adapter = createDemoHnAdapter();
    const story = await topPost();
    adapter.findByUrl = async () => [
      { ...story, externalLink: elsewhere.externalLink },
    ];
    const { result } = renderHook(
      () => {
        const nav = useThreadNavigation([]);
        return { nav, hit: useHnDiscussion(elsewhere, nav.whenAtTop) };
      },
      { wrapper: inApp({ hackerNewsLookup: true }, adapter) },
    );
    // The post itself is still half on screen, over its first comments.
    act(() => {
      result.current.nav.onHeaderLayout(600);
      result.current.nav.onScrollY(400);
    });
    await act(() => new Promise((r) => setTimeout(r, 900)));
    expect(result.current.nav.headerOffscreen).toBe(false);
    expect(result.current.hit).toBeNull();
    act(() => result.current.nav.onScrollY(120));
    expect(result.current.hit).toBeNull();
    act(() => result.current.nav.onScrollY(0));
    expect(result.current.hit?.id).toBe(story.id);
    // Once it's there it stays, wherever you scroll.
    act(() => result.current.nav.onScrollY(900));
    expect(result.current.hit?.id).toBe(story.id);
  });
});

describe("what it's called", () => {
  it("on a pill, in a mute, and next to other discussions", () => {
    render(<SourcePill source="hn" instance="news.ycombinator.com" />);
    expect(screen.getByText("HN")).toBeTruthy();
    expect(describeMute(hnId("user", "pg"), undefined, "user").title).toBe(
      "pg",
    );
    expect(
      describeMute(hnId("community", "top"), "Hacker News", "community").title,
    ).toBe("Hacker News");
    const on = (...sources: string[]) =>
      discussionsSubtitle(sources.map((source) => ({ source }) as Post));
    expect(on("hn", "hn")).toBe("2 communities on Hacker News");
    expect(on("hn", "lemmy", "reddit")).toBe(
      "3 communities across Reddit, Lemmy and Hacker News",
    );
    expect(moreLabel({ kind: "hn", ids: [1, 2], depth: 1 })).toBe(
      "Load 2 more replies",
    );
  });
});

import React from "react";
import { Alert, StyleSheet } from "react-native";
import {
  screen,
  fireEvent,
  waitFor,
  act,
  render,
} from "@testing-library/react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import {
  AlphabetScrubber,
  CommunityDrawer,
  JUMP_SETTLE_MS,
  useDrawerMotion,
  type DrawerMotion,
} from "../components/CommunityDrawer";
import { renderWithAdapters, makeAdapters, settle } from "./testUtils";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { buildId } from "../../core/ids";
import { ForbiddenError } from "../../core/errors";
import type { Community, Post } from "../../core/model";
import type { FeedGroup } from "../../app/feedGroups";
import {
  SUBSCRIPTIONS_CACHE,
  subscriptionsCacheKey,
} from "../../app/contentCaches";
import { SWR_REVALIDATE_FLOOR_MS } from "../../app/swrCache";
import {
  pinCommunity,
  replaceFavorites,
  recordCommunityVisit,
} from "../../app/communityAffinity";
import { emitSubscriptionChanged } from "../../app/subscriptionEvents";
import {
  __resetHistoryAffinity,
  refreshAccountHistory,
} from "../../app/historyAffinity";
import type { SourceAdapter } from "../../core/adapter";

const spoken = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

/** Let the jump field's typing settle (a pause after the last key). */
async function settleJump() {
  await act(() => new Promise<void>((r) => setTimeout(r, JUMP_SETTLE_MS + 10)));
}

/** Type into the jump field, then pause long enough for it to settle. */
async function typeJump(
  input: Parameters<typeof fireEvent.changeText>[0],
  text: string,
) {
  fireEvent.changeText(input, text);
  await settleJump();
}

/** The TextInput mock's instance (its focus/clear spies) behind a testID. */
function hostInstance(testID: string): Record<string, unknown> {
  let n: any = screen.getByTestId(testID);
  while (n && !n.instance?.focus) n = n.parent;
  return n.instance;
}

const groups: FeedGroup[] = [
  {
    id: "g1",
    name: "Privacy",
    members: [
      { source: "reddit", name: "privacy" },
      { source: "lemmy", instance: "lemmy.ml", name: "privacy" },
    ],
  },
];

const lemmyUser = {
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: "alice",
  }),
  source: "lemmy" as const,
  instance: "lemmy.world",
  username: "alice",
  isGuest: false,
};
const redditUser = {
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "bob",
  }),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "bob",
  isGuest: false,
};

function lemmyCom(name: string, home = "lemmy.world"): Community {
  const remote = home !== "lemmy.world";
  return {
    id: `lemmy:lemmy.world:community:${name}${remote ? `@${home}` : ""}`,
    dedupKey: `https://${home}/c/${name}`,
    source: "lemmy",
    instance: "lemmy.world",
    name,
    handle: remote ? `${name}@${home}` : name,
    subscriberCount: 10,
  } as unknown as Community;
}
function redditCom(name: string): Community {
  return {
    id: `reddit:www.reddit.com:community:${name}`,
    dedupKey: `t5_${name}`,
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
    subscriberCount: 10,
  } as unknown as Community;
}

const baseProps = () => ({
  open: true,
  onOpenChange: jest.fn(),
  groups,
  currentMode: "subscribed" as const,
  hasActiveSelection: false,
  onSelectScope: jest.fn(),
  onSelectGroup: jest.fn(),
  onSelectCommunity: jest.fn(),
  onSelectFavorite: jest.fn(),
  onOpenSettings: jest.fn(),
});

function renderDrawer(
  overrides: Partial<React.ComponentProps<typeof CommunityDrawer>> = {},
  opts: Parameters<typeof renderWithAdapters>[1] = {},
) {
  const props = { ...baseProps(), ...overrides };
  const r = renderWithAdapters(<CommunityDrawer {...props} />, opts);
  return { props, ...r };
}

function signedInLemmy(subs: Community[] | (() => Promise<Community[]>)) {
  return makeAdapters({
    lemmy: {
      account: lemmyUser,
      getSubscriptions: typeof subs === "function" ? subs : async () => subs,
    },
  });
}

describe("CommunityDrawer", () => {
  it("keeps every keystroke of a fast burst in the jump field", async () => {
    const lemmySearch = jest.fn(async () => ({ items: [] }));
    const adapters = makeAdapters({
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [lemmyCom("linux"), lemmyCom("privacy")],
        searchCommunities: lemmySearch,
      },
      reddit: { searchCommunities: async () => ({ items: [] }) },
    });
    renderDrawer({}, { adapters });
    await screen.findByLabelText("privacy on lemmy.world");
    const input = screen.getByTestId("drawer-jump-input");
    // Uncontrolled: JS never pushes text back to the native field. A
    // controlled `value` echoed after the first keystroke's heavy render
    // overwrote the keys UIKit had accepted meanwhile (only "l" survived).
    expect(input.props.value).toBeUndefined();
    expect(input.props.defaultValue).toBe("");
    // One change event per keystroke, back to back (a hardware-keyboard burst).
    for (const v of ["l", "li", "lin", "linu", "linux"]) {
      fireEvent.changeText(input, v);
      expect(input.props.value).toBeUndefined();
    }
    // Nothing re-renders the drawer mid-burst: the list (and the clear
    // button) only follow once typing pauses for JUMP_SETTLE_MS.
    expect(screen.queryByTestId("drawer-jump-clear")).toBeNull();
    expect(screen.getByLabelText("privacy on lemmy.world")).toBeTruthy();
    expect(screen.queryByTestId("drawer-result-linux@lemmy.world")).toBeNull();
    await settleJump();
    expect(input).toHaveDisplayValue("linux");
    expect(screen.getByTestId("drawer-jump-clear")).toBeTruthy();
    expect(screen.getByTestId("drawer-result-linux@lemmy.world")).toBeTruthy();
    expect(
      screen.queryByTestId("drawer-result-privacy@lemmy.world"),
    ).toBeNull();
    // The remote search is debounced: one request, for the whole burst.
    await waitFor(() => expect(lemmySearch).toHaveBeenCalled());
    expect(lemmySearch).toHaveBeenCalledTimes(1);
    expect(lemmySearch).toHaveBeenCalledWith("linux", expect.anything());
    // The iOS cause: a lineHeight on this single-line field made UIKit drop
    // the rest of the burst after the first character. Keep it off.
    expect(StyleSheet.flatten(input.props.style).lineHeight).toBeUndefined();
  });

  it("Clear empties the native field and restores the full list", async () => {
    renderDrawer({}, { adapters: signedInLemmy([lemmyCom("linux")]) });
    await screen.findByLabelText("linux on lemmy.world");
    const input = screen.getByTestId("drawer-jump-input");
    await typeJump(input, "lin");
    expect(screen.getByTestId("drawer-result-linux@lemmy.world")).toBeTruthy();
    const clear = hostInstance("drawer-jump-input").clear as jest.Mock;
    clear.mockClear();
    fireEvent.press(screen.getByTestId("drawer-jump-clear"));
    // Cleared through the ref (the field is uncontrolled)…
    expect(clear).toHaveBeenCalledTimes(1);
    // …and the query with it: no clear button, the browse list is back.
    expect(screen.queryByTestId("drawer-jump-clear")).toBeNull();
    expect(screen.queryByTestId("drawer-result-linux@lemmy.world")).toBeNull();
    expect(screen.getByLabelText("All feed")).toBeTruthy();
    await settle();
  });

  it("Return before the typed text settles still opens the lone match", async () => {
    const { props } = renderDrawer(
      {},
      { adapters: signedInLemmy([lemmyCom("linux"), lemmyCom("privacy")]) },
    );
    await screen.findByLabelText("privacy on lemmy.world");
    const input = screen.getByTestId("drawer-jump-input");
    // Typing and Return in one tick: the transition that settles "linu"
    // hasn't rendered when the submit handler runs.
    act(() => {
      input.props.onChangeText("linu");
      input.props.onSubmitEditing();
    });
    expect(props.onSelectCommunity).toHaveBeenCalledTimes(1);
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ name: "linux" }),
    );
    await settle();
  });

  it("leads with FEEDS (+ source scope), then custom feeds, with a jump field", async () => {
    renderDrawer({}, { adapters: signedInLemmy([]) });
    expect(screen.getByLabelText("Subscribed feed")).toBeTruthy();
    expect(screen.getByLabelText("All feed")).toBeTruthy();
    expect(screen.getByLabelText("Local feed")).toBeTruthy();
    expect(screen.getByLabelText("Sources: Lemmy")).toBeTruthy();
    expect(screen.getByLabelText("Privacy group")).toBeTruthy();
    expect(screen.getByLabelText("New custom feed")).toBeTruthy();
    expect(screen.getByLabelText("Jump to community")).toBeTruthy();
    // The two old "Search communities" buttons are gone (D6).
    expect(screen.queryByLabelText("Search all communities")).toBeNull();
    await screen.findByText(/Communities you follow/);
  });

  it("routes a feed tap to onSelectScope and closes", async () => {
    const { props } = renderDrawer({}, { adapters: signedInLemmy([]) });
    fireEvent.press(screen.getByLabelText("All feed"));
    expect(props.onSelectScope).toHaveBeenCalledWith("all");
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    await settle();
  });

  it("routes a group tap to onSelectGroup", async () => {
    const { props } = renderDrawer();
    fireEvent.press(screen.getByLabelText("Privacy group"));
    expect(props.onSelectGroup).toHaveBeenCalledWith(groups[0]);
    await settle();
  });

  it("a new custom feed opens on its page, to be filled (and is selected)", async () => {
    const prompt = jest.spyOn(Alert, "prompt").mockImplementation(() => {});
    const onEditGroup = jest.fn();
    const { props } = renderDrawer({ onEditGroup });
    fireEvent.press(screen.getByLabelText("New custom feed"));
    fireEvent.press(await screen.findByText("Cross-source feed"));
    const answer = prompt.mock.calls.at(-1)![2] as (v: string) => unknown;
    await act(async () => void (await answer("Cooking")));
    expect(props.onSelectGroup).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Cooking", members: [] }),
    );
    const [made] = (props.onSelectGroup as jest.Mock).mock.calls[0];
    expect(onEditGroup).toHaveBeenCalledWith(made.id);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    prompt.mockRestore();
  });

  it("a custom feed's menu leads to the same page", async () => {
    const onEditGroup = jest.fn();
    renderDrawer({ onEditGroup });
    fireEvent(screen.getByLabelText("Privacy group"), "longPress");
    fireEvent.press(screen.getByText("Edit communities"));
    expect(onEditGroup).toHaveBeenCalledWith("g1");
    await settle();
  });

  it("guests get sign-in prompts instead of Subscribed / an empty list (D15/D18)", async () => {
    renderDrawer();
    expect(screen.queryByLabelText("Subscribed feed")).toBeNull();
    expect(screen.getByText("Sign in to see your Home feed")).toBeTruthy();
    expect(screen.getByLabelText("Sign in to Reddit")).toBeTruthy();
    expect(screen.getByLabelText("Sign in to Lemmy")).toBeTruthy();
    await settle();
  });

  it("hides Local while the source scope is Reddit (D15)", async () => {
    renderDrawer({}, { initialScope: "reddit" });
    expect(screen.getByLabelText("All feed")).toBeTruthy();
    expect(screen.queryByLabelText("Local feed")).toBeNull();
    await settle();
  });

  it("the source segmented control drives the global feed scope (D16)", async () => {
    let scope = "";
    function Probe() {
      scope = useAdapters().feedScope;
      return null;
    }
    renderWithAdapters(
      <>
        <Probe />
        <CommunityDrawer {...baseProps()} />
      </>,
      { initialScope: "all" },
    );
    expect(scope).toBe("all");
    fireEvent.press(screen.getByLabelText("Sources: Reddit"));
    expect(scope).toBe("reddit");
    await settle();
  });

  it("has one Settings entry — the footer tile (no duplicate header gear)", async () => {
    const { props } = renderDrawer({ onOpenReadLater: jest.fn() });
    expect(screen.queryByTestId("drawer-settings")).toBeNull();
    const settingsButtons = screen.getAllByLabelText("Settings");
    expect(settingsButtons).toHaveLength(1);
    fireEvent.press(settingsButtons[0]);
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Read later")).toBeTruthy();
    await settle();
  });

  it("filters the subscribed community list by the jump query", async () => {
    renderDrawer(
      {},
      {
        adapters: signedInLemmy([lemmyCom("privacy"), lemmyCom("technology")]),
      },
    );
    await screen.findByLabelText("privacy on lemmy.world");
    expect(screen.getByLabelText("technology on lemmy.world")).toBeTruthy();
    await typeJump(screen.getByLabelText("Jump to community"), "priv");
    await waitFor(() =>
      expect(
        screen.queryByLabelText("technology on lemmy.world"),
      ).not.toBeOnTheScreen(),
    );
    expect(screen.getByLabelText("privacy on lemmy.world")).toBeTruthy();
  });

  it("Return opens the single local match", async () => {
    const { props } = renderDrawer(
      {},
      {
        adapters: signedInLemmy([lemmyCom("privacy"), lemmyCom("technology")]),
      },
    );
    await screen.findByLabelText("privacy on lemmy.world");
    const input = screen.getByLabelText("Jump to community");
    await typeJump(input, "tech");
    fireEvent(input, "submitEditing");
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ name: "technology" }),
    );
  });

  it("Return opens a custom feed when that's all that matches", async () => {
    const { props } = renderDrawer({}, { adapters: signedInLemmy([]) });
    await screen.findByText(/Communities you follow/);
    const input = screen.getByLabelText("Jump to community");
    await typeJump(input, "privac");
    fireEvent(input, "submitEditing");
    expect(props.onSelectGroup).toHaveBeenCalledWith(groups[0]);
    await settle();
  });

  it("Return during the search debounce never opens the previous query's result", async () => {
    const remote = lemmyCom("linux", "lemmy.ml");
    const adapters = makeAdapters({
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [lemmyCom("privacy")],
        searchCommunities: async () => ({ items: [remote] }),
      },
      reddit: { searchCommunities: async () => ({ items: [] }) },
    });
    const { props } = renderDrawer({}, { adapters });
    await screen.findByLabelText("privacy on lemmy.world");
    const input = screen.getByLabelText("Jump to community");
    await typeJump(input, "li");
    await screen.findByLabelText(/^linux@lemmy\.ml on lemmy\.ml/);
    // A new query: "li"'s lone result is still on screen while it debounces.
    await typeJump(input, "lix");
    fireEvent(input, "submitEditing");
    expect(props.onSelectCommunity).not.toHaveBeenCalled();
    // Once THIS query has answered, Return opens its single result.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    fireEvent(input, "submitEditing");
    expect(props.onSelectCommunity).toHaveBeenCalledWith(remote);
  });

  it("shows an Everywhere section and a Search posts row for 2+ chars (D6)", async () => {
    const remote = lemmyCom("linux", "lemmy.ml");
    const adapters = makeAdapters({
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [lemmyCom("privacy")],
        searchCommunities: async () => ({ items: [remote] }),
      },
      reddit: { searchCommunities: async () => ({ items: [] }) },
    });
    const onOpenSearchScreen = jest.fn();
    const { props } = renderDrawer({ onOpenSearchScreen }, { adapters });
    await screen.findByLabelText("privacy on lemmy.world");
    await typeJump(screen.getByLabelText("Jump to community"), "li");
    expect(screen.getByText("Everywhere")).toBeTruthy();
    const row = await screen.findByLabelText(/^linux@lemmy\.ml on lemmy\.ml/);
    fireEvent.press(screen.getByText("Search posts for “li”"));
    expect(onOpenSearchScreen).toHaveBeenCalledWith("li");
    fireEvent.press(row);
    expect(props.onSelectCommunity).toHaveBeenCalledWith(remote);
  });

  it("skips guest Reddit's refused search quietly — no error row (Everywhere)", async () => {
    const adapters = makeAdapters({
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [lemmyCom("privacy")],
        searchCommunities: async () => ({ items: [] }),
      },
      // Guest Reddit (the default mock account): /subreddits/search 403s.
      reddit: {
        searchCommunities: async () => {
          throw new ForbiddenError();
        },
      },
    });
    renderDrawer({}, { adapters });
    await screen.findByLabelText("privacy on lemmy.world");
    await typeJump(screen.getByLabelText("Jump to community"), "zz");
    expect(
      await screen.findByText("No other communities match “zz”."),
    ).toBeTruthy();
    expect(screen.queryByText(/Couldn't search communities/)).toBeNull();
  });

  it("ignores a hidden origin filter while searching and resets a stale one (D7)", async () => {
    const subs = [
      redditCom("pics"),
      lemmyCom("privacy"),
      lemmyCom("asklemmy", "lemmy.ml"),
    ];
    const adapters = makeAdapters({
      reddit: { account: redditUser, getSubscriptions: async () => [subs[0]] },
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => subs.slice(1),
      },
    });
    renderDrawer({}, { adapters });
    await screen.findByLabelText("r/pics on reddit");
    fireEvent.press(screen.getByLabelText("Filter to lemmy.ml, 1"));
    expect(screen.queryByLabelText("r/pics on reddit")).toBeNull();
    // Typing ignores the origin filter (the chips are hidden while searching).
    await typeJump(screen.getByLabelText("Jump to community"), "p");
    expect(screen.getByLabelText("r/pics on reddit")).toBeTruthy();
    expect(screen.getByLabelText("privacy on lemmy.world")).toBeTruthy();
  });

  it("leads the account header with the Reddit account being browsed as", async () => {
    const adapters = makeAdapters({
      reddit: { account: redditUser, getSubscriptions: async () => [] },
      lemmy: { account: lemmyUser, getSubscriptions: async () => [] },
    });
    renderDrawer({}, { adapters });
    expect(await screen.findByText("u/bob")).toBeTruthy();
    expect(screen.queryByText("2 accounts")).toBeNull();
    expect(
      screen.getByLabelText("Browsing as u/bob, plus 1 more. Switch account"),
    ).toBeTruthy();
  });

  it("keeps a failed account's cached rows and offers a retry (D1/D18)", async () => {
    const getReddit = jest
      .fn<Promise<Community[]>, []>()
      .mockRejectedValue(new Error("timeout"));
    const adapters = makeAdapters({
      reddit: { account: redditUser, getSubscriptions: getReddit },
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [lemmyCom("privacy")],
      },
    });
    SUBSCRIPTIONS_CACHE.write(
      subscriptionsCacheKey([redditUser.id, lemmyUser.id]),
      [redditCom("pics"), lemmyCom("oldsub")],
      // Older than the revalidation floor: this mount refetches.
      Date.now() - SWR_REVALIDATE_FLOOR_MS - 1,
    );
    renderDrawer({}, { adapters });
    await screen.findByLabelText("privacy on lemmy.world");
    // Reddit failed: its cached row survives; lemmy's list is the fresh one.
    expect(screen.getByLabelText("r/pics on reddit")).toBeTruthy();
    expect(screen.queryByLabelText("oldsub on lemmy.world")).toBeNull();
    const retry = screen.getByText("Couldn't load Reddit");
    getReddit.mockResolvedValue([redditCom("pics")]);
    fireEvent.press(retry);
    await waitFor(() => expect(getReddit).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't load Reddit")).not.toBeOnTheScreen(),
    );
  });

  it("a list fetched moments ago isn't re-paged on the next mount", async () => {
    const getSubscriptions = jest.fn(async () => [lemmyCom("privacy")]);
    const adapters = signedInLemmy(getSubscriptions);
    SUBSCRIPTIONS_CACHE.write(
      subscriptionsCacheKey([lemmyUser.id]),
      [lemmyCom("privacy")],
      Date.now() - 30_000,
    );
    renderDrawer({}, { adapters });
    expect(screen.getByLabelText("privacy on lemmy.world")).toBeTruthy();
    await settle();
    expect(getSubscriptions).not.toHaveBeenCalled();
  });

  it("an all-failed refresh never wipes the cached list (D1)", async () => {
    const adapters = signedInLemmy(async () => {
      throw new Error("offline-ish");
    });
    SUBSCRIPTIONS_CACHE.write(
      subscriptionsCacheKey([lemmyUser.id]),
      [lemmyCom("privacy")],
      // Older than the revalidation floor: this mount refetches.
      Date.now() - SWR_REVALIDATE_FLOOR_MS - 1,
    );
    renderDrawer({}, { adapters });
    expect(screen.getByLabelText("privacy on lemmy.world")).toBeTruthy();
    await screen.findByText("Couldn't load lemmy.world");
    expect(screen.getByLabelText("privacy on lemmy.world")).toBeTruthy();
    expect(
      SUBSCRIPTIONS_CACHE.read<Community[]>(
        subscriptionsCacheKey([lemmyUser.id]),
        Date.now(),
        1e9,
      )?.value,
    ).toHaveLength(1);
  });

  it("pinned rows carry a filled unpin star; Frequent rows have none (D8/D9)", async () => {
    const sub = lemmyCom("privacy");
    await pinCommunity(
      {
        id: sub.id,
        source: "lemmy",
        instance: "lemmy.world",
        name: "privacy",
        handle: "privacy",
      },
      1,
    );
    await recordCommunityVisit(
      {
        id: "lemmy:lemmy.world:community:memes",
        source: "lemmy",
        instance: "lemmy.world",
        name: "memes",
        handle: "memes",
      },
      Date.now(),
    );
    const { props } = renderDrawer({}, { adapters: signedInLemmy([sub]) });
    expect(await screen.findByText("Pinned")).toBeTruthy();
    expect(screen.getByText("Frequent")).toBeTruthy();
    expect(screen.getAllByLabelText("Unpin privacy").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Pin memes")).toBeNull();
    expect(screen.queryByLabelText("Unpin memes")).toBeNull();

    // D10: a pinned community you follow opens with the full subscription.
    // Wait for the subscription to load (pinned row + COMMUNITIES row).
    await waitFor(() =>
      expect(screen.getAllByLabelText("privacy on lemmy.world").length).toBe(2),
    );
    fireEvent.press(screen.getAllByLabelText("privacy on lemmy.world")[0]);
    expect(props.onSelectCommunity).toHaveBeenCalledWith(sub);
    // A frequent snapshot you don't follow goes through onSelectFavorite.
    fireEvent.press(screen.getByLabelText("memes on lemmy.world"));
    expect(props.onSelectFavorite).toHaveBeenCalledWith(
      expect.objectContaining({ id: "lemmy:lemmy.world:community:memes" }),
    );
  });

  it("keeps NSFW communities out of Frequent, backfilling old visits from subscriptions", async () => {
    const visitOf = (name: string, nsfw?: boolean) => ({
      id: `lemmy:lemmy.world:community:${name}`,
      source: "lemmy" as const,
      instance: "lemmy.world",
      name,
      handle: name,
      ...(nsfw !== undefined && { nsfw }),
    });
    await recordCommunityVisit(visitOf("memes", false), Date.now());
    await recordCommunityVisit(visitOf("lewd", true), Date.now());
    // Recorded before the flag existed; the subscription list knows it.
    await recordCommunityVisit(visitOf("spicy"), Date.now());
    const spicy = { ...lemmyCom("spicy"), isNSFW: true } as Community;
    renderDrawer({}, { adapters: signedInLemmy([spicy]) });
    await screen.findByLabelText("memes on lemmy.world");
    expect(screen.queryByLabelText("lewd on lemmy.world")).toBeNull();
    // Only the COMMUNITIES row is left once the backfill re-ranks Frequent.
    // Assert on the count, not `toHaveLength` over the elements: a failed
    // poll would pretty-print the host instances (their whole fiber graph),
    // a multi-second stall per poll that timed this test out under load.
    await waitFor(() =>
      expect(screen.getAllByLabelText("spicy on lemmy.world").length).toBe(1),
    );
  });

  it("Frequent collapses from its header", async () => {
    await recordCommunityVisit(
      {
        id: "lemmy:lemmy.world:community:memes",
        source: "lemmy",
        instance: "lemmy.world",
        name: "memes",
        handle: "memes",
      },
      Date.now(),
    );
    renderDrawer();
    await screen.findByLabelText("memes on lemmy.world");
    fireEvent.press(screen.getByLabelText("Hide Frequent"));
    expect(screen.queryByLabelText("memes on lemmy.world")).toBeNull();
    fireEvent.press(screen.getByLabelText("Show Frequent"));
    expect(screen.getByLabelText("memes on lemmy.world")).toBeTruthy();
  });

  it("drops a row when another surface unsubscribes (D11)", async () => {
    const sub = lemmyCom("privacy");
    // First load returns both; the refetch the event triggers stays pending,
    // so what we see is the optimistic patch.
    const getSubs = jest
      .fn<Promise<Community[]>, []>()
      .mockResolvedValueOnce([sub, lemmyCom("technology")])
      .mockReturnValue(new Promise<never>(() => {}));
    renderDrawer({}, { adapters: signedInLemmy(getSubs) });
    await screen.findByLabelText("privacy on lemmy.world");
    act(() => {
      emitSubscriptionChanged({ communityId: sub.id, subscribed: false });
    });
    expect(screen.queryByLabelText("privacy on lemmy.world")).toBeNull();
    await settle();
  });

  it("long-press → Unfollow confirms, calls the adapter and drops the row (D14)", async () => {
    const sub = lemmyCom("privacy");
    const setSubscription = jest.fn(async () => sub);
    const adapters = makeAdapters({
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [sub, lemmyCom("technology")],
        setSubscription,
      },
    });
    const alert = jest
      .spyOn(Alert, "alert")
      .mockImplementation((_t, _m, buttons) => {
        buttons?.find((b) => b.style === "destructive")?.onPress?.();
      });
    renderDrawer({ onOpenAbout: jest.fn() }, { adapters });
    fireEvent(
      await screen.findByLabelText("privacy on lemmy.world"),
      "longPress",
    );
    expect(screen.getByText("About community")).toBeTruthy();
    expect(screen.getByText("Add to custom feed…")).toBeTruthy();
    fireEvent.press(screen.getByText("Unfollow"));
    await waitFor(() =>
      expect(setSubscription).toHaveBeenCalledWith(sub.id, false),
    );
    expect(screen.queryByLabelText("privacy on lemmy.world")).toBeNull();
    alert.mockRestore();
    await settle();
  });

  it("adds A–Z headers and a scrubber past 30 communities (D26)", async () => {
    const many = Array.from({ length: 35 }, (_, i) =>
      lemmyCom(`${String.fromCharCode(97 + (i % 26))}comm${i}`),
    );
    renderDrawer({}, { adapters: signedInLemmy(many) });
    expect(await screen.findByTestId("drawer-scrubber")).toBeTruthy();
    expect(screen.getByText("Communities (35)")).toBeTruthy();
    expect(screen.getAllByRole("header").map((h) => h.props.children)).toEqual(
      expect.arrayContaining(["A", "Z"]),
    );
  });

  it("is hidden from VoiceOver when closed and modal when open (D22)", async () => {
    const closed = renderDrawer({ open: false });
    const panel = screen.getByTestId("community-drawer", {
      includeHiddenElements: true,
    });
    expect(panel.props.accessibilityElementsHidden).toBe(true);
    expect(panel.props.accessibilityViewIsModal).toBe(false);
    expect(screen.getByTestId("drawer-edge").props.accessible).toBe(false);
    closed.unmount();
    renderDrawer();
    expect(
      screen.getByTestId("community-drawer").props.accessibilityViewIsModal,
    ).toBe(true);
    await settle();
  });
});

describe("AlphabetScrubber", () => {
  const touch = (y: number) =>
    act(() =>
      fireGestureHandler(getByGestureTestId("drawer-scrubber-pan"), [
        { state: State.BEGAN, y },
        { state: State.ACTIVE, y },
        { state: State.END, y },
      ]),
    );

  it("jumps again when the same letter is tapped a second time", () => {
    const onLetter = jest.fn();
    render(<AlphabetScrubber letters={["A", "M", "Z"]} onLetter={onLetter} />);
    fireEvent(screen.getByTestId("drawer-scrubber"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 18, height: 300 } },
    });
    touch(150); // "M"
    expect(onLetter).toHaveBeenCalledTimes(1);
    expect(onLetter).toHaveBeenLastCalledWith("M");
    // …the user scrolls away by hand, then taps "M" again.
    touch(150);
    expect(onLetter).toHaveBeenCalledTimes(2);
    expect(onLetter).toHaveBeenLastCalledWith("M");
  });

  it("sits in its own gutter, not over the rows (pin stars stay tappable)", async () => {
    const many = Array.from({ length: 35 }, (_, i) =>
      lemmyCom(`${String.fromCharCode(97 + (i % 26))}comm${i}`),
    );
    renderDrawer({}, { adapters: signedInLemmy(many) });
    const scrubber = await screen.findByTestId("drawer-scrubber");
    const style = Object.assign({}, ...[scrubber.props.style].flat(3));
    expect(style.position).not.toBe("absolute");
  });
});

describe("CommunityDrawer: VoiceOver (A3/A4/A26)", () => {
  it("has a Close menu button in the header (A4)", async () => {
    const { props } = renderDrawer();
    fireEvent.press(screen.getByRole("button", { name: "Close menu" }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    await settle();
  });

  it("group rows offer More actions from the rotor, with no long-press hint (A26)", async () => {
    renderDrawer();
    const row = screen.getByLabelText("Privacy group");
    expect(row.props.accessibilityHint).toBeUndefined();
    // Native name = spoken label (a11yActionProps; RN Fabric speaks `name`).
    expect(row.props.accessibilityActions).toEqual([
      { name: "More actions", label: "More actions" },
    ]);
    fireEvent(row, "accessibilityAction", {
      nativeEvent: { actionName: "longpress" },
    });
    expect(screen.getByText("Rename")).toBeTruthy();
    await settle();
  });

  it("moves VoiceOver focus to the account row when it opens (A3)", async () => {
    jest.useFakeTimers();
    const { AccessibilityInfo } = jest.requireActual("react-native");
    const spy = AccessibilityInfo.sendAccessibilityEvent as jest.Mock;
    spy.mockClear();
    renderDrawer();
    act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(spy).toHaveBeenCalledWith(expect.anything(), "focus");
    spy.mockClear();
    // The title tap's search entry focuses the field instead.
    renderDrawer({ focusSearch: true });
    act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(spy).not.toHaveBeenCalled();
    jest.useRealTimers();
    await settle();
  });
  it("the A–Z scrubber's adjust actions are spoken by label (a11yActionProps)", () => {
    const onLetter = jest.fn();
    render(<AlphabetScrubber letters={["A", "B", "C"]} onLetter={onLetter} />);
    const scrubber = screen.getByTestId("drawer-scrubber");
    expect(scrubber.props.accessibilityActions).toEqual([
      { name: "Next letter", label: "Next letter" },
      { name: "Previous letter", label: "Previous letter" },
    ]);
    // UIKit's adjustable swipe still delivers the standard name…
    fireEvent(scrubber, "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    expect(onLetter).toHaveBeenLastCalledWith("A");
    // …and the rotor delivers the spoken one.
    fireEvent(scrubber, "accessibilityAction", {
      nativeEvent: { actionName: "Next letter" },
    });
    expect(onLetter).toHaveBeenLastCalledWith("B");
    fireEvent(scrubber, "accessibilityAction", {
      nativeEvent: { actionName: "Previous letter" },
    });
    expect(onLetter).toHaveBeenLastCalledWith("A");
  });

  it("announces the search result count once the search settles (A29)", async () => {
    const remote = lemmyCom("linux", "lemmy.ml");
    const adapters = makeAdapters({
      lemmy: {
        account: lemmyUser,
        getSubscriptions: async () => [
          lemmyCom("privacy"),
          lemmyCom("linuxmint"),
        ],
        searchCommunities: async (q: string) => ({
          items: q.startsWith("li") ? [remote] : [],
        }),
      },
      reddit: { searchCommunities: async () => ({ items: [] }) },
    });
    // Fake timers: the search debounce + the 500 ms announce delay already
    // use most of waitFor's 1 s wall-clock budget, so a loaded run timed out.
    // RNTL's waitFor steps fake timers itself.
    jest.useFakeTimers();
    try {
      renderDrawer({}, { adapters });
      await screen.findByLabelText("privacy on lemmy.world");
      fireEvent.changeText(screen.getByLabelText("Jump to community"), "linu");
      // One local match + one remote match.
      await waitFor(() => expect(spoken()).toContain("2 results"));
      // Nothing was spoken while the remote search was still running.
      expect(spoken()).not.toContain("1 result");
      fireEvent.changeText(screen.getByLabelText("Jump to community"), "zzz");
      await waitFor(() =>
        expect(spoken()).toContain("No communities match zzz"),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("CommunityDrawer before it's first opened", () => {
  const hidden = { includeHiddenElements: true };

  it("draws itself from the phone's stored lists, asking nobody", async () => {
    jest.useFakeTimers();
    try {
      const getSubscriptions = jest.fn(async () => [lemmyCom("privacy")]);
      const getMultireddits = jest.fn(async () => []);
      SUBSCRIPTIONS_CACHE.write(
        subscriptionsCacheKey([redditUser.id, lemmyUser.id]),
        [lemmyCom("linux")],
        Date.now() - SWR_REVALIDATE_FLOOR_MS - 1,
      );
      const adapters = makeAdapters({
        lemmy: { account: lemmyUser, getSubscriptions },
        reddit: { account: redditUser, getSubscriptions, getMultireddits },
      });
      renderDrawer({ open: false, onSelectMulti: jest.fn() }, { adapters });
      expect(screen.queryByLabelText("All feed", hidden)).toBeNull();
      await act(async () => {
        jest.advanceTimersByTime(3000);
      });
      expect(screen.getByLabelText("All feed", hidden)).toBeTruthy();
      expect(
        screen.getByLabelText("linux on lemmy.world", hidden),
      ).toBeTruthy();
      expect(getSubscriptions).not.toHaveBeenCalled();
      expect(getMultireddits).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("an edge swipe right after launch pulls out a drawn panel", async () => {
    let motion!: DrawerMotion;
    function Host() {
      motion = useDrawerMotion(false, () => {});
      return <CommunityDrawer {...baseProps()} open={false} motion={motion} />;
    }
    renderWithAdapters(<Host />);
    expect(screen.queryByLabelText("All feed", hidden)).toBeNull();
    act(() => motion.onPull.current());
    expect(screen.getByLabelText("All feed", hidden)).toBeTruthy();
    await settle();
  });
});

describe("CommunityDrawer remounts (review-wave34 #2/#3)", () => {
  // rerender() keeps this wrapper (renderWithAdapters' provider would be lost).
  const adapters = makeAdapters();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <AdapterProvider
      adapters={adapters}
      initialSource="lemmy"
      initialScope="lemmy"
    >
      {children}
    </AdapterProvider>
  );
  const mount = (
    over: Partial<React.ComponentProps<typeof CommunityDrawer>>,
  ) => {
    const props = { ...baseProps(), ...over };
    const r = render(<CommunityDrawer {...props} />, { wrapper });
    return { props, ...r };
  };
  it("mounting the overlay drawer closed never dismisses the keyboard", async () => {
    const { Keyboard } = jest.requireActual("react-native");
    const dismiss = jest
      .spyOn(Keyboard, "dismiss")
      .mockImplementation(() => {});
    const { rerender, props } = mount({ open: false });
    expect(dismiss).not.toHaveBeenCalled();
    // A real open → closed transition still does.
    rerender(<CommunityDrawer {...props} open />);
    rerender(<CommunityDrawer {...props} open={false} />);
    expect(dismiss).toHaveBeenCalledTimes(1);
    dismiss.mockRestore();
    await settle();
  });

  it("closing the overlay drawer resets the jump field", async () => {
    const { rerender, props } = mount({ open: true });
    const input = screen.getByTestId("drawer-jump-input");
    await typeJump(input, "pri");
    expect(screen.getByTestId("drawer-jump-clear")).toBeTruthy();
    expect(screen.queryByLabelText("All feed")).toBeNull();
    const clear = hostInstance("drawer-jump-input").clear as jest.Mock;
    clear.mockClear();
    rerender(<CommunityDrawer {...props} open={false} />);
    // The native field is emptied through its ref, and the query with it.
    expect(clear).toHaveBeenCalledTimes(1);
    rerender(<CommunityDrawer {...props} open />);
    expect(screen.queryByTestId("drawer-jump-clear")).toBeNull();
    expect(screen.getByLabelText("All feed")).toBeTruthy();
    await settle();
  });

  it("the title tap focuses the jump field once the panel is in", async () => {
    jest.useFakeTimers();
    try {
      // Opened once (the panel mounts its content lazily), then closed.
      const { rerender, props } = mount({ open: true });
      // (The mock's spies are shared by every instance.)
      const focus = hostInstance("drawer-jump-input").focus as jest.Mock;
      rerender(<CommunityDrawer {...props} open={false} />);
      focus.mockClear();
      rerender(<CommunityDrawer {...props} open focusSearch />);
      act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
    await settle();
  });

  it("a remounted sidebar doesn't refocus search for an old title-tap nonce", async () => {
    const focusOf = () => {
      let n: any = screen.getByTestId("drawer-jump-input");
      while (n && !n.instance?.focus) n = n.parent;
      return n.instance.focus as jest.Mock;
    };
    // The TextInput mock's focus spy is shared: drop earlier tests' calls.
    jest.clearAllMocks();
    const { rerender, props } = mount({
      variant: "sidebar",
      open: false,
      focusSearchNonce: 3,
    });
    expect(focusOf()).not.toHaveBeenCalled();
    // A new title tap does focus it.
    rerender(
      <CommunityDrawer {...props} variant="sidebar" focusSearchNonce={4} />,
    );
    expect(focusOf()).toHaveBeenCalledTimes(1);
    await settle();
  });
});

describe("CommunityDrawer variant=sidebar (I17)", () => {
  it("renders as a plain, non-modal column with no scrim, edge or close button", async () => {
    renderDrawer({ variant: "sidebar", open: false, width: 264 });
    const panel = screen.getByTestId("community-drawer");
    expect(panel.props.accessibilityViewIsModal).toBeFalsy();
    expect(panel.props.accessibilityElementsHidden).toBeFalsy();
    expect(StyleSheet.flatten(panel.props.style).width).toBe(264);
    expect(screen.queryByTestId("drawer-scrim")).toBeNull();
    expect(screen.queryByTestId("drawer-edge")).toBeNull();
    expect(screen.queryByTestId("drawer-close")).toBeNull();
    // Live although `open` is false: the rows are there.
    expect(screen.getByLabelText("All feed")).toBeTruthy();
    await settle();
  });

  it("selecting a row never asks to close (close is a no-op)", async () => {
    const { props } = renderDrawer({ variant: "sidebar", open: false });
    fireEvent.press(screen.getByLabelText("All feed"));
    expect(props.onSelectScope).toHaveBeenCalledWith("all");
    fireEvent.press(screen.getByLabelText("Privacy group"));
    expect(props.onSelectGroup).toHaveBeenCalledWith(groups[0]);
    expect(props.onOpenChange).not.toHaveBeenCalled();
    await settle();
  });

  it("shows the pins of a restored backup without being touched", async () => {
    renderDrawer({ variant: "sidebar", open: false });
    await settle();
    expect(screen.queryByText("Pinned")).toBeNull();
    const pin = {
      id: "reddit:www.reddit.com:community:woodworking",
      source: "reddit" as const,
      instance: "www.reddit.com",
      name: "woodworking",
      handle: "r/woodworking",
      count: 0,
      lastTs: 1,
    };
    await act(() => replaceFavorites({ pinned: [pin], hidden: [] }));
    expect(await screen.findByText("Pinned")).toBeTruthy();
    await settle();
  });

  it("keeps its jump query across selections", async () => {
    renderDrawer({ variant: "sidebar", open: false });
    await typeJump(screen.getByTestId("drawer-jump-input"), "pri");
    const clear = hostInstance("drawer-jump-input").clear as jest.Mock;
    clear.mockClear();
    fireEvent.press(screen.getByLabelText("Privacy group"));
    expect(screen.getByTestId("drawer-jump-input")).toHaveDisplayValue("pri");
    expect(screen.getByTestId("drawer-jump-clear")).toBeTruthy();
    expect(clear).not.toHaveBeenCalled();
    await settle();
  });
});

describe("CommunityDrawer: your active communities", () => {
  afterEach(() => __resetHistoryAffinity());

  /** Learn a history where community i has `posts[i]` of your posts. */
  async function learn(posts: Record<string, number>) {
    const items: Post[] = [];
    for (const [name, n] of Object.entries(posts))
      for (let i = 0; i < n; i++)
        items.push({
          title: "t",
          community: {
            id: `lemmy:lemmy.world:community:${name}`,
            name,
            handle: name,
          },
          createdAt: Date.now(),
          isNSFW: false,
        } as unknown as Post);
    await refreshAccountHistory(
      {
        source: "lemmy",
        instance: "lemmy.world",
        account: lemmyUser,
        getUserContent: async () => ({ items }),
      } as unknown as SourceAdapter,
      Date.now(),
    );
  }

  const many = () =>
    Array.from({ length: 35 }, (_, i) =>
      lemmyCom(`${String.fromCharCode(97 + (i % 26))}comm${i}`),
    );

  it("lists subscriptions you're most active in above A–Z, after Frequent's picks", async () => {
    // Nine communities you post in; Frequent (5) takes the top five.
    await learn({
      acomm0: 20,
      bcomm1: 19,
      ccomm2: 18,
      dcomm3: 17,
      ecomm4: 16,
      fcomm5: 15,
      gcomm6: 14,
      hcomm7: 13,
      notsubscribed: 12,
    });
    const { props } = renderDrawer({}, { adapters: signedInLemmy(many()) });
    expect(await screen.findByText("Your active communities")).toBeTruthy();
    const active = screen
      .getAllByLabelText(/, active here$/)
      .map((n) => n.props.accessibilityLabel);
    expect(active).toEqual([
      "fcomm5 on lemmy.world, active here",
      "gcomm6 on lemmy.world, active here",
      "hcomm7 on lemmy.world, active here",
    ]);
    // Frequent learned the top five (no visits yet).
    expect(screen.getAllByLabelText("acomm0 on lemmy.world").length).toBe(2);
    // A–Z stays intact: the scrubber and every subscription remain.
    expect(screen.getByTestId("drawer-scrubber")).toBeTruthy();
    expect(screen.getByText("Communities (35)")).toBeTruthy();
    fireEvent.press(
      screen.getByTestId("drawer-active-lemmy:lemmy.world:community:gcomm6"),
    );
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ id: "lemmy:lemmy.world:community:gcomm6" }),
    );
  });

  it("shows nothing extra without learned history", async () => {
    renderDrawer({}, { adapters: signedInLemmy(many()) });
    await screen.findByTestId("drawer-scrubber");
    expect(screen.queryByText("Your active communities")).toBeNull();
  });

  it("stays out of a short subscription list", async () => {
    await learn({ linux: 5 });
    renderDrawer(
      {},
      { adapters: signedInLemmy([lemmyCom("linux"), lemmyCom("privacy")]) },
    );
    await screen.findByLabelText("privacy on lemmy.world");
    expect(screen.queryByText("Your active communities")).toBeNull();
  });
});

import React from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react-native";
import { CommunityPicker } from "../components/CommunityPicker";
import { ToastProvider } from "../components/Toast";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { AccountManager } from "../../app/AccountManager";
import { onSubscriptionChanged } from "../../app/subscriptionEvents";
import {
  makeAdapters,
  makeMockAdapter,
  renderWithAdapters,
  settle,
} from "./testUtils";
import { mapRedditCommunity } from "../../sources/reddit/mappers/community";
import { mapLemmyCommunity } from "../../sources/lemmy/mappers";
import { buildId } from "../../core/ids";

const redditUser = {
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "me",
  }),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "me",
  isGuest: false,
};

const redditCommunity = mapRedditCommunity({
  kind: "t5",
  data: {
    name: "t5_x",
    display_name: "aww",
    title: "Aww",
    subscribers: 100,
    over18: false,
  },
});
const lemmyCommunity = mapLemmyCommunity(
  {
    community: {
      id: 7,
      name: "technology",
      title: "Tech",
      local: true,
      actor_id: "https://lemmy.world/c/technology",
    },
    counts: { subscribers: 50 },
  },
  "lemmy.world",
);

describe("CommunityPicker", () => {
  it("searches both sources in 'all' scope and selects a community", async () => {
    const adapters = makeAdapters({
      reddit: { searchCommunities: async () => ({ items: [redditCommunity] }) },
      lemmy: { searchCommunities: async () => ({ items: [lemmyCommunity] }) },
    });
    const onSelect = jest.fn();
    renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="all"
        onSelect={onSelect}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );

    fireEvent.changeText(screen.getByLabelText("Search communities"), "tech");

    // Debounced search resolves results from both sources.
    expect(await screen.findByText("r/aww")).toBeTruthy();
    expect(screen.getByText("technology")).toBeTruthy();

    fireEvent.press(screen.getByText("r/aww"));
    expect(onSelect).toHaveBeenCalledWith(redditCommunity);
  });

  it("offers a Default feed shortcut that clears the selection", async () => {
    const adapters = makeAdapters();
    const onSelect = jest.fn();
    renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="lemmy"
        mode="feed"
        current={lemmyCommunity}
        onSelect={onSelect}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );
    fireEvent.press(screen.getByText("Default feed"));
    expect(onSelect).toHaveBeenCalledWith(null);
    await settle();
  });

  it("only searches the active source when scoped to one", async () => {
    const redditSearch = jest.fn(async () => ({ items: [redditCommunity] }));
    const lemmySearch = jest.fn(async () => ({ items: [lemmyCommunity] }));
    const adapters = makeAdapters({
      reddit: { searchCommunities: redditSearch },
      lemmy: { searchCommunities: lemmySearch },
    });
    renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="reddit"
        onSelect={() => {}}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );
    fireEvent.changeText(screen.getByLabelText("Search communities"), "aww");
    await waitFor(() => expect(redditSearch).toHaveBeenCalled());
    expect(lemmySearch).not.toHaveBeenCalled();
  });

  it("lists the signed-in user's subscriptions and offers a Subscribed feed", async () => {
    const adapters = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: async () => [redditCommunity],
      },
    });
    const onSelect = jest.fn();
    renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="reddit"
        mode="feed"
        onSelect={onSelect}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );
    expect(await screen.findByText("r/aww")).toBeTruthy(); // sidebar list
    expect(screen.getByText("Your communities")).toBeTruthy();
    fireEvent.press(screen.getByText("Subscribed"));
    expect(onSelect).toHaveBeenCalledWith("subscribed");
  });

  it("paints subscriptions instantly from cache on a second open", async () => {
    const adapters = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: async () => [redditCommunity],
      },
    });
    const first = renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="reddit"
        onSelect={() => {}}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );
    await screen.findByText("r/aww"); // cold: network load, then cache write
    first.unmount();

    // Re-open with a getSubscriptions that never resolves: the list must still
    // paint immediately from the SWR cache (the whole point of the fix).
    const stalled = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: () => new Promise<never>(() => {}),
      },
    });
    renderWithAdapters(
      <CommunityPicker
        adapters={stalled}
        scope="reddit"
        onSelect={() => {}}
        onClose={() => {}}
      />,
      { adapters: stalled },
    );
    expect(screen.getByText("r/aww")).toBeTruthy(); // synchronous, from cache
    await settle();
  });

  it("does not show the Subscribed feed when signed out", async () => {
    const adapters = makeAdapters();
    renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="reddit"
        mode="feed"
        onSelect={() => {}}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );
    expect(screen.queryByText("Subscribed")).toBeNull();
    await settle();
  });

  it("follow toggle calls setSubscription for the row's source", async () => {
    const setSubscription = jest.fn(async () => redditCommunity);
    const adapters = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: async () => [],
        setSubscription,
        searchCommunities: async () => ({ items: [redditCommunity] }),
      },
    });
    renderWithAdapters(
      <CommunityPicker
        adapters={adapters}
        scope="reddit"
        onSelect={() => {}}
        onClose={() => {}}
      />,
      { adapters: adapters },
    );
    fireEvent.changeText(screen.getByLabelText("Search communities"), "aww");
    fireEvent.press(await screen.findByLabelText("Follow r/aww"));
    await waitFor(() =>
      expect(setSubscription).toHaveBeenCalledWith(redditCommunity.id, true),
    );
  });

  it("keeps a fast typing burst: nothing is echoed back to the field", async () => {
    const searchCommunities = jest.fn(async () => ({
      items: [redditCommunity],
    }));
    const adapters = makeAdapters({ reddit: { searchCommunities } });
    renderWithAdapters(
      <CommunityPicker scope="reddit" onSelect={() => {}} onClose={() => {}} />,
      { adapters },
    );
    const input = screen.getByLabelText("Search communities");
    for (const text of ["a", "aw", "aww"]) fireEvent.changeText(input, text);
    expect(input.props.value).toBeUndefined();
    expect(await screen.findByText("r/aww")).toBeTruthy();
    expect(searchCommunities).toHaveBeenCalledTimes(1);
    expect(searchCommunities).toHaveBeenCalledWith("aww", expect.anything());
    fireEvent.press(screen.getByLabelText("Clear search"));
    expect(screen.queryByText("r/aww")).toBeNull();
    await settle();
  });

  it("says when a follow was refused", async () => {
    const adapters = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: async () => [],
        setSubscription: async () => {
          throw new Error("refused");
        },
        searchCommunities: async () => ({ items: [redditCommunity] }),
      },
    });
    renderWithAdapters(
      <ToastProvider>
        <CommunityPicker
          scope="reddit"
          onSelect={() => {}}
          onClose={() => {}}
        />
      </ToastProvider>,
      { adapters },
    );
    fireEvent.changeText(screen.getByLabelText("Search communities"), "aww");
    fireEvent.press(await screen.findByLabelText("Follow r/aww"));
    expect(await screen.findByText("Couldn't follow r/aww")).toBeTruthy();
    expect(screen.getByLabelText("Follow r/aww")).toBeTruthy();
  });

  it("is a plain chooser by default: no feed-only rows (D19)", async () => {
    const adapters = makeAdapters({
      reddit: { account: redditUser, getSubscriptions: async () => [] },
    });
    renderWithAdapters(
      <CommunityPicker scope="all" onSelect={() => {}} onClose={() => {}} />,
      { adapters },
    );
    expect(screen.getByText("Choose a community")).toBeTruthy();
    expect(screen.queryByText("Default feed")).toBeNull();
    expect(screen.queryByText("Subscribed")).toBeNull();
    await settle();
  });

  it("source tabs are local: they never change the global feed scope (D16)", async () => {
    const redditSearch = jest.fn(async () => ({ items: [redditCommunity] }));
    const lemmySearch = jest.fn(async () => ({ items: [lemmyCommunity] }));
    const adapters = makeAdapters({
      reddit: { searchCommunities: redditSearch },
      lemmy: { searchCommunities: lemmySearch },
    });
    const onChangeScope = jest.fn();
    let scopeSeen = "";
    function Probe() {
      scopeSeen = useAdapters().feedScope;
      return null;
    }
    renderWithAdapters(
      <>
        <Probe />
        <CommunityPicker
          scope="all"
          onChangeScope={onChangeScope}
          onSelect={() => {}}
          onClose={() => {}}
        />
      </>,
      { adapters, initialScope: "all" },
    );
    fireEvent.press(screen.getByLabelText("Search in: Lemmy"));
    fireEvent.changeText(screen.getByLabelText("Search communities"), "tech");
    await waitFor(() => expect(lemmySearch).toHaveBeenCalled());
    expect(redditSearch).not.toHaveBeenCalled();
    expect(onChangeScope).not.toHaveBeenCalled();
    expect(scopeSeen).toBe("all");
  });

  it("searches every Lemmy instance, not just the focused one (D17)", async () => {
    const worldSearch = jest.fn(async () => ({ items: [lemmyCommunity] }));
    const mlCommunity = mapLemmyCommunity(
      {
        community: {
          id: 9,
          name: "linux",
          title: "Linux",
          local: true,
          actor_id: "https://lemmy.ml/c/linux",
        },
        counts: { subscribers: 70 },
      },
      "lemmy.ml",
    );
    const mlSearch = jest.fn(async () => ({ items: [mlCommunity] }));
    const manager = AccountManager.fromAdapters({
      reddit: makeMockAdapter("reddit", {
        searchCommunities: async () => ({ items: [] }),
      }),
      lemmy: [
        makeMockAdapter("lemmy", { searchCommunities: worldSearch }),
        makeMockAdapter("lemmy", {
          instance: "lemmy.ml",
          searchCommunities: mlSearch,
        } as never),
      ],
    });
    render(
      <AdapterProvider manager={manager}>
        <CommunityPicker scope="lemmy" onSelect={() => {}} onClose={() => {}} />
      </AdapterProvider>,
    );
    fireEvent.changeText(screen.getByLabelText("Search communities"), "li");
    expect(await screen.findByText("linux")).toBeTruthy();
    expect(screen.getByText("technology")).toBeTruthy();
    expect(worldSearch).toHaveBeenCalled();
    expect(mlSearch).toHaveBeenCalled();
  });

  it("says when a search didn't get through, not that nothing was found", async () => {
    const down = async () => {
      throw new Error("refused");
    };
    const pick = (lemmy: () => Promise<{ items: never[] }>) =>
      renderWithAdapters(
        <CommunityPicker
          scope="all"
          initialQuery="linux"
          onSelect={() => {}}
          onClose={() => {}}
          toRead
        />,
        {
          adapters: makeAdapters({
            reddit: { searchCommunities: down },
            lemmy: { searchCommunities: lemmy },
            hn: { searchCommunities: async () => ({ items: [] }) },
          }),
        },
      );
    pick(down);
    expect(
      await screen.findByText(
        "Couldn't search communities. Check your connection.",
      ),
    ).toBeTruthy();
    screen.unmount();
    pick(async () => ({ items: [] }));
    expect(await screen.findByText("Couldn't search Reddit.")).toBeTruthy();
  });

  it("pre-fills the search from initialQuery (D21)", async () => {
    const redditSearch = jest.fn(async () => ({ items: [redditCommunity] }));
    const adapters = makeAdapters({
      reddit: { searchCommunities: redditSearch },
    });
    renderWithAdapters(
      <CommunityPicker
        scope="reddit"
        initialQuery="aww"
        onSelect={() => {}}
        onClose={() => {}}
      />,
      { adapters },
    );
    expect(screen.getByDisplayValue("aww")).toBeTruthy();
    expect(await screen.findByText("r/aww")).toBeTruthy();
    expect(redditSearch).toHaveBeenCalledWith("aww", expect.anything());
  });

  it("keeps your matching communities above remote results while typing (D23)", async () => {
    const adapters = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: async () => [redditCommunity],
        searchCommunities: () => new Promise<never>(() => {}),
      },
    });
    renderWithAdapters(
      <CommunityPicker scope="all" onSelect={() => {}} onClose={() => {}} />,
      { adapters },
    );
    await screen.findByText("r/aww");
    fireEvent.changeText(screen.getByLabelText("Search communities"), "aw");
    // Still listed (local match) while the remote search is pending.
    expect(screen.getByText("r/aww")).toBeTruthy();
    expect(screen.getByText("Your communities")).toBeTruthy();
  });

  it("broadcasts subscriptionChanged after a successful follow (D11)", async () => {
    const setSubscription = jest.fn(async () => redditCommunity);
    const adapters = makeAdapters({
      reddit: {
        account: redditUser,
        getSubscriptions: async () => [],
        setSubscription,
        searchCommunities: async () => ({ items: [redditCommunity] }),
      },
    });
    const heard = jest.fn();
    const off = onSubscriptionChanged(heard);
    renderWithAdapters(
      <CommunityPicker scope="reddit" onSelect={() => {}} onClose={() => {}} />,
      { adapters },
    );
    fireEvent.changeText(screen.getByLabelText("Search communities"), "aww");
    fireEvent.press(await screen.findByLabelText("Follow r/aww"));
    await waitFor(() =>
      expect(heard).toHaveBeenCalledWith(
        expect.objectContaining({
          communityId: redditCommunity.id,
          subscribed: true,
        }),
      ),
    );
    off();
  });
});

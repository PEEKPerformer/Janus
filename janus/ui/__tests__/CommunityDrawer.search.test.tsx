import React from "react";
import { Alert } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { CommunityDrawer, JUMP_SETTLE_MS } from "../components/CommunityDrawer";
import { COMMUNITY_ABOUT_CACHE } from "../../app/contentCaches";
import type { SourceAdapter } from "../../core/adapter";
import { NetworkError } from "../../core/errors";
import type { JanusId } from "../../core/ids";
import type { Community } from "../../core/model";
import { makeAdapters, renderWithAdapters } from "./testUtils";

/* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories can't use imports */
// The shared FlashList mock has no ref; this one records the scrolls.
const mockScrollToOffset = jest.fn();
jest.mock("@shopify/flash-list", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    FlashList: React.forwardRef(
      ({ data, renderItem, keyExtractor }: any, ref: any) => {
        React.useImperativeHandle(ref, () => ({
          scrollToOffset: mockScrollToOffset,
        }));
        return React.createElement(
          View,
          null,
          data.map((item: any, index: number) =>
            React.createElement(
              React.Fragment,
              { key: keyExtractor(item) },
              renderItem({ item, index }),
            ),
          ),
        );
      },
    ),
  };
});

const user = {
  id: "reddit:www.reddit.com:user:bob" as JanusId,
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "bob",
  isGuest: false,
};
const sub = (name: string) =>
  ({
    id: `reddit:www.reddit.com:community:${name}`,
    dedupKey: `t5_${name}`,
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
    subscription: "none",
  }) as unknown as Community;

type Search = () => Promise<{ items: Community[] }>;
function open(
  subs: Community[],
  search: Search = async () => ({ items: [] }),
  setSubscription: SourceAdapter["setSubscription"] = async () => subs[0],
  others: {
    searchCommunities?: Search;
    hn?: Partial<SourceAdapter>;
  } = {},
) {
  const props = {
    open: true,
    onOpenChange: jest.fn(),
    groups: [],
    currentMode: "subscribed" as const,
    hasActiveSelection: false,
    onSelectScope: jest.fn(),
    onSelectGroup: jest.fn(),
    onSelectCommunity: jest.fn(),
    onSelectFavorite: jest.fn(),
    onOpenSearchScreen: jest.fn(),
    onOpenUser: jest.fn(),
  };
  renderWithAdapters(<CommunityDrawer {...props} />, {
    adapters: makeAdapters({
      reddit: {
        account: user,
        getSubscriptions: async () => subs,
        searchCommunities: search,
        setSubscription,
      },
      lemmy: {
        searchCommunities:
          others.searchCommunities ?? (async () => ({ items: [] })),
      },
      hn: others.hn,
    }),
    initialScope: "all",
  });
  return props;
}
async function type(text: string) {
  fireEvent.changeText(screen.getByTestId("drawer-jump-input"), text);
  await act(() => new Promise<void>((r) => setTimeout(r, JUMP_SETTLE_MS + 10)));
}
/** Top-to-bottom order of the rows whose text is in `texts`. */
const order = (texts: string[]) =>
  screen
    .getAllByText(new RegExp(`^(${texts.join("|")})$`))
    .map((n) => [n.props.children].flat().join(""));

/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => {
  mockScrollToOffset.mockClear();
  COMMUNITY_ABOUT_CACHE.removeWhere(() => true);
});

describe("CommunityDrawer search", () => {
  it("a new query, and clearing it, start the list at the top", async () => {
    open([sub("linux"), sub("privacy")]);
    await screen.findByLabelText("r/privacy on reddit");
    expect(mockScrollToOffset).not.toHaveBeenCalled();
    await type("li");
    expect(mockScrollToOffset).toHaveBeenCalledWith({
      offset: 0,
      animated: false,
    });
    mockScrollToOffset.mockClear();
    fireEvent.press(screen.getByTestId("drawer-jump-clear"));
    expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
    await act(async () => {});
  });

  it("Return opens the exact name even when other rows match too", async () => {
    const props = open([sub("alinuxfan"), sub("linux"), sub("linux_gaming")]);
    await screen.findByLabelText("r/linux on reddit");
    await type("linux");
    fireEvent(screen.getByTestId("drawer-jump-input"), "submitEditing");
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ name: "linux" }),
    );
    await act(async () => {});
  });

  it("an address opens without being found by search first", async () => {
    const search = jest.fn(async () => ({ items: [] as Community[] }));
    const props = open([sub("AskReddit")], search);
    await screen.findByLabelText("r/AskReddit on reddit");
    const input = screen.getByTestId("drawer-jump-input");
    await type("r/pics");
    expect(screen.getByText("Go to r/pics")).toBeTruthy();
    fireEvent(input, "submitEditing");
    await act(async () => {});
    expect(props.onSelectFavorite).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "reddit:www.reddit.com:community:pics",
        source: "reddit",
        handle: "r/pics",
      }),
    );
    // One you follow is that row, however it's spelled.
    await type("r/askreddit");
    expect(screen.queryByTestId("jump-row")).toBeNull();
    fireEvent(input, "submitEditing");
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ name: "AskReddit" }),
    );
    // A person isn't a community search.
    search.mockClear();
    await type("u/spez");
    expect(screen.queryByText("Everywhere")).toBeNull();
    fireEvent.press(screen.getByText("Go to u/spez"));
    await act(async () => {});
    expect(props.onOpenUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "reddit:www.reddit.com:user:spez",
        source: "reddit",
        handle: "u/spez",
      }),
    );
    expect(search).not.toHaveBeenCalled();
  });

  it("offers the plain name when search didn't turn it up", async () => {
    open([sub("privacy")], async () => {
      throw new Error("refused");
    });
    await screen.findByLabelText("r/privacy on reddit");
    await type("obscuresub");
    expect(screen.queryByTestId("jump-row")).toBeNull();
    expect(await screen.findByText("Go to r/obscuresub")).toBeTruthy();
  });

  it("a search that didn't get through isn't 'no match', Hacker News on or not", async () => {
    const down = async () => {
      throw new NetworkError("offline");
    };
    const hn = { searchCommunities: async () => ({ items: [] }) };
    open([sub("privacy")], down, undefined, { searchCommunities: down, hn });
    await screen.findByLabelText("r/privacy on reddit");
    await type("linux");
    expect(
      await screen.findByText(
        "Couldn't search communities. Check your connection.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/No other communities match/)).toBeNull();
  });

  it("says which network couldn't be searched when the others found nothing", async () => {
    open([sub("privacy")], async () => {
      throw new Error("refused");
    });
    await screen.findByLabelText("r/privacy on reddit");
    await type("linux");
    expect(await screen.findByText("Couldn't search Reddit.")).toBeTruthy();
    expect(screen.queryByText(/No other communities match/)).toBeNull();
  });

  it("a result can be followed in place, and joins your communities", async () => {
    const setSubscription = jest.fn(async () => sub("linuxmint"));
    const props = open(
      [sub("privacy")],
      async () => ({ items: [sub("linuxmint")] }),
      setSubscription,
    );
    await screen.findByLabelText("r/privacy on reddit");
    await type("linux");
    fireEvent.press(await screen.findByLabelText("Follow r/linuxmint"));
    // Yours at once, before Reddit has answered.
    expect(screen.getByText("Your communities")).toBeTruthy();
    expect(screen.queryByLabelText("Follow r/linuxmint")).toBeNull();
    await act(async () => {});
    expect(setSubscription).toHaveBeenCalledWith(sub("linuxmint").id, true);
    // It opens as one you follow, not as the search result it was.
    fireEvent.press(screen.getByLabelText("r/linuxmint on reddit"));
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "linuxmint",
        subscription: "subscribed",
      }),
    );
  });

  it("one you follow that only the server matched is still listed", async () => {
    const props = open([sub("privacy")], async () => ({
      items: [sub("autos")],
    }));
    await screen.findByLabelText("r/privacy on reddit");
    await type("cars");
    fireEvent.press(await screen.findByLabelText("Follow r/autos"));
    await act(async () => {});
    // Its + goes, the row doesn't.
    expect(screen.queryByLabelText("Follow r/autos")).toBeNull();
    expect(screen.queryByText(/No other communities match/)).toBeNull();
    fireEvent.press(screen.getByLabelText("r/autos on reddit"));
    expect(props.onSelectCommunity).toHaveBeenCalledWith(
      expect.objectContaining({ name: "autos", subscription: "subscribed" }),
    );
  });

  it("one you just left can be followed again from the same results", async () => {
    const confirm = jest
      .spyOn(Alert, "alert")
      .mockImplementation((_t, _m, buttons) => buttons?.[1].onPress?.());
    const mint = { ...sub("linuxmint"), subscription: "subscribed" as const };
    open([sub("privacy"), mint], async () => ({ items: [mint] }));
    await screen.findByLabelText("r/linuxmint on reddit");
    await type("linux");
    await act(() => new Promise<void>((r) => setTimeout(r, 350)));
    expect(screen.queryByLabelText("Follow r/linuxmint")).toBeNull();
    fireEvent(
      screen.getByLabelText("r/linuxmint on reddit"),
      "accessibilityAction",
      { nativeEvent: { actionName: "unfollow" } },
    );
    await act(async () => {});
    expect(screen.getByLabelText("Follow r/linuxmint")).toBeTruthy();
    confirm.mockRestore();
  });

  it("a refused follow puts the result back", async () => {
    open(
      [sub("privacy")],
      async () => ({ items: [sub("linuxmint")] }),
      async () => {
        throw new Error("refused");
      },
    );
    await screen.findByLabelText("r/privacy on reddit");
    await type("linux");
    fireEvent.press(await screen.findByLabelText("Follow r/linuxmint"));
    await act(async () => {});
    expect(screen.getByLabelText("Follow r/linuxmint")).toBeTruthy();
    expect(screen.queryByText("Your communities")).toBeNull();
  });

  it("late remote results land below the Search posts row, not above it", async () => {
    let answer!: (v: { items: Community[] }) => void;
    open(
      [sub("linux")],
      () => new Promise((r) => (answer = r as typeof answer)),
    );
    await screen.findByLabelText("r/linux on reddit");
    await type("linu");
    const rows = ["linux", "Search posts for “linu”", "Everywhere"];
    expect(order(rows)).toEqual(rows);
    await act(() => new Promise<void>((r) => setTimeout(r, 350)));
    await act(async () => answer({ items: [sub("linuxmint")] }));
    expect(order([...rows, "linuxmint"])).toEqual([...rows, "linuxmint"]);
  });
});

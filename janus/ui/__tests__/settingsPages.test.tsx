import React from "react";
import { Alert, StyleSheet } from "react-native";
import * as SecureStore from "expo-secure-store";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { AdapterProvider } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { AccountManager } from "../../app/AccountManager";
import { noteBlocked } from "../../app/blockedUsers";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { makeAdapters, mockNavigation } from "./testUtils";
import { AccountsPage } from "../screens/settings/AccountsPage";
import { FiltersPage } from "../screens/settings/FiltersPage";
import { PrivacyPage } from "../screens/settings/PrivacyPage";
import { SensitivePage } from "../screens/settings/SensitivePage";
import { GesturesPage } from "../screens/settings/GesturesPage";
import { CommentsPage } from "../screens/settings/CommentsPage";
import {
  AppearancePage,
  PREVIEW_POST,
} from "../screens/settings/AppearancePage";
import { FeedPage } from "../screens/settings/FeedPage";
import { MediaPage } from "../screens/settings/MediaPage";
import { COMMENTS_CACHE } from "../../app/contentCaches";
import {
  clearOutbox,
  enqueueVote,
  setOutboxAccountResolver,
} from "../../app/outbox";
import { GroupsPage } from "../screens/settings/GroupsPage";
import {
  GroupDetailPage,
  communityToAddress,
  withMember,
} from "../screens/settings/GroupDetailPage";
import { SettingsPageScreen } from "../screens/settings/SettingsPageScreen";
import { buildId } from "../../core/ids";
import type { Community, Post } from "../../core/model";
import { hidePosts, isPostHidden } from "../../app/viewerPosts";
import type { SourceAdapter } from "../../core/adapter";
import {
  loadHistoryRanking,
  readAccountHistory,
  refreshAccountHistory,
} from "../../app/historyAffinity";

const nav = mockNavigation as any;

/** Latest settings seen by the provider, for assertions. */
let current: JanusSettings = DEFAULT_SETTINGS;
function Spy() {
  current = useSettings().settings;
  return null;
}

async function renderPage(
  ui: React.ReactElement,
  opts: { settings?: Partial<JanusSettings>; manager?: AccountManager } = {},
) {
  const manager = opts.manager ?? AccountManager.fromAdapters(makeAdapters());
  const r = render(
    <AdapterProvider manager={manager}>
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...opts.settings }}>
        <ToastProvider>
          <Spy />
          {ui}
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
  // Let AdapterProvider's async group load settle inside act.
  await act(async () => {});
  return r;
}

let alertSpy: jest.SpyInstance;
let promptSpy: jest.SpyInstance;
beforeEach(() => {
  mockNavigation.navigate.mockClear();
  mockNavigation.goBack.mockClear();
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  promptSpy = jest.spyOn(Alert, "prompt").mockImplementation(() => {});
});
afterEach(() => {
  alertSpy.mockRestore();
  promptSpy.mockRestore();
});

/** Run the callback the last Alert.prompt was given. */
async function answerPrompt(text: string) {
  const cb = promptSpy.mock.calls.at(-1)![2] as (v: string) => unknown;
  await act(async () => {
    await cb(text);
  });
}

/** Press the button labelled `text` in the last Alert.alert. */
async function pressAlertButton(text: string) {
  const buttons = alertSpy.mock.calls.at(-1)![2] as {
    text: string;
    onPress?: () => unknown;
  }[];
  await act(async () => {
    await buttons.find((b) => b.text === text)!.onPress?.();
  });
}

describe("SettingsPageScreen", () => {
  it("renders the page named by the route", async () => {
    await renderPage(
      <SettingsPageScreen
        navigation={nav}
        route={{ key: "k", name: "SettingsPage", params: { page: "comments" } }}
      />,
    );
    expect(screen.getByText("Comments")).toBeTruthy();
    expect(screen.getByLabelText("Default comment sort")).toBeTruthy();
  });

  it("gives every page stable ids: settings-page-<id> and its Back button", async () => {
    await renderPage(
      <SettingsPageScreen
        navigation={nav}
        route={{ key: "k", name: "SettingsPage", params: { page: "privacy" } }}
      />,
    );
    expect(screen.getByTestId("settings-page-privacy")).toBeTruthy();
    fireEvent.press(screen.getByTestId("settings-page-privacy-header-back"));
    expect(nav.goBack).toHaveBeenCalled();
  });

  it("keeps an explicit page testID (Accounts)", async () => {
    await renderPage(
      <SettingsPageScreen
        navigation={nav}
        route={{ key: "k", name: "SettingsPage", params: { page: "accounts" } }}
      />,
    );
    expect(screen.getByTestId("settings-accounts-page")).toBeTruthy();
    expect(
      screen.getByTestId("settings-accounts-page-header-back"),
    ).toBeTruthy();
    expect(screen.queryByTestId("settings-page-accounts")).toBeNull();
  });
});

describe("Settings search highlight", () => {
  it("tints the row the search hit names, then lets it fade", async () => {
    jest.useFakeTimers();
    try {
      await renderPage(
        <SettingsPageScreen
          navigation={nav}
          route={{
            key: "k",
            name: "SettingsPage",
            params: { page: "feed", highlight: "Hide read posts" },
          }}
        />,
      );
      const bg = () =>
        StyleSheet.flatten(
          screen.getByRole("switch", { name: "Hide read posts" }).props.style,
        ).backgroundColor;
      const other = () =>
        StyleSheet.flatten(
          screen.getByRole("switch", { name: "Collapse cross-posts" }).props
            .style,
        ).backgroundColor;
      expect(bg()).toMatch(/^rgba\(/);
      expect(other()).not.toMatch(/^rgba\(/);
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(bg()).toBe(other());
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Custom feeds list", () => {
  beforeEach(async () => {
    mockNavigation.push.mockClear();
    await SecureStore.setItemAsync(
      "janus.feedGroups.v1",
      JSON.stringify([{ id: "g1", name: "Privacy", members: [] }]),
    );
  });

  it("pushes a feed's detail page on top of the list (Back returns here)", async () => {
    await renderPage(<GroupsPage navigation={nav} />);
    await waitFor(() => expect(screen.getByTestId("group-g1")).toBeTruthy());
    fireEvent.press(screen.getByTestId("group-g1"));
    expect(mockNavigation.push).toHaveBeenLastCalledWith("SettingsPage", {
      page: "group",
      groupId: "g1",
    });
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
  });

  it("pushes the new feed's page after creating it", async () => {
    await renderPage(<GroupsPage navigation={nav} />);
    fireEvent.press(screen.getByTestId("new-group"));
    await answerPrompt("Linux");
    expect(mockNavigation.push).toHaveBeenLastCalledWith(
      "SettingsPage",
      expect.objectContaining({ page: "group" }),
    );
  });
});

describe("Accounts & Instances", () => {
  it("lists Reddit and every Lemmy instance in one place", async () => {
    await renderPage(<AccountsPage navigation={nav} />);
    expect(screen.getByLabelText("Add a Reddit account")).toBeTruthy();
    expect(screen.getByText("lemmy.world")).toBeTruthy();
    expect(
      screen.getByLabelText("lemmy.world, guest").props.accessibilityValue,
    ).toEqual({ text: "Guest" });
  });

  it("signing in keeps you in Settings (S8)", async () => {
    await renderPage(<AccountsPage navigation={nav} />);
    fireEvent.press(screen.getByLabelText("Add a Reddit account"));
    fireEvent.press(screen.getByLabelText("Add a Lemmy account"));
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });

  it("offers instance actions; the default instance can't be removed", async () => {
    await renderPage(<AccountsPage navigation={nav} />);
    fireEvent.press(screen.getByLabelText("lemmy.world, guest"));
    expect(screen.getByLabelText("Sign in")).toBeTruthy();
    const remove = screen.getByLabelText("Remove instance");
    expect(remove.props.accessibilityState.disabled).toBe(true);
  });

  it("turns Hacker News on and off, and into the All feed only when it's on", async () => {
    await renderPage(<AccountsPage navigation={nav} />);
    const row = () => screen.getByTestId("settings-hacker-news");
    const inAll = () => screen.getByTestId("settings-hacker-news-all");
    const checked = (r: { props: Record<string, any> }) =>
      r.props.accessibilityState?.checked;
    expect([checked(row()), checked(inAll())]).toEqual([true, false]);

    fireEvent.press(inAll());
    await waitFor(() => expect(current.hackerNewsInAll).toBe(true));
    fireEvent.press(row());
    await waitFor(() => expect(current.hackerNews).toBe(false));
    // The choice is kept for when it's back, but it does nothing now.
    expect(current.hackerNewsInAll).toBe(true);
    expect(checked(inAll())).toBe(false);
    expect(inAll().props.accessibilityState?.disabled).toBe(true);
  });

  it("signing out of Lemmy says what stays and what queued actions go", async () => {
    const alice = {
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "user",
        nativeId: "1",
      }),
      source: "lemmy" as const,
      instance: "lemmy.world",
      username: "alice",
      isGuest: false,
    };
    setOutboxAccountResolver(() => ({ id: alice.id, label: "alice" }));
    enqueueVote("lemmy:lemmy.world:post:1", 1 as never);
    const manager = AccountManager.fromAdapters(
      makeAdapters({ lemmy: { account: alice } }),
    );
    try {
      await renderPage(<AccountsPage navigation={nav} />, { manager });
      fireEvent.press(screen.getByLabelText("lemmy.world, signed in as alice"));
      fireEvent.press(screen.getByLabelText("Sign out alice"));
      const [title, body] = alertSpy.mock.calls.at(-1)!;
      expect(title).toBe("Sign out of alice@lemmy.world?");
      expect(body).toBe(
        "lemmy.world stays in your list, and you read it as a guest. 1 queued action for it will be discarded.",
      );
    } finally {
      setOutboxAccountResolver(null);
      clearOutbox();
    }
  });

  it("rejects an address that isn't a host without a request", async () => {
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as any;
    await renderPage(<AccountsPage navigation={nav} />);
    fireEvent.press(screen.getByLabelText("Add a Lemmy instance to browse"));
    await answerPrompt("hello world");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Couldn't add instance",
      expect.stringMatching(/isn't a server address/),
    );
  });

  it("validates a new instance against /api/v3/site with the Lemmy UA", async () => {
    const fetchSpy = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ site_view: { site: { name: "Beehaw" } } }),
    }));
    global.fetch = fetchSpy as any;
    const manager = AccountManager.fromAdapters(makeAdapters());
    const add = jest
      .spyOn(manager, "addBrowseInstance")
      .mockResolvedValue(undefined as any);
    await renderPage(<AccountsPage navigation={nav} />, { manager });
    fireEvent.press(screen.getByLabelText("Add a Lemmy instance to browse"));
    await answerPrompt("https://Beehaw.org/");
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://beehaw.org/api/v3/site",
      expect.objectContaining({
        headers: expect.objectContaining({
          "User-Agent": expect.not.stringContaining("CFNetwork"),
        }),
      }),
    );
    expect(add).toHaveBeenCalledWith("beehaw.org");
  });

  it("shows an error instead of saving an unreachable instance", async () => {
    global.fetch = jest.fn(async () => {
      throw new Error("offline");
    }) as any;
    const manager = AccountManager.fromAdapters(makeAdapters());
    const add = jest.spyOn(manager, "addBrowseInstance");
    await renderPage(<AccountsPage navigation={nav} />, { manager });
    fireEvent.press(screen.getByLabelText("Add a Lemmy instance to browse"));
    await answerPrompt("lemmy.example.org");
    expect(add).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Couldn't add instance",
      expect.stringMatching(/Couldn't reach lemmy.example.org/),
    );
  });
});

describe("Muted & Filtered", () => {
  const filters = {
    keywords: ["spoilers"],
    mutedCommunities: [
      "lemmy:lemmy.world:community:4521",
      "reddit:www.reddit.com:community:privacy",
    ],
    mutedUsers: ["lemmy:lemmy.world:user:99"],
    mutedLabels: { "lemmy:lemmy.world:community:4521": "asklemmy@lemmy.ml" },
    wholeWords: false,
  } as unknown as JanusSettings["filters"];

  it("names mutes by handle, never by numeric id (S2)", async () => {
    await renderPage(<FiltersPage navigation={nav} />, {
      settings: { filters },
    });
    expect(screen.getByText("asklemmy@lemmy.ml")).toBeTruthy();
    expect(screen.getByText("r/privacy")).toBeTruthy();
    expect(screen.getByText("User on lemmy.world")).toBeTruthy();
    expect(screen.queryByText(/4521/)).toBeNull();
  });

  it("unmutes, dropping the label too", async () => {
    await renderPage(<FiltersPage navigation={nav} />, {
      settings: { filters },
    });
    fireEvent.press(screen.getByLabelText("Unmute asklemmy@lemmy.ml"));
    expect(current.filters.mutedCommunities).toEqual([
      "reddit:www.reddit.com:community:privacy",
    ]);
    expect(current.filters.mutedLabels).toEqual({});
  });

  it("mutes a community picked from a list", async () => {
    const pics = {
      id: "reddit:www.reddit.com:community:pics",
      source: "reddit",
      instance: "www.reddit.com",
      name: "pics",
      handle: "r/pics",
    } as unknown as Community;
    const manager = AccountManager.fromAdapters(
      makeAdapters({
        reddit: {
          account: {
            id: "reddit:www.reddit.com:user:me" as never,
            source: "reddit",
            instance: "www.reddit.com",
            username: "me",
            isGuest: false,
          },
          getSubscriptions: async () => [pics],
        },
      }),
    );
    await renderPage(<FiltersPage navigation={nav} />, { manager });
    fireEvent.press(screen.getByLabelText("Mute a community…"));
    fireEvent.press(await screen.findByText("r/pics"));
    await act(async () => {});
    expect(current.filters.mutedCommunities).toEqual([pics.id]);
    expect(current.filters.mutedLabels).toEqual({ [pics.id]: "r/pics" });
    expect(screen.queryByText("Mute a community")).toBeNull();
  });

  it("lists who you blocked from Janus, with a way back", async () => {
    const account = {
      id: "lemmy:lemmy.world:user:7" as never,
      source: "lemmy" as const,
      instance: "lemmy.world",
      username: "me",
      isGuest: false,
    };
    const blockUser = jest.fn(async () => {});
    const manager = AccountManager.fromAdapters(
      makeAdapters({ lemmy: { account, blockUser } }),
    );
    const rude = { id: "lemmy:lemmy.world:user:66", handle: "rude@lemmy.ml" };
    noteBlocked(account.id, rude, true);
    await renderPage(<FiltersPage navigation={nav} />, { manager });
    expect(screen.getByText("Blocked by me@lemmy.world")).toBeTruthy();
    await act(async () =>
      fireEvent.press(screen.getByLabelText("Unblock rude@lemmy.ml")),
    );
    expect(blockUser).toHaveBeenCalledWith(rude.id, false);
    expect(screen.queryByText("Blocked by me@lemmy.world")).toBeNull();
    expect(screen.getByText("Unblocked rude@lemmy.ml")).toBeTruthy();
  });

  it("adds keywords inline, ignoring case-duplicates", async () => {
    await renderPage(<FiltersPage navigation={nav} />, {
      settings: { filters },
    });
    const input = screen.getByLabelText("Add a keyword filter");
    fireEvent.changeText(input, "  Art ");
    fireEvent(input, "submitEditing");
    expect(current.filters.keywords).toEqual(["spoilers", "Art"]);
    fireEvent.changeText(input, "SPOILERS");
    fireEvent(input, "submitEditing");
    expect(current.filters.keywords).toEqual(["spoilers", "Art"]);
    fireEvent.press(screen.getByLabelText("Remove keyword spoilers"));
    expect(current.filters.keywords).toEqual(["Art"]);
  });

  it("keeps a fast keyword burst: uncontrolled field, cleared through its ref", async () => {
    await renderPage(<FiltersPage navigation={nav} />, {
      settings: { filters },
    });
    const input = screen.getByTestId("keyword-input");
    // No `value` echoed back to the native field (it lost a burst's tail).
    expect(input.props.value).toBeUndefined();
    for (const v of [
      "l",
      "li",
      "lin",
      "linu",
      "linux",
      "linuxg",
      "linuxgaming",
    ])
      fireEvent.changeText(input, v);
    expect(input.props.value).toBeUndefined();
    expect(input).toHaveDisplayValue("linuxgaming");
    expect(screen.getByTestId("keyword-add").props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: false }),
    );
    let host: any = input;
    while (host && !host.instance?.clear) host = host.parent;
    const clear = host.instance.clear as jest.Mock;
    clear.mockClear();
    fireEvent.press(screen.getByTestId("keyword-add"));
    expect(current.filters.keywords).toEqual(["spoilers", "linuxgaming"]);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("toggles whole-word matching", async () => {
    await renderPage(<FiltersPage navigation={nav} />, {
      settings: { filters },
    });
    fireEvent.press(
      screen.getByRole("switch", { name: "Match whole words only" }),
    );
    expect(current.filters.wholeWords).toBe(true);
  });
});

describe("Privacy & Data", () => {
  it("asks before allowing archive lookups, with accurate copy (S7)", async () => {
    await renderPage(<PrivacyPage navigation={nav} />);
    const row = screen.getByLabelText("Archive lookups");
    expect(row.props.accessibilityValue).toEqual({ text: "Ask first" });
    fireEvent.press(row);
    fireEvent.press(screen.getByLabelText("Allowed"));
    const [title, body] = alertSpy.mock.calls.at(-1)!;
    expect(title).toMatch(/archive lookups/i);
    expect(body).toMatch(/Nothing is sent until you tap/);
    expect(current.archiveRecovery).toBe(false);
    await pressAlertButton("Allow");
    expect(current.archiveRecovery).toBe(true);
  });

  it("opens history and stats", async () => {
    await renderPage(<PrivacyPage navigation={nav} />);
    fireEvent.press(screen.getByLabelText("Browsing history"));
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("History");
    fireEvent.press(screen.getByLabelText("Your Janus"));
    expect(mockNavigation.navigate).toHaveBeenLastCalledWith("Stats");
  });
});

describe("Privacy & Data: storage", () => {
  it("clears cached browsing data, with its size, after asking", async () => {
    COMMENTS_CACHE.write("lemmy:lemmy:1:Hot", { items: [] }, Date.now());
    await renderPage(<PrivacyPage navigation={nav} />);
    const row = screen.getByTestId("clear-browsing");
    expect(row.props.accessibilityValue.text).toMatch(/^~/);
    fireEvent.press(row);
    expect(COMMENTS_CACHE.keys()).toContain("lemmy:lemmy:1:Hot");
    await pressAlertButton("Clear");
    expect(COMMENTS_CACHE.keys()).not.toContain("lemmy:lemmy:1:Hot");
    expect(screen.getByText("Cached browsing data cleared")).toBeTruthy();
  });
});

describe("Media & Links", () => {
  it("keeps both link options in place, greying the one that doesn't apply", async () => {
    await renderPage(<MediaPage navigation={nav} />);
    const reader = () =>
      screen.getByRole("switch", { name: "Reader mode" }).props
        .accessibilityState.disabled;
    const browser = () =>
      screen.getByRole("button", { name: "Browser app" }).props
        .accessibilityState.disabled;
    expect([!!reader(), !!browser()]).toEqual([false, true]);
    fireEvent.press(screen.getByLabelText("Open links in: Browser"));
    expect([!!reader(), !!browser()]).toEqual([true, false]);
  });
});

describe("Privacy & Data: learned history for Frequent", () => {
  const me = {
    id: "reddit:www.reddit.com:user:me",
    source: "reddit" as const,
    instance: "www.reddit.com",
    username: "me",
    isGuest: false,
  };

  it("explains it in a footer and toggles 'Use my post history for Frequent'", async () => {
    await renderPage(<PrivacyPage navigation={nav} />);
    expect(
      screen.getByText(
        "Frequent also learns from your own posts, comments and votes on this device.",
      ),
    ).toBeTruthy();
    const toggle = screen.getByRole("switch", {
      name: "Use my post history for Frequent",
    });
    expect(current.historyFrequent).toBe(true);
    await act(async () => {
      fireEvent.press(toggle);
    });
    expect(current.historyFrequent).toBe(false);
  });

  it("'Clear learned history' confirms, then forgets it until the weekly refresh", async () => {
    const items = [
      {
        title: "mine",
        community: {
          id: "reddit:www.reddit.com:community:rust",
          name: "rust",
          handle: "r/rust",
        },
        createdAt: Date.now(),
        isNSFW: false,
      } as unknown as Post,
    ];
    const reddit = {
      ...makeAdapters().reddit,
      account: me,
      getUserContent: async () => ({ items }),
    } as unknown as SourceAdapter;
    await refreshAccountHistory(reddit, Date.now());
    expect(loadHistoryRanking(Date.now())).toHaveLength(1);
    await renderPage(<PrivacyPage navigation={nav} />, {
      manager: AccountManager.fromAdapters({
        reddit,
        lemmy: makeAdapters().lemmy,
      }),
    });
    fireEvent.press(screen.getByTestId("clear-learned-history"));
    expect(alertSpy.mock.calls.at(-1)![0]).toBe("Clear learned history?");
    expect(loadHistoryRanking(Date.now())).toHaveLength(1);
    await pressAlertButton("Clear");
    expect(loadHistoryRanking(Date.now())).toEqual([]);
    // Kept as an empty, freshly dated record: not relearned right away.
    expect(readAccountHistory(me.id)?.communities).toEqual([]);
  });
});

describe("Sensitive Content", () => {
  it("settles blur/reveal while NSFW is hidden (S21)", async () => {
    await renderPage(<SensitivePage navigation={nav} />, {
      settings: { hideNsfw: true, blurNsfw: false, revealNsfwInReel: true },
    });
    const blur = screen.getByRole("switch", { name: "Blur NSFW" });
    // Shown as they act: what still turns up is blurred, tap by tap.
    expect(blur.props.accessibilityState).toMatchObject({
      disabled: true,
      checked: true,
    });
    expect(
      screen.getByRole("switch", { name: "Reveal NSFW in gallery" }).props
        .accessibilityState,
    ).toMatchObject({ disabled: true, checked: false });
    expect(screen.getByText(/it's blurred until you tap it/)).toBeTruthy();
  });
});

describe("Comments", () => {
  it("can have threads start with their replies folded", async () => {
    await renderPage(<CommentsPage navigation={nav} />);
    const row = screen.getByRole("switch", {
      name: "Start with replies folded",
    });
    expect(row.props.accessibilityState).toMatchObject({ checked: false });
    fireEvent.press(row);
    expect(current.startRepliesFolded).toBe(true);
  });

  it("moves or hides the jump button", async () => {
    await renderPage(<CommentsPage navigation={nav} />);
    fireEvent.press(screen.getByLabelText("Jump button"));
    fireEvent.press(screen.getByLabelText("Left"));
    expect(current.jumpButton).toBe("left");
    fireEvent.press(screen.getByLabelText("Jump button"));
    fireEvent.press(screen.getByLabelText("Hidden"));
    expect(current.jumpButton).toBe("hidden");
  });
});

describe("Gestures", () => {
  it("remaps a slot from a picker and resets to defaults", async () => {
    await renderPage(<GesturesPage navigation={nav} />);
    expect(
      screen.getByLabelText("Reset to defaults").props.accessibilityState
        .disabled,
    ).toBe(true);
    fireEvent.press(screen.getByLabelText("Long left swipe"));
    fireEvent.press(screen.getByLabelText("Downvote"));
    expect(current.swipe.leftLong).toBe("downvote");
    fireEvent.press(screen.getByLabelText("Reset to defaults"));
    expect(current.swipe.leftLong).toBe("none");
    expect(screen.getByText(/Posts in feeds/)).toBeTruthy();
    // T27: comments have their own slots, which can also reply/collapse.
    fireEvent.press(screen.getByLabelText("Short left swipe on comments"));
    fireEvent.press(screen.getByLabelText(/^Fold thread/));
    expect(current.commentSwipe.leftShort).toBe("collapseThread");
  });
});

describe("Appearance", () => {
  it("picks a named accent and rejects an invalid custom hex (S14)", async () => {
    await renderPage(<AppearancePage navigation={nav} />);
    expect(screen.getByLabelText(/^Preview: compact layout/)).toBeTruthy();
    // The preview is the real feed card, fed sample data.
    expect(screen.getByText(PREVIEW_POST.title)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Gold"));
    expect(current.themeAccent).toBe("#e1a100");
    expect(screen.getByLabelText("Gold").props.accessibilityState.checked).toBe(
      true,
    );
    fireEvent.press(screen.getByLabelText("Custom accent color"));
    await answerPrompt("not-a-colour");
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Not a color",
      expect.any(String),
    );
    expect(current.themeAccent).toBe("#e1a100");
  });

  it("offers True black in light mode too, for when it's dark", async () => {
    await renderPage(<AppearancePage navigation={nav} />, {
      settings: { appearance: "light" },
    });
    expect(screen.getByText(/when Janus is dark/)).toBeTruthy();
    fireEvent.press(screen.getByRole("switch", { name: "True black" }));
    expect(current.oledBlack).toBe(true);
  });

  it("steps text size through the seven stops and sets the feed view", async () => {
    await renderPage(<AppearancePage navigation={nav} />);
    fireEvent.press(screen.getByLabelText("Increase Text size"));
    expect(current.fontScale).toBe(1.1);
    fireEvent.press(screen.getByLabelText("Default feed view: Gallery"));
    expect(current.defaultFeedView).toBe("gallery");
    // Home stops following what its own menu said earlier.
    expect(current.homeFeedView).toBeNull();
    // Split view is iPad-only (S21).
    expect(screen.queryByText("Split view")).toBeNull();
  });
});

describe("Appearance: title lines", () => {
  it("+ adds a line to the preview in Compact too, past two", async () => {
    await renderPage(<AppearancePage navigation={nav} />, {
      settings: { postLayout: "compact", titleMaxLines: 2 },
    });
    const lines = () =>
      screen.getByTestId("post-card-title", { includeHiddenElements: true })
        .props.numberOfLines;
    expect(lines()).toBe(2);
    fireEvent.press(screen.getByLabelText("Increase Title lines"));
    fireEvent.press(screen.getByLabelText("Increase Title lines"));
    expect(current.titleMaxLines).toBe(4);
    expect(lines()).toBe(4);
    expect(
      screen.getByLabelText("Preview: compact layout, 4 title lines"),
    ).toBeTruthy();
  });
});

describe("Feed", () => {
  it("explains Start on: Subscribed to a guest", async () => {
    await renderPage(<FeedPage navigation={nav} />);
    expect(
      screen.getByText(/browsing as a guest, so this opens All/),
    ).toBeTruthy();
  });

  it("Mark read as you scroll is off until you turn it on", async () => {
    await renderPage(<FeedPage navigation={nav} />);
    const row = screen.getByRole("switch", { name: "Mark read as you scroll" });
    expect(current.markReadOnScroll).toBe(false);
    fireEvent.press(row);
    expect(current.markReadOnScroll).toBe(true);
  });

  it("brings hidden posts back", async () => {
    hidePosts(["lemmy:lemmy.world:post:1"]);
    await renderPage(<FeedPage navigation={nav} />);
    const row = screen.getByTestId("clear-hidden");
    fireEvent.press(row);
    expect(isPostHidden("lemmy:lemmy.world:post:1")).toBe(false);
    expect(
      screen.getByTestId("clear-hidden").props.accessibilityState.disabled,
    ).toBe(true);
  });

  it("says when each default takes effect (S5)", async () => {
    await renderPage(<FeedPage navigation={nav} />);
    expect(screen.getByLabelText("Start on")).toBeTruthy();
    expect(
      screen.getByText(
        /Default sort and Default Top range apply to the next feed you open/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/Start on take effect the next time Janus launches/),
    ).toBeTruthy();
  });
});

describe("Group detail (S19)", () => {
  const group = {
    id: "g1",
    name: "Privacy",
    members: [{ source: "reddit", name: "privacy" }],
  };

  beforeEach(async () => {
    await SecureStore.setItemAsync(
      "janus.feedGroups.v1",
      JSON.stringify([group]),
    );
  });

  it("refuses to add a member twice", async () => {
    await renderPage(<GroupDetailPage navigation={nav} groupId="g1" />);
    await waitFor(() => expect(screen.getByText("r/privacy")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("Add by address…"));
    await answerPrompt("r/Privacy");
    const stored = JSON.parse(
      (await SecureStore.getItemAsync("janus.feedGroups.v1"))!,
    );
    expect(stored[0].members).toHaveLength(1);
  });

  it("adds a typed address and removes a member", async () => {
    await renderPage(<GroupDetailPage navigation={nav} groupId="g1" />);
    await waitFor(() => expect(screen.getByText("r/privacy")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("Add by address…"));
    await answerPrompt("privacy@lemmy.ml");
    await waitFor(() =>
      expect(screen.getByText("privacy@lemmy.ml")).toBeTruthy(),
    );
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Remove r/privacy from Privacy"));
    });
    await waitFor(() =>
      expect(screen.queryByText("r/privacy")).not.toBeOnTheScreen(),
    );
  });

  it("undoes a removal from the toast", async () => {
    await renderPage(<GroupDetailPage navigation={nav} groupId="g1" />);
    await waitFor(() => expect(screen.getByText("r/privacy")).toBeTruthy());
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Remove r/privacy from Privacy"));
    });
    await waitFor(() =>
      expect(screen.queryByText("r/privacy")).not.toBeOnTheScreen(),
    );
    await act(async () => {
      fireEvent.press(screen.getByText("Undo"));
    });
    await waitFor(() => expect(screen.getByText("r/privacy")).toBeTruthy());
  });

  it("the picker stays open: several can be added, and a second tap takes one out", async () => {
    const sub = (name: string) =>
      ({
        id: `reddit:www.reddit.com:community:${name}`,
        dedupKey: name,
        source: "reddit",
        instance: "www.reddit.com",
        name,
        handle: `r/${name}`,
        subscriberCount: 1,
      }) as unknown as Community;
    const manager = AccountManager.fromAdapters(
      makeAdapters({
        reddit: {
          searchCommunities: async () => ({
            items: [sub("privacy"), sub("pics"), sub("piano")],
          }),
        },
        lemmy: { searchCommunities: async () => ({ items: [] }) },
      }),
    );
    await renderPage(<GroupDetailPage navigation={nav} groupId="g1" />, {
      manager,
    });
    fireEvent.press(await screen.findByLabelText("Add a community to Privacy"));
    fireEvent.changeText(screen.getByLabelText("Search communities"), "pi");
    // What's already in the feed says so.
    expect(await screen.findByLabelText("r/privacy, added")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("r/pics, not added"));
    fireEvent.press(screen.getByLabelText("r/piano, not added"));
    expect(await screen.findByLabelText("r/pics, added")).toBeTruthy();
    fireEvent.press(await screen.findByLabelText("r/piano, added"));
    expect(await screen.findByLabelText("r/piano, not added")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Search communities")).toBeNull();
    const stored = JSON.parse(
      (await SecureStore.getItemAsync("janus.feedGroups.v1"))!,
    );
    expect(stored[0].members.map((m: { name: string }) => m.name)).toEqual([
      "privacy",
      "pics",
    ]);
  });

  it("explains a missing group instead of crashing", async () => {
    await renderPage(<GroupDetailPage navigation={nav} groupId="nope" />);
    expect(screen.getByText("This custom feed no longer exists")).toBeTruthy();
  });
});

describe("group member helpers", () => {
  it("maps picked communities to their home address", async () => {
    const lemmyRemote = {
      source: "lemmy",
      instance: "lemmy.world",
      name: "asklemmy",
      handle: "asklemmy@lemmy.ml",
    } as Community;
    expect(communityToAddress(lemmyRemote)).toEqual({
      source: "lemmy",
      name: "asklemmy",
      instance: "lemmy.ml",
    });
    const lemmyLocal = { ...lemmyRemote, handle: "asklemmy" } as Community;
    expect(communityToAddress(lemmyLocal).instance).toBe("lemmy.world");
    const reddit = {
      source: "reddit",
      instance: "www.reddit.com",
      name: "privacy",
      handle: "r/privacy",
    } as Community;
    expect(communityToAddress(reddit)).toEqual({
      source: "reddit",
      name: "privacy",
    });
  });

  it("dedupes members case-insensitively", async () => {
    const m = [{ source: "reddit" as const, name: "privacy" }];
    expect(withMember(m, { source: "reddit", name: "Privacy" })).toBeNull();
    expect(withMember(m, { source: "reddit", name: "linux" })).toHaveLength(2);
  });
});

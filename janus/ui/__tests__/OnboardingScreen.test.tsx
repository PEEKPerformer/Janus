import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { AdapterProvider, useAdapters } from "../AdapterContext";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { ToastProvider } from "../components/Toast";
import { OnboardingScreen } from "../screens/onboarding/OnboardingScreen";
import { AccountManager } from "../../app/AccountManager";
import {
  __resetFirstRunForTests,
  getFirstRun,
  initFirstRun,
  resetFirstRun,
  updateFirstRun,
  type FirstRunChoices,
  type OnboardingStepId,
} from "../../app/firstRun";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { loadGroups } from "../../app/feedGroups";
import { hasSeenHint } from "../../app/hints";
import { getPackPrefs } from "../../app/packPrefs";
import { configureAnalytics } from "../../app/analytics";
import { __setOffline } from "../../app/offline";
import type { Community, Post } from "../../core/model";
import type { SourceAdapter } from "../../core/adapter";
import { makeMockAdapter } from "./testUtils";

const mockKeychain = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockKeychain.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockKeychain.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockKeychain.delete(k);
  }),
}));

const mockCanRunAiLens = jest.fn(() => true);
jest.mock("../screens/onboarding/caps", () => ({
  deviceCanRunAiLens: () => mockCanRunAiLens(),
}));

jest.mock("../links", () => ({
  ...jest.requireActual("../links"),
  openExternal: jest.fn(async () => true),
}));

function community(name: string, instance = "hexbear.net"): Community {
  return {
    id: `lemmy:${instance}:community:${name}`,
    dedupKey: `https://${instance}/c/${name}`,
    source: "lemmy",
    instance,
    name,
    handle: name,
    subscriberCount: 14600,
    subscription: "notSubscribed",
    isNSFW: false,
    isModerator: false,
    postingRestrictedToMods: false,
    permalinkRoute: {
      source: "lemmy",
      instance,
      kind: "community",
      params: {},
    },
    ext: {
      source: "lemmy",
      apId: `https://${instance}/c/${name}`,
      local: true,
    },
  } as unknown as Community;
}

const trending = [
  community("technology"),
  community("news"),
  { ...community("nsfwstuff"), isNSFW: true },
];

const lemmyAdapters: Record<string, SourceAdapter> = {};
let reddit: SourceAdapter;

function makeManager(
  opts: { lemmySignedIn?: boolean; history?: Community[] } = {},
) {
  reddit = makeMockAdapter("reddit", {
    getSubscriptions: jest.fn(async () => []),
    getTrendingCommunities: jest.fn(async () => []),
  });
  return new AccountManager({
    factories: {
      createReddit: () => reddit,
      createLemmy: (instance) => {
        const a = makeMockAdapter("lemmy", {
          getTrendingCommunities: jest.fn(async () => trending),
          setSubscription: jest.fn(async (id) => community(String(id))),
          // Your own posts (learned history): one post per listed community.
          getUserContent: jest.fn(async () => ({
            items: (opts.history ?? []).map(
              (c) =>
                ({
                  title: "mine",
                  community: { id: c.id, name: c.name, handle: c.handle },
                  createdAt: Date.now(),
                  isNSFW: false,
                }) as unknown as Post,
            ),
          })),
        }) as SourceAdapter & { instance: string };
        a.instance = instance;
        if (opts.lemmySignedIn)
          (a as { account: unknown }).account = {
            id: `lemmy:${instance}:user:alice`,
            source: "lemmy",
            instance,
            username: "alice",
            isGuest: false,
          };
        lemmyAdapters[instance] = a;
        return a;
      },
    },
    defaultLemmyInstance: "hexbear.net",
  });
}

const navigation = {
  reset: jest.fn(),
  navigate: jest.fn(),
  goBack: jest.fn(),
  addListener: jest.fn(() => () => {}),
};

let ctx: ReturnType<typeof useAdapters>;
let settings: JanusSettings;
function Grab() {
  ctx = useAdapters();
  settings = useSettings().settings;
  return null;
}

async function renderAt(
  step?: OnboardingStepId,
  choices?: Partial<FirstRunChoices>,
  opts: {
    lemmySignedIn?: boolean;
    history?: Community[];
    settings?: Partial<JanusSettings>;
  } = {},
) {
  const manager = makeManager(opts);
  await manager.init();
  if (step) updateFirstRun({ step, choices });
  render(
    <AdapterProvider manager={manager}>
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...opts.settings }}>
        <ToastProvider>
          <Grab />
          <OnboardingScreen
            navigation={navigation as never}
            route={{ key: "o", name: "Onboarding" } as never}
          />
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
  await flush();
  return manager;
}

/** Let async loads (stats probes, suggestions) settle inside act. */
async function flush() {
  for (let i = 0; i < 3; i++)
    await act(async () => {
      await new Promise((r) => setImmediate(r));
    });
}

type FakeResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};
const fetchMock = jest.fn(async (url: string): Promise<FakeResponse> => {
  if (url.endsWith("/nodeinfo/2.1"))
    return {
      ok: true,
      status: 200,
      json: async () => ({
        software: { name: "lemmy" },
        usage: { users: { activeMonth: 1305, total: 30450 } },
      }),
    };
  if (url.endsWith("/api/v3/site"))
    return {
      ok: true,
      status: 200,
      json: async () => ({ site_view: { site: { name: "Custom" } } }),
    };
  throw new Error(`unexpected ${url}`);
});

const title = (text: string) => screen.getByRole("header", { name: text });

beforeEach(() => {
  mockKeychain.clear();
  __resetFirstRunForTests();
  initFirstRun({
    priorSettings: false,
    legacyKeychainSettings: false,
    storedAccounts: 0,
  });
  navigation.reset.mockClear();
  mockCanRunAiLens.mockReturnValue(true);
  fetchMock.mockClear();
  global.fetch = fetchMock as never;
  __setOffline(false);
});

describe("OnboardingScreen — flows", () => {
  it("walks every step for both sources and finishes on the Feed", async () => {
    await renderAt();
    expect(title("Reddit and Lemmy, in one feed.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-start"));
    expect(title("Where do you read?")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-continue"));
    expect(title("Sign in to Reddit")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-reddit-notnow"));
    expect(title("Pick a home for Lemmy")).toBeTruthy();
    await flush();
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(title("Start with a few communities")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-picks-skip"));
    expect(title("Something to read offline")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-offline-keep"));
    expect(title("Know what's AI before you tap")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-ailens-later"));
    expect(title("Help improve Janus?")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-analytics-decline"));
    expect(getPackPrefs().keepPack).toBe(true);

    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: "Feed" }],
    });
    expect(getFirstRun()).toMatchObject({
      status: "done",
      choices: {
        sources: "both",
        homeInstance: "hexbear.net",
        aiLens: "later",
        analytics: false,
      },
    });
    expect(settings.shareUsageData).toBe(false);
    expect(settings.defaultScope).toBe("all");
    // "Maybe later" snoozes the hero instead of retiring it.
    expect(hasSeenHint("aiLens.hero")).toBe(false);
  });

  it("Skip setup applies the defaults: guest, AI Lens later, analytics off", async () => {
    await renderAt();
    fireEvent.press(screen.getByTestId("onboarding-skip"));
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: "Feed" }],
    });
    expect(getFirstRun()).toMatchObject({
      status: "skipped",
      choices: { sources: "both", aiLens: "later" },
    });
    expect(settings.shareUsageData).toBe(false);
    expect(settings.defaultScope).toBe("all");
    expect(fetchMock).not.toHaveBeenCalled();
    // Offline reading is on by default.
    expect(getPackPrefs().keepPack).toBe(true);
  });

  it("'Not now' on offline reading leaves Janus to pack only on request", async () => {
    await renderAt("offline");
    fireEvent.press(screen.getByTestId("onboarding-offline-no"));
    expect(title("Know what's AI before you tap")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-ailens-later"));
    fireEvent.press(screen.getByTestId("onboarding-analytics-decline"));
    expect(getPackPrefs().keepPack).toBe(false);
  });

  it("Lemmy only skips Reddit and sets the Lemmy scope", async () => {
    await renderAt("sources");
    fireEvent.press(screen.getByTestId("onboarding-source-reddit"));
    fireEvent.press(screen.getByTestId("onboarding-continue"));
    expect(title("Pick a home for Lemmy")).toBeTruthy();
    await flush();
    fireEvent.press(screen.getByTestId("onboarding-header-skip"));
    expect(settings.defaultScope).toBe("lemmy");
    expect(getFirstRun().status).toBe("skipped");
  });

  it("can't continue with no source picked", async () => {
    await renderAt("sources");
    fireEvent.press(screen.getByTestId("onboarding-source-reddit"));
    fireEvent.press(screen.getByTestId("onboarding-source-lemmy"));
    const btn = screen.getByTestId("onboarding-continue");
    expect(btn.props.accessibilityState.disabled).toBe(true);
    expect(btn.props.accessibilityHint).toBe("Pick at least one");
  });

  it("Reddit only + Not now → interstitial; Add Lemmy too brings Lemmy back", async () => {
    await renderAt("reddit", { sources: "reddit" });
    fireEvent.press(screen.getByTestId("onboarding-reddit-notnow"));
    expect(title("Reddit won't load without an account.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-add-lemmy"));
    expect(title("Pick a home for Lemmy")).toBeTruthy();
    await flush();
    expect(getFirstRun().choices.sources).toBe("both");
  });

  it("Reddit only skipped from the header still lands on a feed that loads", async () => {
    await renderAt("reddit", { sources: "reddit" });
    fireEvent.press(screen.getByTestId("onboarding-header-skip"));
    expect(getFirstRun().choices.sources).toBe("both");
    expect(settings.defaultScope).toBe("all");
  });

  it("detects a Reddit sign-in through the adapters", async () => {
    await renderAt("reddit", { sources: "reddit" });
    fireEvent.press(screen.getByTestId("onboarding-reddit-signin"));
    expect(ctx.loginSource).toBe("reddit");
    await act(async () => {
      (reddit as { account: unknown }).account = {
        id: "reddit:www.reddit.com:user:alice",
        source: "reddit",
        instance: "www.reddit.com",
        username: "alice",
        isGuest: false,
      };
      ctx.clearLogin();
      ctx.bumpAccountVersion();
    });
    expect(screen.getByLabelText("Signed in as u/alice")).toBeTruthy();
    fireEvent.press(screen.getByTestId("onboarding-continue"));
    // Reddit signed in → picks are offered even for Reddit only.
    expect(title("Start with a few communities")).toBeTruthy();
    // The picks step loads its suggestions async; let that land in act.
    await flush();
  });
});

describe("OnboardingScreen — Lemmy home", () => {
  it("preselects the recommended home as a radio", async () => {
    await renderAt("lemmyHome");
    const row = screen.getByTestId("onboarding-home-hexbear.net");
    expect(row.props.accessibilityRole).toBe("radio");
    expect(row.props.accessibilityState.checked).toBe(true);
    expect(
      screen.getByTestId("onboarding-home-lemmy.world").props.accessibilityState
        .checked,
    ).toBe(false);
  });

  it("choosing another home validates, persists and focuses it", async () => {
    const manager = await renderAt("lemmyHome");
    fireEvent.press(screen.getByTestId("onboarding-home-lemmy.world"));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://lemmy.world/nodeinfo/2.1",
      expect.anything(),
    );
    expect(manager.defaultLemmy).toBe("lemmy.world");
    // The guest default it replaced leaves the pool.
    expect(manager.lemmyAdapters().map((a) => a.instance)).toEqual([
      "lemmy.world",
    ]);
    expect(ctx.lemmyInstance).toBe("lemmy.world");
    expect(getFirstRun().choices.homeInstance).toBe("lemmy.world");
  });

  it("shows a validation error inline and stays put", async () => {
    await renderAt("lemmyHome");
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ software: { name: "piefed" } }),
    }));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByTestId("onboarding-home-error")).toBeTruthy();
    expect(title("Pick a home for Lemmy")).toBeTruthy();
  });

  it("offline doesn't block a curated home", async () => {
    __setOffline(true);
    const manager = await renderAt("lemmyHome");
    expect(screen.getByTestId("onboarding-lemmy-offline")).toBeTruthy();
    fetchMock.mockClear();
    fireEvent.press(screen.getByTestId("onboarding-home-lemmy.zip"));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(manager.defaultLemmy).toBe("lemmy.zip");
    expect(title("Start with a few communities")).toBeTruthy();
  });

  it("an unknown address gets a live-checked Use row", async () => {
    await renderAt("lemmyHome");
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
    try {
      fireEvent.changeText(
        screen.getByTestId("onboarding-home-search"),
        "https://Lemmy.Example.org/",
      );
      expect(screen.getByText("Use lemmy.example.org")).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(450);
      });
      await act(async () => {});
      expect(fetchMock).toHaveBeenCalledWith(
        "https://lemmy.example.org/api/v3/site",
        expect.anything(),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("OnboardingScreen — picks", () => {
  it("guest picks become the 'Your communities' starter group", async () => {
    await renderAt("picks", { sources: "lemmy" });
    await waitFor(() =>
      expect(screen.getByLabelText(/^technology on hexbear\.net/)).toBeTruthy(),
    );
    // NSFW suggestions never show.
    expect(screen.queryByText("nsfwstuff")).toBeNull();
    const row = screen.getByLabelText(/^technology on hexbear\.net/);
    expect(row.props.accessibilityRole).toBe("checkbox");
    fireEvent.press(row);
    expect(
      screen.getByLabelText(/^technology on hexbear\.net/).props
        .accessibilityState.checked,
    ).toBe(true);
    expect(screen.getByText("Continue with 1 community")).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    const groups = await loadGroups();
    expect(groups).toEqual([
      {
        id: "starter",
        name: "Your communities",
        members: [
          { source: "lemmy", instance: "hexbear.net", name: "technology" },
        ],
      },
    ]);
    expect(getFirstRun().choices.picks).toHaveLength(1);
    expect(title("Something to read offline")).toBeTruthy();
  });

  it("signed-in picks are real follows", async () => {
    await renderAt("picks", { sources: "lemmy" }, { lemmySignedIn: true });
    await waitFor(() =>
      expect(screen.getByLabelText(/^news on hexbear\.net/)).toBeTruthy(),
    );
    fireEvent.press(screen.getByLabelText(/^news on hexbear\.net/));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(lemmyAdapters["hexbear.net"].setSubscription).toHaveBeenCalledWith(
      "lemmy:hexbear.net:community:news",
      true,
    );
    expect(await loadGroups()).toEqual([]);
  });

  it("signed in: communities you're active in lead, then trending", async () => {
    await renderAt(
      "picks",
      { sources: "lemmy" },
      {
        lemmySignedIn: true,
        history: [community("gaming"), community("gaming"), community("news")],
      },
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText("gaming on hexbear.net, you're active here"),
      ).toBeTruthy(),
    );
    const labels = screen
      .getAllByRole("checkbox")
      .map((n) => n.props.accessibilityLabel as string);
    expect(labels.slice(0, 3)).toEqual([
      "gaming on hexbear.net, you're active here",
      "news on hexbear.net, you're active here",
      expect.stringMatching(/^technology on hexbear\.net, /),
    ]);
    expect(
      screen.getAllByText("hexbear.net · You're active here"),
    ).toHaveLength(2);
    fireEvent.press(
      screen.getByLabelText("gaming on hexbear.net, you're active here"),
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(lemmyAdapters["hexbear.net"].setSubscription).toHaveBeenCalledWith(
      "lemmy:hexbear.net:community:gaming",
      true,
    );
  });

  it("history stays out of picks with 'Use my post history' off", async () => {
    await renderAt(
      "picks",
      { sources: "lemmy" },
      {
        lemmySignedIn: true,
        history: [community("gaming")],
        settings: { historyFrequent: false },
      },
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/^technology on hexbear\.net/)).toBeTruthy(),
    );
    expect(screen.queryByLabelText(/active here/)).toBeNull();
    expect(lemmyAdapters["hexbear.net"].getUserContent).not.toHaveBeenCalled();
  });

  it("a failed load offers Retry and Skip", async () => {
    await renderAt("picks", { sources: "lemmy" });
    // Re-render after making the next load fail.
    (
      lemmyAdapters["hexbear.net"].getTrendingCommunities as jest.Mock
    ).mockRejectedValueOnce(new Error("down"));
    fireEvent.press(screen.getByTestId("onboarding-back"));
    await flush();
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    await waitFor(() =>
      expect(screen.getByText("Couldn't load suggestions")).toBeTruthy(),
    );
    expect(screen.getByTestId("onboarding-picks-skip")).toBeTruthy();
  });
});

describe("OnboardingScreen — AI Lens, privacy, accessibility", () => {
  it("drops the AI Lens step when the device can't run it", async () => {
    mockCanRunAiLens.mockReturnValue(false);
    await renderAt("picks", { sources: "lemmy" });
    fireEvent.press(screen.getByTestId("onboarding-picks-skip"));
    fireEvent.press(screen.getByTestId("onboarding-offline-keep"));
    expect(title("Help improve Janus?")).toBeTruthy();
  });

  it("'Set it up after this' opens AI Lens over the Feed once the flow ends", async () => {
    await renderAt("aiLens");
    fireEvent.press(screen.getByTestId("onboarding-ailens-setup"));
    expect(hasSeenHint("aiLens.hero")).toBe(true);
    fireEvent.press(screen.getByTestId("onboarding-analytics-decline"));
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 1,
      routes: [{ name: "Feed" }, { name: "AiLens" }],
    });
  });

  it("analytics: nothing preselected; Share opts in and sends one event", async () => {
    const capture = jest.fn();
    configureAnalytics({ capture, screen: jest.fn() });
    try {
      await renderAt("privacy");
      expect(settings.shareUsageData).toBe(false);
      const share = screen.getByTestId("onboarding-analytics-share");
      const decline = screen.getByTestId("onboarding-analytics-decline");
      // Equal weight: same variant, neither selected.
      expect(share.props.accessibilityState.selected).toBeFalsy();
      expect(decline.props.accessibilityState.selected).toBeFalsy();
      fireEvent.press(share);
      expect(settings.shareUsageData).toBe(true);
      expect(capture).toHaveBeenCalledTimes(1);
      const [event, props] = capture.mock.calls[0];
      expect(event).toBe("onboarding_completed");
      expect(props).toMatchObject({
        sources: "both",
        home_is_recommended: true,
        home_kind: "curated",
        reddit_signed_in: false,
      });
      // No hostnames or names in the payload.
      expect(JSON.stringify(props)).not.toMatch(/hexbear|lemmy\./);
    } finally {
      configureAnalytics(null);
    }
  });

  it("progress reads 'Step N of M'", async () => {
    await renderAt("sources");
    const progress = screen.getByTestId("onboarding-progress");
    expect(progress.props.accessibilityRole).toBe("progressbar");
    expect(progress.props.accessibilityValue.text).toBe("Step 2 of 8");
    // The title VoiceOver lands on carries it too, as its value (A35).
    expect(title("Where do you read?").props.accessibilityValue).toEqual({
      text: "Step 2 of 8",
    });
  });

  it("sources are checkboxes, both checked by default", async () => {
    await renderAt("sources");
    for (const id of ["onboarding-source-reddit", "onboarding-source-lemmy"]) {
      const row = screen.getByTestId(id);
      expect(row.props.accessibilityRole).toBe("checkbox");
      expect(row.props.accessibilityState.checked).toBe(true);
    }
  });

  it("back returns to the previous step", async () => {
    await renderAt("lemmyHome");
    fireEvent.press(screen.getByTestId("onboarding-back"));
    expect(title("Sign in to Reddit")).toBeTruthy();
  });
});

describe("OnboardingScreen — home fallback", () => {
  it("Skip on a reinstall (migrated to the legacy home) lands on the recommended home", async () => {
    mockKeychain.set("janus.accounts.v1", "[]"); // Keychain kept by iOS
    const manager = await renderAt();
    expect(manager.defaultLemmy).toBe("lemmy.ml");
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-skip"));
    });
    await flush();
    expect(manager.defaultLemmy).toBe("hexbear.net");
    expect(manager.lemmyAdapters().map((a) => a.instance)).toEqual([
      "hexbear.net",
    ]);
    expect(navigation.reset).toHaveBeenCalled();
  });
});

describe("OnboardingScreen — wave-2 review regressions", () => {
  /** A finished run that chose "Set it up", then Settings → "Show welcome again". */
  function reenterAfter(choices: Partial<FirstRunChoices>) {
    updateFirstRun({ step: "sources", choices });
    updateFirstRun({ status: "done", step: undefined });
    resetFirstRun();
  }

  it("re-entry Skip keeps 'Start with' and never opens AI Lens from the old run", async () => {
    reenterAfter({ sources: "both", aiLens: "setup" });
    await renderAt(undefined, undefined, {
      settings: { defaultScope: "lemmy" },
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-skip"));
    });
    await flush();
    expect(settings.defaultScope).toBe("lemmy");
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: "Feed" }],
    });
  });

  it("re-entry that answers 'Set it up' in this run still opens AI Lens", async () => {
    reenterAfter({ sources: "lemmy", aiLens: "no" });
    await renderAt("aiLens");
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-ailens-setup"));
    });
    await flush();
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-header-skip"));
    });
    await flush();
    expect(navigation.reset).toHaveBeenCalledWith({
      index: 1,
      routes: [{ name: "Feed" }, { name: "AiLens" }],
    });
  });

  it("re-entry never drops a legacy user's lemmy.ml when they pick another home", async () => {
    mockKeychain.set("janus.lemmyHome.v1", "lemmy.ml");
    reenterAfter({ sources: "both" });
    const manager = await renderAt("lemmyHome");
    expect(manager.defaultLemmy).toBe("lemmy.ml");
    fireEvent.press(screen.getByTestId("onboarding-home-hexbear.net"));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(manager.defaultLemmy).toBe("hexbear.net");
    expect(
      manager
        .lemmyAdapters()
        .map((a) => a.instance)
        .sort(),
    ).toEqual(["hexbear.net", "lemmy.ml"]);
    expect(
      JSON.parse(mockKeychain.get("janus.lemmyInstances.v1") ?? "[]"),
    ).toContain("lemmy.ml");
  });

  it("a first run that goes back and forth between homes keeps only the last", async () => {
    const manager = await renderAt("lemmyHome");
    fireEvent.press(screen.getByTestId("onboarding-home-lemmy.world"));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    fireEvent.press(screen.getByTestId("onboarding-back"));
    fireEvent.press(screen.getByTestId("onboarding-home-lemmy.zip"));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(manager.lemmyAdapters().map((a) => a.instance)).toEqual([
      "lemmy.zip",
    ]);
  });

  it("a curated home answering 503 (busy) doesn't block Continue", async () => {
    const manager = await renderAt("lemmyHome");
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-continue"));
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://hexbear.net/nodeinfo/2.1",
      expect.anything(),
    );
    expect(screen.queryByTestId("onboarding-home-error")).toBeNull();
    expect(manager.defaultLemmy).toBe("hexbear.net");
    expect(title("Start with a few communities")).toBeTruthy();
  });

  it("reinstall Skip moves the focus off the dropped home, and it can be picked again", async () => {
    mockKeychain.set("janus.accounts.v1", "[]");
    const manager = await renderAt();
    expect(ctx.lemmyInstance).toBe("lemmy.ml");
    await act(async () => {
      fireEvent.press(screen.getByTestId("onboarding-skip"));
    });
    await flush();
    expect(manager.lemmyAdapters().map((a) => a.instance)).toEqual([
      "hexbear.net",
    ]);
    expect(ctx.lemmyInstance).toBe("hexbear.net");
    act(() => ctx.changeLemmyInstance("lemmy.ml"));
    expect(ctx.lemmyInstance).toBe("lemmy.ml");
    expect(manager.lemmyAdapters().map((a) => a.instance)).toContain(
      "lemmy.ml",
    );
  });
});

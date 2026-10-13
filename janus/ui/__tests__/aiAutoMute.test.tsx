import React from "react";
import { Alert } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { AdapterProvider } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider, useSettings } from "../SettingsContext";
import type { SettingsPatch } from "../SettingsContext";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { makeAdapters, mockNavigation, mockRoute, settle } from "./testUtils";
import { AiAutoMuteBridge, autoMuteToastMessage } from "../AiAutoMuteBridge";
import { withAutoMute, withoutAutoMute } from "../aiAutoMute";
import { SettingsPageScreen } from "../screens/settings/SettingsPageScreen";
import { AiLensScreen, autoMuteFooter } from "../screens/AiLensScreen";
import { AUTO_MUTE_SHEET_TITLE } from "../components/AutoMuteConfirmSheet";
import { CommentItem } from "../components/CommentItem";
import { createAiPrefetcher } from "../aiPrefetch";
import { withStrikes } from "../backgroundPack";
import {
  listAllowlist,
  listAutoMutes,
  listSuggestions,
  markApplied,
  noteAiVerdict,
  ownKeysFor,
  setAutoMuteContext,
  strikeSummary,
  type AiStrikeSubject,
} from "../../app/aiLensAutoMute";
import { getAiLensPolicy, setAutoMuteEnabled } from "../../app/aiLensPolicy";
import { setPangramState } from "../../app/pangramModel";
import type { AiVerdict } from "../../app/aiLens";
import type { AiQueue } from "../../app/aiLensQueue";
import type { Post } from "../../core/model";
import { mapLemmyComment, lid } from "../../sources/lemmy/mappers";
import { lemmyCommentsFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildCommentTree, flattenVisible } from "../../core/comment-tree";

// --- fixtures ----------------------------------------------------------------

const verdict = (over: Partial<AiVerdict> = {}): AiVerdict => ({
  index: 3,
  label: "Fully AI-generated",
  probs: [0.01, 0.01, 0.02, 0.96],
  confidence: 0.96,
  peakIndex: 3,
  windows: 1,
  tokens: 200,
  truncated: false,
  ...over,
});

const english = (n: number) =>
  `Honestly I think that the best way to handle this is to ask your landlord about it first, because they would know what the rules are for the building and what you can do about it. Case ${n}.`;

const ALICE = "reddit:www.reddit.com:user:alice";
const subject = (n: number, author = "alice"): AiStrikeSubject => ({
  itemId: `reddit:www.reddit.com:post:p${n}`,
  kind: "post",
  postId: `reddit:www.reddit.com:post:p${n}`,
  text: english(n),
  author: { id: `reddit:www.reddit.com:user:${author}`, handle: author },
});

const flush = () => act(async () => {});
const announcements = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

let latest: JanusSettings;
let setLatest: (p: SettingsPatch) => void;
function Spy() {
  const { settings, set } = useSettings();
  latest = settings;
  setLatest = set;
  return null;
}

const onReview = jest.fn();

async function renderApp(
  ui: React.ReactElement | null,
  opts: {
    settings?: Partial<JanusSettings>;
    bridge?: boolean;
    adapters?: Parameters<typeof makeAdapters>[0];
  } = {},
) {
  const manager = AccountManager.fromAdapters(makeAdapters(opts.adapters));
  const r = render(
    <AdapterProvider manager={manager}>
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...opts.settings }}>
        <ToastProvider>
          <Spy />
          {opts.bridge !== false ? (
            <AiAutoMuteBridge onReview={onReview} />
          ) : null}
          {ui}
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
  await flush();
  return r;
}

/** Strike alice twice (the bridge must be mounted, or a context set). */
async function strikeAliceTwice() {
  await act(async () => {
    noteAiVerdict(subject(1), verdict());
    noteAiVerdict(subject(2), verdict({ confidence: 0.93 }));
  });
  await flush();
}

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  setAutoMuteEnabled(true);
  onReview.mockClear();
  mockNavigation.navigate.mockClear();
  mockNavigation.push.mockClear();
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());

// --- pure mute-list transforms ------------------------------------------------

describe("withAutoMute / withoutAutoMute", () => {
  const rec = { authorId: ALICE, handle: "alice" };
  it("adds the id + label once, and lifts every matching mute", () => {
    const f = withAutoMute(DEFAULT_SETTINGS.filters, rec);
    expect(f.mutedUsers).toEqual([ALICE]);
    expect(f.mutedLabels).toEqual({ [ALICE]: "alice" });
    expect(withAutoMute(f, rec)).toBe(f); // already muted → unchanged
    const cleared = withoutAutoMute(f, rec);
    expect(cleared.mutedUsers).toEqual([]);
    expect(cleared.mutedLabels).toEqual({});
  });
});

// --- the bridge: threshold → mute + label + toast, Undo, Review ---------------

describe("AiAutoMuteBridge", () => {
  it("mutes on the second strike, labels it, and toasts Undo · Review", async () => {
    await renderApp(null);
    await strikeAliceTwice();
    expect(latest.filters.mutedUsers).toEqual([ALICE]);
    expect(latest.filters.mutedLabels).toEqual({ [ALICE]: "alice" });
    expect(listAutoMutes()[0].applied).toBe(true);
    screen.getByText("Muted u/alice — 2 high-confidence AI posts");
    screen.getByRole("button", { name: "Undo" });
    screen.getByRole("button", { name: "Review" });
    // VoiceOver hears the toast and both actions.
    expect(announcements()).toContain(
      "Muted u/alice — 2 high-confidence AI posts. Undo and Review available.",
    );
  });

  it("Undo unmutes, clears the strikes and allowlists", async () => {
    await renderApp(null);
    await strikeAliceTwice();
    fireEvent.press(screen.getByRole("button", { name: "Undo" }));
    await flush();
    expect(latest.filters.mutedUsers).toEqual([]);
    expect(listAutoMutes()).toEqual([]);
    expect(listAllowlist().map((e) => e.handle)).toEqual(["alice"]);
    screen.getByText("Unmuted u/alice — AI Lens won't auto-mute them again");
    // Never again: two more strikes do nothing.
    await act(async () => {
      noteAiVerdict(subject(3), verdict());
      noteAiVerdict(subject(4), verdict());
    });
    await flush();
    expect(latest.filters.mutedUsers).toEqual([]);
  });

  it("Review opens the review list", async () => {
    await renderApp(null);
    await strikeAliceTwice();
    fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(onReview).toHaveBeenCalled();
  });

  it("applies mutes recorded while it wasn't listening, in one toast", async () => {
    setAutoMuteContext({ ownKeys: [] });
    noteAiVerdict(subject(1, "a1"), verdict());
    noteAiVerdict(subject(2, "a1"), verdict());
    noteAiVerdict(subject(3, "b2"), verdict());
    noteAiVerdict(subject(4, "b2"), verdict());
    await renderApp(null);
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(latest.filters.mutedUsers.sort()).toEqual(
      ["reddit:www.reddit.com:user:a1", "reddit:www.reddit.com:user:b2"].sort(),
    );
    screen.getByText(
      "AI Lens muted 2 people — repeated high-confidence AI posts",
    );
  });

  it("a mute lifted elsewhere releases (and allowlists) the auto-mute", async () => {
    await renderApp(null);
    await strikeAliceTwice();
    await act(async () =>
      setLatest((s) => ({
        filters: { ...s.filters, mutedUsers: [], mutedLabels: {} },
      })),
    );
    await flush();
    expect(listAutoMutes()).toEqual([]);
    expect(listAllowlist()[0].handle).toBe("alice");
  });

  it("past the daily limit it only suggests — and says so", async () => {
    await renderApp(null);
    await act(async () => {
      for (let i = 0; i < 11; i++) {
        noteAiVerdict(subject(i * 2, `u${i}`), verdict());
        noteAiVerdict(subject(i * 2 + 1, `u${i}`), verdict());
      }
    });
    await flush();
    expect(latest.filters.mutedUsers).toHaveLength(10);
    expect(listSuggestions().map((r) => r.handle)).toEqual(["u10"]);
    expect(latest.filters.mutedUsers).not.toContain(
      "reddit:www.reddit.com:user:u10",
    );
  });

  it("message copy names comments when the evidence is comments", () => {
    expect(
      autoMuteToastMessage({
        key: "k",
        authorId: "lemmy:lemmy.world:user:9",
        handle: "zed@lemmy.ml",
        at: 0,
        status: "muted",
        applied: false,
        kept: false,
        evidence: [
          {
            textId: "a",
            itemId: "i1",
            postId: "p",
            kind: "comment",
            at: 0,
            confidence: 0.95,
            excerpt: "x",
          },
          {
            textId: "b",
            itemId: "i2",
            postId: "p",
            kind: "comment",
            at: 0,
            confidence: 0.95,
            excerpt: "y",
          },
        ],
      }),
    ).toBe("Muted zed@lemmy.ml — 2 high-confidence AI comments");
  });
});

// --- settings: fair warning ------------------------------------------------------

describe("AI Lens settings — auto-mute", () => {
  const renderLens = () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    return render(
      <AiLensScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
    );
  };

  it("is off by default, with a persistent footer", async () => {
    setAutoMuteEnabled(false);
    renderLens();
    const toggle = screen.getByTestId("toggle-ai-automute");
    expect(toggle.props.accessibilityState?.checked).toBe(false);
    screen.getByText(autoMuteFooter(false, 2, false));
    expect(screen.getByText(/never on Reddit or Lemmy/)).toBeTruthy();
    await settle();
  });

  it("turning it on goes through the confirmation sheet", () => {
    setAutoMuteEnabled(false);
    renderLens();
    fireEvent.press(screen.getByTestId("toggle-ai-automute"));
    // The sheet explains before anything changes.
    expect(getAiLensPolicy().autoMute.enabled).toBe(false);
    screen.getByText(AUTO_MUTE_SHEET_TITLE);
    screen.getByText("Janus-only");
    screen.getByText("The detector can be wrong");
    screen.getByText(
      /probabilities, not proof, and the model only reads English/,
    );
    screen.getByText(/judges 2 separate posts or comments/);
    screen.getByText(/never auto-mutes them again/);
    // "Not now" leaves it off.
    fireEvent.press(screen.getByTestId("automute-confirm-cancel"));
    expect(getAiLensPolicy().autoMute.enabled).toBe(false);

    fireEvent.press(screen.getByTestId("toggle-ai-automute"));
    fireEvent.press(screen.getByTestId("automute-confirm-on"));
    expect(getAiLensPolicy().autoMute.enabled).toBe(true);
    expect(announcements().join(" ")).toMatch(/Auto-mute is on/);
    screen.getByText(autoMuteFooter(true, 2, false));
    fireEvent.press(screen.getByTestId("ai-automute-review"));
    expect(mockNavigation.push).toHaveBeenCalledWith("SettingsPage", {
      page: "aiAutoMute",
    });
  });

  it("turning it off is immediate (no sheet)", async () => {
    renderLens();
    fireEvent.press(screen.getByTestId("toggle-ai-automute"));
    expect(getAiLensPolicy().autoMute.enabled).toBe(false);
    expect(screen.queryByText(AUTO_MUTE_SHEET_TITLE)).toBeNull();
    await settle();
  });
});

// --- review list + Muted & Filtered ------------------------------------------------

describe("Auto-muted by AI Lens (review)", () => {
  const seeded = () => {
    setAutoMuteContext({ ownKeys: ownKeysFor([]) });
    noteAiVerdict(subject(1), verdict());
    noteAiVerdict(subject(2), verdict({ confidence: 0.93 }));
    const rec = listAutoMutes()[0];
    markApplied(rec.key);
    return {
      rec,
      settings: {
        filters: withAutoMute(DEFAULT_SETTINGS.filters, rec),
      },
    };
  };
  const page = (p: "aiAutoMute" | "filters") => (
    <SettingsPageScreen
      navigation={mockNavigation as never}
      route={{ key: "k", name: "SettingsPage", params: { page: p } } as never}
    />
  );

  it("lists who, when and the evidence with confidences", async () => {
    const { settings } = seeded();
    await renderApp(page("aiAutoMute"), { settings, bridge: false });
    screen.getByText("u/alice");
    screen.getByText(
      /Muted just now · 2 strikes · 96% and 93% fully AI-generated/,
    );
    screen.getByText(/^Strike 1 · Post · 96% fully AI-generated/);
    screen.getByText(/^Strike 2 · Post · 93% fully AI-generated/);
    expect(screen.getAllByText(/^“Honestly I think/)).toHaveLength(2);
  });

  it("Unmute lifts the mute and allowlists; Keep muted marks it reviewed", async () => {
    const { settings, rec } = seeded();
    await renderApp(page("aiAutoMute"), { settings, bridge: false });
    fireEvent.press(screen.getByTestId(`automute-keep-${rec.key}`));
    await flush();
    expect(listAutoMutes()[0].kept).toBe(true);
    screen.getByText(/kept after review/);
    expect(screen.queryByTestId(`automute-keep-${rec.key}`)).toBeNull();

    fireEvent.press(screen.getByTestId(`automute-unmute-${rec.key}`));
    await flush();
    expect(latest.filters.mutedUsers).toEqual([]);
    expect(listAutoMutes()).toEqual([]);
    screen.getByText("Never auto-muted");
    screen.getByLabelText("Remove u/alice from the allowlist");
  });

  it("opens the evidence post", async () => {
    const { settings } = seeded();
    const post = { id: subject(1).postId, title: "T" } as unknown as Post;
    await renderApp(page("aiAutoMute"), {
      settings,
      bridge: false,
      adapters: { reddit: { getPost: async () => post } },
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId(`evidence-${subject(1).itemId}`));
    });
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Post", {
      post,
      focusCommentId: undefined,
    });
  });

  it("suggestions can be accepted or declined", async () => {
    setAutoMuteContext({ ownKeys: [] });
    for (let i = 0; i < 12; i++) {
      noteAiVerdict(subject(i * 2, `s${i}`), verdict());
      noteAiVerdict(subject(i * 2 + 1, `s${i}`), verdict());
    }
    const [a, b] = listSuggestions();
    await renderApp(page("aiAutoMute"), { bridge: false });
    screen.getByText("Suggested");
    fireEvent.press(screen.getByTestId(`automute-accept-${a.key}`));
    await flush();
    expect(latest.filters.mutedUsers).toContain(a.authorId);
    fireEvent.press(screen.getByTestId(`automute-dismiss-${b.key}`));
    await flush();
    expect(listSuggestions()).toEqual([]);
    expect(listAllowlist().map((e) => e.key)).toContain(b.key);
  });

  it("Muted & Filtered labels auto-mutes and links the review list", async () => {
    const { settings } = seeded();
    await renderApp(page("filters"), { settings, bridge: false });
    screen.getByText("Muted by AI Lens");
    screen.getByLabelText("u/alice, muted by AI Lens");
    fireEvent.press(screen.getByTestId("filters-ai-automute"));
    expect(mockNavigation.push).toHaveBeenCalledWith("SettingsPage", {
      page: "aiAutoMute",
    });
    // Unmuting here is the same as Undo: allowlisted.
    fireEvent.press(screen.getByLabelText("Unmute u/alice"));
    await flush();
    expect(latest.filters.mutedUsers).toEqual([]);
    expect(listAllowlist()[0].handle).toBe("alice");
  });
});

// --- muted stubs in threads -------------------------------------------------------

describe("muted comment stub", () => {
  const postId = lid("lemmy.world", "post", 1001);
  const flat = lemmyCommentsFixture.comments.map((cv: unknown) =>
    mapLemmyComment(cv, postId, "lemmy.world"),
  );
  const row = flattenVisible(buildCommentTree(flat), new Set())[0];

  it("folds an auto-muted author's comment into a tappable stub", () => {
    const reveal = jest.fn();
    const { rerender } = render(
      <CommentItem
        item={row}
        onToggle={() => {}}
        muted="ai-lens"
        onRevealAi={reveal}
      />,
    );
    expect(screen.queryByText("OP top comment")).toBeNull();
    fireEvent.press(
      screen.getByLabelText(
        "Comment hidden: muted by AI Lens. Tap to show it.",
      ),
    );
    expect(reveal).toHaveBeenCalledWith(row.comment);
    screen.getByText("Muted by AI Lens — show");
    rerender(
      <CommentItem
        item={row}
        onToggle={() => {}}
        muted="ai-lens"
        aiRevealed
        onRevealAi={reveal}
      />,
    );
    screen.getByText("OP top comment");
  });

  it("manual mutes read differently", () => {
    render(<CommentItem item={row} onToggle={() => {}} muted="user" />);
    screen.getByText("From a muted user — show");
  });
});

// --- background judging + Plane Mode packs feed strikes ------------------------------

describe("strikes from background judging", () => {
  beforeEach(() => setAutoMuteContext({ ownKeys: [] }));

  it("feed prefetch verdicts count", async () => {
    const queue = {
      run: async () => ({ kind: "verdict", verdict: verdict() }),
      size: () => 0,
      shedPrefetch: () => {},
      cancel: () => {},
      status: () => ({
        pending: 0,
        running: false,
        paused: null,
        completed: 0,
      }),
      subscribe: () => () => {},
      wake: () => {},
    } as unknown as AiQueue;
    const mk = (n: number) =>
      ({
        id: subject(n).itemId,
        author: { id: ALICE, handle: "alice", username: "alice" },
        community: { id: "reddit:www.reddit.com:community:x", handle: "r/x" },
        body: { text: english(n) },
        commentCount: 0,
        ext: { source: "reddit" },
      }) as unknown as Post;
    const prefetch = createAiPrefetcher({
      adapterForEntity: jest.fn(),
      resolveSort: jest.fn(),
      queue,
      isOffline: () => true,
    });
    await prefetch([mk(1), mk(2)]);
    await new Promise((r) => setTimeout(r, 0));
    expect(listAutoMutes().map((r) => r.handle)).toEqual(["alice"]);
  });

  it("Plane Mode pack verdicts count (local mute → works offline)", async () => {
    const judge = withStrikes(async () => ({
      kind: "verdict" as const,
      verdict: verdict(),
    }));
    await judge(english(1), subject(1));
    expect(strikeSummary().strikes).toBe(1);
    await judge(english(2), subject(2));
    expect(listAutoMutes()).toHaveLength(1);
    // Without a subject (or with a non-verdict) nothing is recorded.
    await judge(english(3));
    expect(listAutoMutes()).toHaveLength(1);
  });
});

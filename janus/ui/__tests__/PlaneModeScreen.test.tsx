import React from "react";
import { act, fireEvent, screen, within } from "@testing-library/react-native";

import { PlaneModeScreen } from "../screens/PlaneModeScreen";
import { getPackPrefs, setPackPrefs } from "../../app/packPrefs";
import {
  __resetPackLock,
  beginPacking,
  reportPackProgress,
} from "../../app/packLock";
import { Alert } from "react-native";
import {
  beginPackSession,
  finishPackSession,
  getPackManifest,
  savePackedPost,
  upsertPackedItem,
  type PackedItem,
} from "../../app/offlinePack";
import {
  drainOutbox,
  enqueueComment,
  enqueueVote,
  listOutbox,
} from "../../app/outbox";
import { castPostVote, withViewerState } from "../../app/viewerPosts";
import { FEED_CACHE } from "../../app/feedCache";
import { NetworkError } from "../../core/errors";
import { Vote } from "../../core/vote";
import type { Post } from "../../core/model";
import { mockNavigation, mockRoute, renderWithAdapters } from "./testUtils";

// Rendered outside a navigator: run focus effects like plain effects.
jest.mock("@react-navigation/native", () => {
  const actual = jest.requireActual("@react-navigation/native");
  const { useEffect } = jest.requireActual("react");
  return {
    ...actual,
    useFocusEffect: (cb: () => void | (() => void)) => useEffect(cb, [cb]),
  };
});

const renderScreen = async () => {
  const out = renderWithAdapters(
    <PlaneModeScreen
      navigation={mockNavigation as never}
      route={mockRoute() as never}
    />,
  );
  await act(async () => {});
  return out;
};

describe("PlaneModeScreen", () => {
  beforeEach(() => {
    setPackPrefs({
      readLater: true,
      feedSnapshot: true,
      autoRefresh: "onOpen",
      communities: [],
    });
  });

  it("lays its options out as inset settings groups", async () => {
    await renderScreen();
    screen.getByText("What to pack");
    screen.getByText("Communities (0)");
    screen.getByText("Options");
    // The whole row toggles (ListRow role=switch), not a bare Switch.
    const row = screen.getByRole("switch", { name: "Include images" });
    const before = getPackPrefs().includeImages;
    fireEvent.press(row);
    expect(getPackPrefs().includeImages).toBe(!before);
  });

  it("persists the snapshot size and auto-refresh mode from segmented rows", async () => {
    await renderScreen();
    fireEvent.press(screen.getByLabelText("Posts per network: 100"));
    expect(getPackPrefs().feedLimit).toBe(100);
    fireEvent.press(screen.getByLabelText("Auto-refresh: While browsing"));
    expect(getPackPrefs().autoRefresh).toBe("background");
    // Says plainly that it's in-app, not an iOS background task.
    screen.getByText(/Nothing runs while Janus is closed/);
  });

  it("hides the snapshot size when the feed snapshot is off", async () => {
    setPackPrefs({ feedSnapshot: false });
    await renderScreen();
    expect(screen.queryByLabelText("Posts per network: 50")).toBeNull();
  });

  it("shows choices changed elsewhere, as a restored backup does", async () => {
    await renderScreen();
    act(() => void setPackPrefs({ feedSnapshot: false }));
    expect(screen.queryByLabelText("Posts per network: 50")).toBeNull();
  });

  it("lists packed communities as removable rows", async () => {
    setPackPrefs({
      communities: [{ id: "c1", handle: "linux@lemmy.ml", source: "lemmy" }],
    });
    await renderScreen();
    screen.getByLabelText("Posts per community: 25");
    fireEvent.press(
      screen.getByLabelText("Remove linux@lemmy.ml from the pack"),
    );
    expect(getPackPrefs().communities).toHaveLength(0);
    screen.getByLabelText("Add a community to the pack");
  });

  it("exposes manual packing as a VoiceOver progressbar and announces it (A20)", async () => {
    try {
      beginPacking("manual");
      reportPackProgress({ phase: "pack", done: 0, total: 40, title: "a" });
      await renderScreen();
      act(() =>
        reportPackProgress({ phase: "pack", done: 11, total: 40, title: "b" }),
      );
      const bar = screen.getByRole("progressbar", { name: "Packing progress" });
      expect(bar.props.accessibilityValue).toMatchObject({
        min: 0,
        max: 100,
        now: 28,
      });
      // Count first; the live ETA (from the rate so far) follows when known.
      expect(bar.props.accessibilityValue.text).toMatch(
        /^28 percent, 11 of 40 threads(, (less than a minute|about \d+ minutes?) left)?$/,
      );
      expect(
        (globalThis as { __announcements?: string[] }).__announcements,
      ).toEqual(["Packing started", "Packing 25 percent"]);
    } finally {
      __resetPackLock();
    }
  });

  it("says the pack keeps going while you browse, and lets you leave", async () => {
    try {
      beginPacking("manual");
      reportPackProgress({ phase: "pack", done: 3, total: 40, title: "a" });
      await renderScreen();
      screen.getByText(/packs in the background while you browse/);
      fireEvent.press(screen.getByTestId("pack-browse"));
      expect(mockNavigation.goBack).toHaveBeenCalled();
    } finally {
      __resetPackLock();
    }
  });

  describe("v2: flight card, summary, outbox, storage", () => {
    const row = (id: string, over: Partial<PackedItem> = {}): PackedItem => ({
      id,
      title: `Thread ${id}`,
      community: "r/pics",
      source: "reddit",
      commentCount: 10,
      origin: "feed",
      status: "packed",
      packedAt: Date.now(),
      textBytes: 40_000,
      imageBytes: 200_000,
      imagesPacked: 2,
      ...over,
    });
    const seedPack = (complete = true) => {
      const t0 = Date.now() - 2 * 3600_000;
      beginPackSession(t0);
      for (const id of ["a", "b"]) {
        savePackedPost({ id, title: `Thread ${id}` } as unknown as Post);
        upsertPackedItem(row(id, { packedAt: t0 }));
      }
      if (complete) finishPackSession(t0, { complete: true });
      else finishPackSession(t0, { complete: false, reason: "stopped" });
    };
    const pressAlertButton = (label: string) => {
      const spy = jest.spyOn(Alert, "alert");
      return () => {
        const buttons = spy.mock.calls.at(-1)?.[2] ?? [];
        act(() => buttons.find((b) => b.text === label)?.onPress?.());
        spy.mockRestore();
      };
    };

    it("offers a one-tap pack sized to a budget, with a live estimate", async () => {
      await renderScreen();
      screen.getByText("Get ready for a flight");
      screen.getByTestId("pack-smart");
      expect(
        screen.getByTestId("pack-smart-estimate").props.children.join(""),
      ).toMatch(/your feed/);
      fireEvent.press(screen.getByLabelText("Pack up to: 500 MB"));
      expect(getPackPrefs().budgetMB).toBe(500);
    });

    it("summarizes what's onboard, and offers Continue for an interrupted pack", async () => {
      seedPack(false);
      await renderScreen();
      const card = within(screen.getByTestId("pack-summary"));
      card.getByText("Your pack");
      card.getByText(/2 threads · 4 images · ~/);
      card.getByText(/Packed 2 hours ago/);
      // A first pack that never finished isn't "Fresh".
      card.getByText("Not finished");
      card.getByTestId("pack-continue");
      screen.getByText("Packed threads (2)");
      // The per-community breakdown.
      within(screen.getByTestId("pack-breakdown")).getByText("r/pics");
    });

    it("lists queued actions by what they act on, and discards live", async () => {
      enqueueVote("reddit:www.reddit.com:post:1", Vote.Up, Date.now(), "Cats");
      await renderScreen();
      screen.getByText("Waiting to send (1)");
      screen.getByText("Upvote · Cats");
      fireEvent.press(screen.getByLabelText("Discard queued action"));
      expect(listOutbox()).toHaveLength(0);
      expect(screen.queryByText("Upvote · Cats")).toBeNull();
    });

    it("a reply that may have posted isn't part of Send now, and asks first", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      const id = "lemmy:lemmy.world:post:1";
      enqueueComment({
        postId: id,
        parentId: id,
        markdown: "hi",
        postTitle: "Cats",
      });
      const submitComment = jest.fn(async () => {
        throw new NetworkError("Lemmy HTTP 504", 504);
      });
      await drainOutbox(() => ({ submitComment }) as never);
      await renderScreen();
      screen.getByText(/^May have posted/);
      expect(screen.queryByText("Send now")).toBeNull();
      expect(screen.queryByText(/retr(y|ies)/)).toBeNull();
      fireEvent.press(screen.getByText("Reply on “Cats”"));
      const buttons = alert.mock.lastCall![2]!;
      act(() => buttons.find((b) => b.text === "Discard")!.onPress!());
      expect(listOutbox()).toHaveLength(0);
      alert.mockRestore();
    });

    it("discarding a queued vote takes it off the post", async () => {
      const cats = {
        id: "reddit:www.reddit.com:post:1",
        source: "reddit",
        title: "Cats",
        userVote: Vote.None,
        score: 10,
        saved: false,
      } as unknown as Post;
      const offline = async () => {
        throw new NetworkError("down");
      };
      await renderScreen();
      await act(
        async () => void (await castPostVote({ vote: offline }, cats, Vote.Up)),
      );
      expect(withViewerState(cats).userVote).toBe(Vote.Up);
      fireEvent.press(screen.getByLabelText("Discard queued action"));
      expect(listOutbox()).toHaveLength(0);
      expect(withViewerState(cats)).toBe(cats);
    });

    it("deletes the pack without touching cached browsing data", async () => {
      seedPack();
      FEED_CACHE.write("guest::feed|x", { items: [{ id: "f" }] }, Date.now());
      await renderScreen();
      const confirm = pressAlertButton("Delete");
      fireEvent.press(screen.getByTestId("pack-delete"));
      confirm();
      expect(getPackManifest()).toBeNull();
      expect(FEED_CACHE.read("guest::feed|x", Date.now(), 1)).not.toBeNull();
      screen.getByText("No pack yet");
    });

    it("clears cached browsing data without touching the pack", async () => {
      seedPack();
      FEED_CACHE.write("guest::feed|x", { items: [{ id: "f" }] }, Date.now());
      await renderScreen();
      const confirm = pressAlertButton("Clear");
      fireEvent.press(screen.getByTestId("pack-clear-browsing"));
      confirm();
      expect(FEED_CACHE.read("guest::feed|x", Date.now(), 1)).toBeNull();
      expect(getPackManifest()?.items).toHaveLength(2);
    });
  });
});

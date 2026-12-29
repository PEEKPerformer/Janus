import { Vote } from "../../core/vote";
import {
  clearOutbox,
  drainOutbox,
  enqueueVote,
  enqueueComment,
  listOutbox,
  MAX_AUTO_ATTEMPTS,
  onOutboxDrained,
  subscribeOutbox,
} from "../../app/outbox";
import { drainToastMessage, maybeExpirePack } from "../backgroundPack";
import {
  offlineStripMessage,
  offlineThreadMessage,
  outboxSubtitle,
  outboxTitle,
  packGapsLine,
  packStatsLine,
  packSummaryMessage,
  packWaitMessage,
  packingStripMessage,
} from "../planeCopy";
import { packedRowNote } from "../screens/plane/PackedRow";
import { preflightChecks } from "../screens/plane/PreflightChecklist";
import {
  beginPackSession,
  finishPackSession,
  getPackManifest,
  upsertPackedItem,
  clearPack,
} from "../../app/offlinePack";
import { setPackPrefs } from "../../app/packPrefs";
import { __setOffline } from "../../app/offline";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

beforeEach(() => {
  clearOutbox();
  clearPack();
});

describe("outbox: live updates and the reconnect sync summary", () => {
  it("notifies subscribers on queue and discard", () => {
    const fn = jest.fn();
    const off = subscribeOutbox(fn);
    enqueueVote("reddit:r:post:1", Vote.Up, 1, "A post");
    expect(fn).toHaveBeenCalled();
    expect(listOutbox()[0].action).toMatchObject({ title: "A post" });
    off();
  });

  it("reports each drain that did something, tagged auto/manual", async () => {
    enqueueVote("reddit:r:post:1", Vote.Up, 1);
    enqueueComment(
      {
        postId: "reddit:r:post:1",
        parentId: "reddit:r:post:1",
        markdown: "hi",
        postTitle: "T",
      },
      2,
    );
    const heard = jest.fn();
    const off = onOutboxDrained(heard);
    const adapter = {
      vote: jest.fn(async () => ({})),
      submitComment: jest.fn(async () => {
        throw new Error("rate limited");
      }),
    } as any;
    await drainOutbox(() => adapter);
    expect(heard).toHaveBeenCalledWith({
      sent: 1,
      failed: 1,
      newlyFailed: 1,
      maybeSent: 0,
      held: 0,
      trigger: "auto",
    });
    heard.mockClear();
    await drainOutbox(
      () => ({ ...adapter, submitComment: jest.fn(async () => ({})) }),
      "manual",
    );
    expect(heard).toHaveBeenCalledWith({
      sent: 1,
      failed: 0,
      newlyFailed: 0,
      maybeSent: 0,
      held: 0,
      trigger: "manual",
    });
    heard.mockClear();
    await drainOutbox(() => adapter); // empty: silent
    expect(heard).not.toHaveBeenCalled();
    off();
  });

  it("words the summary toast", () => {
    expect(drainToastMessage({ sent: 3, failed: 0, trigger: "auto" })).toBe(
      "Back online — sent 3 queued actions",
    );
    expect(drainToastMessage({ sent: 1, failed: 0, trigger: "auto" })).toBe(
      "Back online — sent 1 queued action",
    );
    expect(drainToastMessage({ sent: 2, failed: 1, trigger: "auto" })).toBe(
      "Sent 2, 1 didn't send — they'll retry",
    );
    expect(drainToastMessage({ sent: 0, failed: 2, trigger: "auto" })).toBe(
      "2 queued actions didn't send — they'll retry",
    );
  });
});

describe("auto-delete (maybeExpirePack)", () => {
  const seed = (packedAt: number) => {
    beginPackSession(packedAt);
    upsertPackedItem({
      id: "a",
      title: "a",
      community: "c",
      source: "reddit",
      commentCount: 0,
      origin: "feed",
      status: "packed",
      packedAt,
    });
    finishPackSession(packedAt, { complete: true });
  };

  it("deletes an expired pack while online", () => {
    setPackPrefs({ expireDays: 3 });
    seed(1);
    expect(maybeExpirePack(4 * DAY)).toBe(true);
    expect(getPackManifest()).toBeNull();
  });

  it("keeps it while offline, and when auto-delete is off", () => {
    seed(1);
    setPackPrefs({ expireDays: 3 });
    __setOffline(true);
    expect(maybeExpirePack(30 * DAY)).toBe(false);
    __setOffline(false);
    setPackPrefs({ expireDays: 0 });
    expect(maybeExpirePack(30 * DAY)).toBe(false);
    expect(getPackManifest()).not.toBeNull();
  });
});

describe("plane copy", () => {
  const now = 10 * HOUR;
  it("the feed strip says where offline content came from", () => {
    expect(
      offlineStripMessage({ source: "pack", at: now - 2 * HOUR }, now),
    ).toBe("Offline · reading your pack from 2 hours ago");
    expect(
      offlineStripMessage({ source: "cache", at: now - 2 * HOUR }, now),
    ).toBe("Offline · from your recent browsing, 2 hours ago");
    expect(offlineStripMessage({ source: "none" }, now)).toMatch(/isn't saved/);
  });

  it("the thread strip notes truncated comments", () => {
    expect(
      offlineThreadMessage({
        packedAt: now - 3 * HOUR,
        commentsPacked: 100,
        commentCount: 1200,
        hasCachedComments: true,
        now,
      }),
    ).toBe(
      "Offline · from your pack, 3 hours ago · first 100 of 1.2k comments",
    );
    expect(
      offlineThreadMessage({ packedAt: null, hasCachedComments: true, now }),
    ).toBe("Offline · from your recent browsing");
    expect(
      offlineThreadMessage({ packedAt: null, hasCachedComments: false, now }),
    ).toBe("Offline · this thread isn't in your pack");
  });

  it("pack stats, gaps and run summaries", () => {
    const stats = {
      threads: 312,
      partial: 12,
      failed: 3,
      images: 1204,
      imagesFailed: 0,
      textOnly: 0,
      truncated: 4,
      bytes: 148 * 1024 * 1024,
    };
    expect(packStatsLine(stats)).toBe("312 threads · 1.2k images · ~148 MB");
    expect(packGapsLine(stats)).toBe(
      "12 missing some comments or images · 3 couldn't be reached",
    );
    const base = {
      total: 10,
      packed: 8,
      partial: 1,
      failed: 1,
      cancelled: false,
      skipped: 0,
      bytes: 0,
      budgetReached: false,
    };
    expect(packSummaryMessage(base)).toBe(
      "Packed 8 threads — 1 partial, 1 unreachable.",
    );
    expect(
      packSummaryMessage({ ...base, cancelled: true, interrupted: "offline" }),
    ).toMatch(/^Lost connection — 8 packed so far/);
    expect(
      packSummaryMessage({ ...base, cancelled: true, interrupted: "stopped" }),
    ).toMatch(/You can continue later/);
    expect(
      packSummaryMessage({
        ...base,
        cancelled: true,
        interrupted: "rateLimited",
        rateLimitedBy: "Reddit",
      }),
    ).toBe(
      "Reddit is limiting requests — 8 packed so far. Continue in a few minutes.",
    );
  });

  it("the feed's packing strip counts threads and says to keep browsing", () => {
    expect(packingStripMessage(null)).toBe(
      "Packing for your flight — keep browsing",
    );
    expect(
      packingStripMessage({ phase: "pack", done: 120, total: 424, title: "x" }),
    ).toBe("Packing for your flight · 120 of 424 — keep browsing");
  });

  it("the rate-limit wait counts down in minutes", () => {
    expect(packWaitMessage("Reddit", 1_000 + 150_000, 1_000)).toBe(
      "Reddit asked Janus to slow down · resuming in 3 minutes",
    );
    expect(packWaitMessage("lemmy.world", 1_000 + 60_000, 1_000)).toBe(
      "lemmy.world asked Janus to slow down · resuming in 1 minute",
    );
    expect(packWaitMessage(undefined, 1_000 + 20_000, 1_000)).toBe(
      "The server asked Janus to slow down · resuming in under a minute",
    );
  });

  it("outbox rows name what will be sent", () => {
    const vote = (target: string, title?: string) => ({
      id: "v",
      action: { kind: "vote" as const, target, vote: Vote.Up, title },
      queuedAt: now - HOUR,
      status: "queued" as const,
    });
    expect(outboxTitle(vote("reddit:r:post:1", "Cats"))).toBe("Upvote · Cats");
    expect(outboxTitle(vote("reddit:r:post:1"), "From the pack")).toBe(
      "Upvote · From the pack",
    );
    expect(outboxTitle(vote("reddit:r:comment:1"))).toBe("Upvote on a comment");
    expect(outboxSubtitle(vote("x"), now)).toBe("Queued 1 hour ago");
    expect(
      outboxSubtitle(
        { ...vote("x"), status: "failed" as const, error: "403" },
        now,
      ),
    ).toBe("Didn't send (403) — retries when you're online");
    // Out of automatic retries: it no longer says so.
    expect(
      outboxSubtitle(
        {
          ...vote("x"),
          status: "failed" as const,
          error: "403",
          attempts: MAX_AUTO_ATTEMPTS,
        },
        now,
      ),
    ).toBe("Didn't send (403)");
  });

  it("a reply that may have posted isn't called unsent, nor retrying", () => {
    const reply = {
      id: "c",
      action: {
        kind: "comment" as const,
        postId: "p",
        parentId: "p",
        markdown: "hi",
        postTitle: "T",
      },
      queuedAt: now - HOUR,
      status: "failed" as const,
      attempts: MAX_AUTO_ATTEMPTS,
    };
    const says =
      "May have posted — check the thread, then discard or send again";
    expect(outboxSubtitle({ ...reply, maybeSent: true }, now)).toBe(says);
    // One 0.7.17 left behind, with only its error to tell.
    expect(
      outboxSubtitle(
        {
          ...reply,
          error:
            "No answer in time — it may have posted. Check the thread before you send it again.",
        },
        now,
      ),
    ).toBe(says);
    expect(
      drainToastMessage({
        sent: 2,
        failed: 2,
        maybeSent: 1,
        trigger: "auto",
      }),
    ).toBe("Sent 2, 1 reply may have posted, 1 didn't send");
  });

  it("packed rows say what's missing", () => {
    const r = {
      id: "a",
      title: "a",
      community: "c",
      source: "reddit",
      commentCount: 500,
      origin: "feed" as const,
      status: "packed" as const,
    };
    expect(packedRowNote(r)).toBeNull(); // v1 row: nothing known
    expect(packedRowNote({ ...r, commentsPacked: 100 })).toBe(
      "First 100 comments",
    );
    expect(packedRowNote({ ...r, status: "partial", textBytes: 10 })).toBe(
      "Comments missing",
    );
    expect(packedRowNote({ ...r, status: "failed" })).toBe(
      "Couldn't be reached",
    );
  });

  it("the pre-flight checklist warns only when it should", () => {
    const ok = preflightChecks({
      includeImages: true,
      aiScanWanted: true,
      aiReady: true,
      freeBytes: 50 * 1024 ** 3,
      plannedBytes: 300 * 1024 ** 2,
      outboxCount: 0,
    });
    expect(ok.map((r) => r.check)).toEqual(["ok", "ok", "ok"]);
    const warn = preflightChecks({
      includeImages: false,
      aiScanWanted: true,
      aiReady: false,
      freeBytes: 600 * 1024 ** 2,
      plannedBytes: 300 * 1024 ** 2,
      outboxCount: 2,
    });
    expect(warn.map((r) => [r.id, r.check])).toEqual([
      ["images", "info"],
      ["ai", "warn"],
      ["storage", "warn"],
      ["outbox", "info"],
    ]);
  });
});

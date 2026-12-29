import * as Notifications from "expo-notifications";
import * as BackgroundFetch from "expo-background-fetch";
import * as TaskManager from "expo-task-manager";

import { buildId } from "../../core/ids";
import { RateLimitError } from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import type { Notification, NotificationKind } from "../../core/model";
import { __setOffline } from "../offline";
import { diffNew, MAX_ALERT_AGE_MS } from "../notify/diff";
import {
  addSeen,
  getAccountLedger,
  getLastBackgroundRun,
  LEDGER_CAP,
} from "../notify/ledger";
import {
  accountPrefs,
  getNotifyPrefs,
  inQuietHours,
  setAccountPrefs,
  setNotifyPrefs,
} from "../notify/prefs";
import { __resetPoller, pollInbox } from "../notify/poller";
import {
  contentFor,
  excerpt,
  EXCERPT_MAX,
  notificationUrl,
  planNotifications,
  setBadge,
} from "../notify/present";
import { classifyEnvironment } from "../notify/environment";
import {
  INBOX_TASK,
  runBackgroundCheck,
  syncBackgroundFetch,
} from "../notify/background";
import {
  __resetNotifyRuntime,
  markNotifyReady,
  setNotifyManager,
  whenSignedIn,
} from "../notify/runtime";
import { parseAppUrl } from "../deepLinks";
import { patchInboxReadState } from "../userCaches";
import { DEFAULT_ACCOUNT_PREFS, type FreshItem } from "../notify/types";

const NOW = Date.UTC(2026, 9, 13, 12, 0, 0);
const MIN = 60_000;

function note(
  n: number,
  kind: NotificationKind,
  opts: {
    read?: boolean;
    at?: number;
    author?: string;
    instance?: string;
    source?: "reddit" | "lemmy";
    text?: string;
  } = {},
): Notification {
  const source = opts.source ?? "lemmy";
  const instance =
    opts.instance ?? (source === "reddit" ? "www.reddit.com" : "lemmy.world");
  const author = opts.author ?? "alice";
  return {
    id: buildId({ source, instance, kind: "message", nativeId: `n:${n}` }),
    dedupKey: `n:${n}`,
    source,
    instance,
    kind,
    read: opts.read ?? false,
    createdAt: opts.at ?? NOW - n * MIN,
    author: {
      id: buildId({ source, instance, kind: "user", nativeId: author }),
      username: author,
      handle: source === "reddit" ? `u/${author}` : `${author}@lemmy.ml`,
    },
    subject: "A post title",
    body: { text: opts.text ?? `reply number ${n}` },
    contextRoute:
      kind === "privateMessage"
        ? undefined
        : {
            source,
            instance,
            kind: "post",
            params:
              source === "reddit"
                ? { permalink: `/r/x/comments/p${n}/title/c${n}/` }
                : { id: String(100 + n), commentId: String(200 + n) },
          },
    ext: { source } as Notification["ext"],
  } as Notification;
}

interface FakeInbox {
  items: Notification[];
  rateLimited?: boolean;
}

function fakeAdapter(
  source: "reddit" | "lemmy",
  username: string,
  inbox: FakeInbox,
  instance = source === "reddit" ? "www.reddit.com" : "lemmy.world",
) {
  const unread = () => inbox.items.filter((i) => !i.read);
  return {
    source,
    instance,
    account: {
      id: buildId({ source, instance, kind: "user", nativeId: username }),
      source,
      instance,
      username,
      isGuest: false,
    },
    getUnreadCount: jest.fn(async () => unread().length),
    getUnreadCounts: jest.fn(async () => {
      if (inbox.rateLimited) throw new RateLimitError(30);
      return {
        inbox: unread().filter((i) => i.kind !== "privateMessage").length,
        messages: unread().filter((i) => i.kind === "privateMessage").length,
      };
    }),
    getInbox: jest.fn(async () => {
      if (inbox.rateLimited) throw new RateLimitError(30);
      return { items: inbox.items.map((i) => ({ ...i })) };
    }),
    markRead: jest.fn(async () => {}),
  } as unknown as SourceAdapter & {
    getInbox: jest.Mock;
    getUnreadCounts: jest.Mock;
  };
}

const fresh = (item: Notification, label = "you@lemmy.world"): FreshItem => ({
  accountId: "lemmy:lemmy.world:user:you",
  accountLabel: label,
  kind:
    item.kind === "privateMessage"
      ? "messages"
      : item.kind === "mention"
        ? "mentions"
        : "replies",
  item,
});

afterEach(() => {
  __resetPoller();
  __resetNotifyRuntime();
});

describe("diffNew", () => {
  const seeded = { seen: [], seeded: true };

  it("seeds an unseeded account silently, recording every id", () => {
    const items = [note(1, "commentReply"), note(2, "mention", { read: true })];
    const r = diffNew(
      items,
      { seen: [], seeded: false },
      DEFAULT_ACCOUNT_PREFS,
      NOW,
    );
    expect(r.fresh).toEqual([]);
    expect(r.ledger.seeded).toBe(true);
    expect(r.ledger.seen.sort()).toEqual(
      items.flatMap((i) => [i.id, i.dedupKey]).sort(),
    );
  });

  it("alerts unread, unseen items of enabled kinds, newest first", () => {
    const items = [
      note(3, "commentReply"),
      note(1, "privateMessage"),
      note(2, "mention", { read: true }),
      note(4, "modAction"),
    ];
    const r = diffNew(items, seeded, DEFAULT_ACCOUNT_PREFS, NOW);
    expect(r.fresh.map((n) => n.dedupKey)).toEqual(["n:1", "n:3"]);
    // Everything on the page is recorded, read or not: its id and its key.
    expect(r.ledger.seen).toHaveLength(8);
  });

  it("never alerts the same id twice (ids, not timestamps)", () => {
    const first = diffNew(
      [note(1, "commentReply")],
      seeded,
      DEFAULT_ACCOUNT_PREFS,
      NOW,
    );
    const again = diffNew(
      [note(1, "commentReply")],
      first.ledger,
      DEFAULT_ACCOUNT_PREFS,
      NOW,
    );
    expect(again.fresh).toEqual([]);
  });

  it("alerts a late-federated Lemmy reply with an old timestamp", () => {
    const late = note(9, "commentReply", { at: NOW - 3 * 24 * 60 * MIN });
    const r = diffNew([late], seeded, DEFAULT_ACCOUNT_PREFS, NOW);
    expect(r.fresh).toHaveLength(1);
  });

  it("skips week-old backlog and disabled kinds (but records them)", () => {
    const old = note(1, "commentReply", { at: NOW - MAX_ALERT_AGE_MS - MIN });
    const dm = note(2, "privateMessage");
    const r = diffNew(
      [old, dm],
      seeded,
      { ...DEFAULT_ACCOUNT_PREFS, messages: false },
      NOW,
    );
    expect(r.fresh).toEqual([]);
    expect(r.ledger.seen).toEqual(expect.arrayContaining([old.id, dm.id]));
  });

  it("a reply seen through one inbox route isn't fresh through another", () => {
    // The JSON inbox names a reply by its fullname, the app API by its
    // notification ids; both key it by the comment.
    const json = {
      ...note(1, "commentReply", { source: "reddit" }),
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "message",
        nativeId: "t1_abc",
      }),
      dedupKey: "t1_abc",
    } as Notification;
    const gql = {
      ...json,
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "message",
        nativeId: "0b5c-uuid",
      }),
    } as Notification;
    const first = diffNew([json], seeded, DEFAULT_ACCOUNT_PREFS, NOW);
    expect(first.fresh).toEqual([json]);
    expect(first.ledger.seen).toEqual([json.id, "t1_abc"]);
    expect(
      diffNew([gql], first.ledger, DEFAULT_ACCOUNT_PREFS, NOW).fresh,
    ).toEqual([]);
    // A group whose id grows (a mention of the same reply arrives) is the
    // same reply.
    const grown = {
      ...gql,
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "message",
        nativeId: "0b5c-uuid,77aa-uuid",
      }),
    } as Notification;
    const second = diffNew([gql], seeded, DEFAULT_ACCOUNT_PREFS, NOW);
    expect(second.fresh).toEqual([gql]);
    expect(
      diffNew([grown], second.ledger, DEFAULT_ACCOUNT_PREFS, NOW).fresh,
    ).toEqual([]);
  });

  it("a ledger written before keys were recorded still dedupes by id", () => {
    const old = { seen: [note(1, "commentReply").id], seeded: true };
    expect(
      diffNew([note(1, "commentReply")], old, DEFAULT_ACCOUNT_PREFS, NOW).fresh,
    ).toEqual([]);
  });

  it("alerts once for a reply that arrives as a reply and a mention", () => {
    const reply = note(1, "commentReply");
    const mention = { ...note(2, "mention"), dedupKey: reply.dedupKey };
    const r = diffNew([mention, reply], seeded, DEFAULT_ACCOUNT_PREFS, NOW);
    expect(r.fresh).toEqual([reply]);
  });

  it("caps the seen ring, keeping the newest", () => {
    const ids = Array.from({ length: LEDGER_CAP + 20 }, (_, i) => `id${i}`);
    const ring = addSeen([], ids);
    expect(ring).toHaveLength(LEDGER_CAP);
    expect(ring[ring.length - 1]).toBe(`id${LEDGER_CAP + 19}`);
    // Re-adding an id moves it to the newest end instead of duplicating.
    const moved = addSeen(["a", "b", "c"], ["a"]);
    expect(moved).toEqual(["b", "c", "a"]);
  });
});

describe("notify prefs", () => {
  it("defaults to off with every kind on, and normalizes junk", () => {
    const p = getNotifyPrefs();
    expect(p.enabled).toBe(false);
    expect(accountPrefs(p, "lemmy:x:user:a")).toEqual(DEFAULT_ACCOUNT_PREFS);
    setAccountPrefs("Lemmy:X:user:A", { mentions: false });
    expect(accountPrefs(getNotifyPrefs(), "lemmy:x:user:a").mentions).toBe(
      false,
    );
    setNotifyPrefs({ content: "bogus" as never });
    expect(getNotifyPrefs().content).toBe("full");
  });

  it("quiet hours wrap past midnight", () => {
    const q = { enabled: true, start: 22 * 60, end: 7 * 60 };
    const at = (h: number, m = 0) => new Date(2026, 0, 1, h, m);
    expect(inQuietHours(q, at(23))).toBe(true);
    expect(inQuietHours(q, at(3))).toBe(true);
    expect(inQuietHours(q, at(7))).toBe(false);
    expect(inQuietHours(q, at(12))).toBe(false);
    expect(inQuietHours({ ...q, enabled: false }, at(23))).toBe(false);
    const day = { enabled: true, start: 9 * 60, end: 17 * 60 };
    expect(inQuietHours(day, at(10))).toBe(true);
    expect(inQuietHours(day, at(18))).toBe(false);
  });
});

describe("pollInbox", () => {
  it("seeds on the first pass, then alerts each new item exactly once", async () => {
    const inbox: FakeInbox = { items: [note(5, "commentReply")] };
    const lemmy = fakeAdapter("lemmy", "you", inbox);
    const first = await pollInbox([lemmy], { now: () => NOW });
    expect(first.fresh).toEqual([]);
    expect(first.unread).toEqual({ inbox: 1, messages: 0 });

    inbox.items = [note(1, "mention"), ...inbox.items];
    const second = await pollInbox([lemmy], { now: () => NOW + MIN });
    expect(second.fresh.map((f) => f.item.dedupKey)).toEqual(["n:1"]);
    expect(second.fresh[0]).toMatchObject({
      kind: "mentions",
      accountLabel: "you@lemmy.world",
    });

    // Same counts, page still fresh: no page read, nothing new.
    lemmy.getInbox.mockClear();
    const third = await pollInbox([lemmy], { now: () => NOW + 2 * MIN });
    expect(lemmy.getInbox).not.toHaveBeenCalled();
    expect(third.fresh).toEqual([]);

    // Read elsewhere: no alert, and the count follows.
    inbox.items = inbox.items.map((i) => ({ ...i, read: true }));
    const fourth = await pollInbox([lemmy], { now: () => NOW + 3 * MIN });
    expect(fourth.fresh).toEqual([]);
    expect(fourth.unread).toEqual({ inbox: 0, messages: 0 });
  });

  it("sums unread over Reddit + two Lemmy accounts and survives a rate limit", async () => {
    const r: FakeInbox = {
      items: [note(1, "privateMessage", { source: "reddit" })],
    };
    const a: FakeInbox = { items: [note(2, "commentReply")] };
    const b: FakeInbox = {
      items: [
        note(3, "mention", { instance: "lemmy.ml" }),
        note(4, "commentReply", { instance: "lemmy.ml" }),
      ],
    };
    const reddit = fakeAdapter("reddit", "me", r);
    const l1 = fakeAdapter("lemmy", "me", a);
    const l2 = fakeAdapter("lemmy", "me", b, "lemmy.ml");
    const res = await pollInbox([reddit, l1, l2], { now: () => NOW });
    expect(res.unread).toEqual({ inbox: 3, messages: 1 });

    // Seeded; now Reddit 429s while Lemmy gets a new reply.
    const before = getAccountLedger(reddit.account.id);
    r.rateLimited = true;
    a.items = [note(0, "commentReply"), ...a.items];
    const next = await pollInbox([reddit, l1, l2], { now: () => NOW + MIN });
    expect(
      next.accounts.find((x) => x.accountId === reddit.account.id)?.error,
    ).toBe("rateLimited");
    expect(getAccountLedger(reddit.account.id)).toEqual(before);
    expect(next.fresh.map((f) => f.item.dedupKey)).toEqual(["n:0"]);
    // Reddit contributes its last known count.
    expect(next.unread).toEqual({ inbox: 4, messages: 1 });
  });

  it("what you marked read stays read when the next check fails", async () => {
    const inbox: FakeInbox = {
      items: [1, 2, 3].map((n) => note(n, "commentReply")),
    };
    const lemmy = fakeAdapter("lemmy", "you", inbox);
    const only = { accounts: [lemmy.account.id] };
    const first = await pollInbox([lemmy], { now: () => NOW });
    expect(first.unread).toEqual({ inbox: 3, messages: 0 });
    inbox.rateLimited = true;
    patchInboxReadState(["n:1"], true, -1, only);
    const second = await pollInbox([lemmy], { now: () => NOW + MIN });
    expect(second.unread).toEqual({ inbox: 2, messages: 0 });
    // Marked read while the check is still waiting for its answer.
    const third = pollInbox([lemmy], { now: () => NOW + 2 * MIN });
    patchInboxReadState("all", true, "zero", only);
    expect((await third).unread).toEqual({ inbox: 0, messages: 0 });
    expect((await pollInbox([lemmy], { now: () => NOW })).unread).toEqual({
      inbox: 0,
      messages: 0,
    });
  });

  it("routine passes poll at background priority; forced ones at visible", async () => {
    const tiers: string[] = [];
    const lemmy = fakeAdapter("lemmy", "you", { items: [note(5, "mention")] });
    (
      lemmy as unknown as { withPriority: (p: string) => unknown }
    ).withPriority = (p: string) => {
      tiers.push(p);
      return lemmy;
    };
    await pollInbox([lemmy], { now: () => NOW });
    await pollInbox([lemmy], { now: () => NOW + MIN, force: true });
    expect(tiers).toEqual(["background", "visible"]);
  });

  it("a page is read only when the cheap unread count moved (or it's stale)", async () => {
    const inbox: FakeInbox = { items: [note(5, "commentReply")] };
    const reddit = fakeAdapter("reddit", "me", inbox);
    await pollInbox([reddit], { now: () => NOW }); // seeds: count + page
    expect(reddit.getUnreadCounts).toHaveBeenCalledTimes(1);
    expect(reddit.getInbox).toHaveBeenCalledTimes(1);
    // Quiet passes inside PAGE_STALE_MS: a count call each, no page reads.
    for (let i = 1; i <= 4; i++)
      await pollInbox([reddit], { now: () => NOW + i * 2 * MIN });
    expect(reddit.getUnreadCounts).toHaveBeenCalledTimes(5);
    expect(reddit.getInbox).toHaveBeenCalledTimes(1);
    // Nothing unread at all: never a page read, stale or not.
    inbox.items = inbox.items.map((i) => ({ ...i, read: true }));
    await pollInbox([reddit], { now: () => NOW + 60 * MIN });
    expect(reddit.getInbox).toHaveBeenCalledTimes(1);
  });

  it("is single-flight and skips guests / offline", async () => {
    const lemmy = fakeAdapter("lemmy", "you", { items: [] });
    const [x, y] = [pollInbox([lemmy]), pollInbox([lemmy])];
    expect(x).toBe(y);
    await x;
    const guest = { ...fakeAdapter("lemmy", "g", { items: [] }) };
    (guest as any).account = { ...guest.account, isGuest: true };
    expect((await pollInbox([guest])).skipped).toBe("signedOut");
    __setOffline(true);
    expect((await pollInbox([lemmy])).skipped).toBe("offline");
  });
});

describe("notification content", () => {
  const reply = note(1, "commentReply", {
    text: "**Great** [point](https://x.y) about\n\nthings",
  });

  it("redacts per content level", () => {
    const full = contentFor(fresh(reply), "full", {
      multiAccount: false,
      passive: false,
    });
    expect(full.title).toBe("alice@lemmy.ml replied to your comment");
    expect(full.subtitle).toBe("A post title");
    expect(full.body).toBe("Great point about things");
    expect(full.threadIdentifier).toBe("lemmy:lemmy.world:user:you");

    const sender = contentFor(fresh(reply), "sender", {
      multiAccount: true,
      passive: false,
    });
    expect(sender.body).toBe("");
    expect(sender.subtitle).toBe("you@lemmy.world");

    const count = contentFor(fresh(reply), "count", {
      multiAccount: false,
      passive: true,
    });
    expect(count).toMatchObject({
      title: "New reply",
      body: "",
      passive: true,
    });
    expect(JSON.stringify(count)).not.toContain("alice");
  });

  it("caps the excerpt", () => {
    const long = note(1, "mention", { text: "word ".repeat(100) });
    const e = excerpt(long);
    expect(e.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(e.endsWith("…")).toBe(true);
  });

  it("links to the thread at the comment, or the conversation", () => {
    const t = parseAppUrl(notificationUrl(fresh(reply)));
    expect(t).toEqual({
      kind: "notification",
      accountId: "lemmy:lemmy.world:user:you",
      notificationId: reply.id,
      postId: "lemmy:lemmy.world:post:101",
      commentId: "lemmy:lemmy.world:comment:201",
      correspondentId: undefined,
      handle: undefined,
    });
    const dm = note(2, "privateMessage");
    expect(parseAppUrl(notificationUrl(fresh(dm)))).toMatchObject({
      kind: "notification",
      correspondentId: dm.author!.id,
      handle: "alice@lemmy.ml",
    });
  });

  it("posts the newest three per account, then one summary", () => {
    const items = [1, 2, 3, 4, 5].map((n) => fresh(note(n, "commentReply")));
    const other = {
      ...fresh(note(9, "privateMessage")),
      accountId: "reddit:www.reddit.com:user:me",
      accountLabel: "u/me",
    };
    const plan = planNotifications([...items, other], "full", {
      passive: false,
      now: NOW,
    });
    const mine = plan.filter(
      (c) => c.threadIdentifier === "lemmy:lemmy.world:user:you",
    );
    expect(mine).toHaveLength(4);
    expect(mine[3]).toMatchObject({
      title: "2 more new replies",
      data: { url: "janus://inbox" },
    });
    expect(
      plan.filter((c) => c.threadIdentifier === other.accountId),
    ).toHaveLength(1);
    // Two accounts: the account names each notification.
    expect(mine[0].subtitle).toBe("you@lemmy.world");
  });

  it("sets the badge only with permission", async () => {
    await setBadge(4);
    expect(Notifications.setBadgeCountAsync).not.toHaveBeenCalled();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: true,
      status: "granted",
    });
    await setBadge(4);
    expect(Notifications.setBadgeCountAsync).toHaveBeenCalledWith(4);
  });
});

describe("classifyEnvironment", () => {
  it("recognises a standalone install", () => {
    const env = classifyEnvironment({
      bundlePath: "/private/var/containers/Bundle/Application/ABC/Janus.app",
      homePath: "/private/var/mobile/Containers/Data/Application/DEF",
      backgroundRefresh: "available",
    });
    expect(env).toMatchObject({
      inLiveContainer: false,
      fixLocalNotifications: "unknown",
      backgroundRefresh: "available",
    });
  });

  it("recognises LiveContainer by env var, classes, or bundle/data paths", () => {
    expect(
      classifyEnvironment({ lcHomePath: "/var/mobile/x" }).inLiveContainer,
    ).toBe(true);
    expect(classifyEnvironment({ lcClassesLoaded: true }).inLiveContainer).toBe(
      true,
    );
    expect(
      classifyEnvironment({
        bundlePath:
          "/private/var/mobile/Containers/Data/Application/LC/Documents/Applications/Janus.app",
      }).inLiveContainer,
    ).toBe(true);
    expect(
      classifyEnvironment({
        bundlePath:
          "/private/var/mobile/Containers/Shared/AppGroup/G/LiveContainer/Applications/Janus.app",
      }).inLiveContainer,
    ).toBe(true);
    expect(
      classifyEnvironment(
        {
          homePath:
            "file:///var/mobile/Containers/Data/Application/LC/Documents/Data/Application/U",
        },
        false,
      ).inLiveContainer,
    ).toBe(true);
  });

  it("reads LiveContainer's Fix Local Notifications state", () => {
    const lc = { lcHomePath: "/x", bundleIdentifier: "com.janus.client" };
    expect(
      classifyEnvironment({ ...lc, lcFixLocalNotifications: true })
        .fixLocalNotifications,
    ).toBe("on");
    expect(
      classifyEnvironment({ ...lc, lcFixLocalNotifications: false })
        .fixLocalNotifications,
    ).toBe("off");
    expect(
      classifyEnvironment({
        ...lc,
        lcFixLocalNotifications: false,
        lcIsSideStore: true,
      }).fixLocalNotifications,
    ).toBe("on");
    expect(
      classifyEnvironment({
        ...lc,
        notificationCenterBundleId: "com.kdt.livecontainer",
      }).fixLocalNotifications,
    ).toBe("on");
    expect(
      classifyEnvironment({
        ...lc,
        notificationCenterBundleId: "com.janus.client",
      }).fixLocalNotifications,
    ).toBe("off");
  });
});

describe("background check", () => {
  it("defines the task at module scope and maps outcomes to fetch results", async () => {
    const tasks = (globalThis as any).__definedTasks;
    expect(typeof tasks[INBOX_TASK]).toBe("function");
    // Disabled → NoData.
    expect(await tasks[INBOX_TASK]({})).toBe(
      BackgroundFetch.BackgroundFetchResult.NoData,
    );
  });

  it("skips while notifications are off", async () => {
    const post = jest.fn();
    expect(await runBackgroundCheck({ signedIn: async () => [], post })).toBe(
      "skipped",
    );
    expect(post).not.toHaveBeenCalled();
    expect(getLastBackgroundRun()?.result).toBe("skipped");
  });

  it("posts each new item once, sets the badge, and records the run", async () => {
    setNotifyPrefs({ enabled: true });
    const inbox: FakeInbox = { items: [note(5, "commentReply")] };
    const lemmy = fakeAdapter("lemmy", "you", inbox);
    const post = jest.fn(async () => {});
    const badge = jest.fn(async () => {});
    const deps = { signedIn: async () => [lemmy], post, badge, now: () => NOW };
    // Seeding pass: nothing posted.
    expect(await runBackgroundCheck(deps)).toBe("none");
    inbox.items = [
      note(1, "privateMessage"),
      note(2, "commentReply"),
      ...inbox.items,
    ];
    expect(
      await runBackgroundCheck({ ...deps, now: () => NOW + 20 * MIN }),
    ).toBe("new");
    expect(post).toHaveBeenCalledTimes(2);
    expect(badge).toHaveBeenLastCalledWith(3);
    expect(getLastBackgroundRun()).toMatchObject({ result: "new", posted: 2 });
    // Already notified: the next pass posts nothing.
    post.mockClear();
    expect(
      await runBackgroundCheck({ ...deps, now: () => NOW + 40 * MIN }),
    ).toBe("none");
    expect(post).not.toHaveBeenCalled();
  });

  it("posts passively during quiet hours", async () => {
    const at = new Date(2026, 9, 13, 23, 30).getTime();
    setNotifyPrefs({
      enabled: true,
      quietHours: { enabled: true, start: 22 * 60, end: 7 * 60 },
    });
    const inbox: FakeInbox = { items: [] };
    const lemmy = fakeAdapter("lemmy", "you", inbox);
    const post = jest.fn(async () => {});
    const deps = {
      signedIn: async () => [lemmy],
      post,
      badge: async () => {},
      now: () => at,
    };
    await runBackgroundCheck(deps);
    inbox.items = [note(1, "mention", { at: at - MIN })];
    await runBackgroundCheck({ ...deps, now: () => at + MIN });
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ passive: true }),
    );
  });

  it("waits for the app's launch before reading accounts", async () => {
    const manager = { signedInAdapters: () => ["a"] } as any;
    setNotifyManager(manager);
    const waiting = whenSignedIn(1000);
    markNotifyReady();
    expect(await waiting).toEqual(["a"]);
    __resetNotifyRuntime();
    expect(await whenSignedIn(5)).toBeNull();
  });

  it("registers the fetch task with the master switch", async () => {
    await syncBackgroundFetch(true);
    expect(BackgroundFetch.registerTaskAsync).toHaveBeenCalledWith(
      INBOX_TASK,
      expect.objectContaining({ minimumInterval: 900 }),
    );
    (TaskManager.isTaskRegisteredAsync as jest.Mock).mockResolvedValueOnce(
      true,
    );
    await syncBackgroundFetch(false);
    expect(BackgroundFetch.unregisterTaskAsync).toHaveBeenCalledWith(
      INBOX_TASK,
    );
  });
});

import { createGroupFeed } from "../groupFeed";
import type { AccountManager } from "../../app/AccountManager";
import type { CommunityAddress } from "../../app/feedGroups";
import type { SourceAdapter } from "../../core/adapter";
import type { Post } from "../../core/model";
import { buildId } from "../../core/ids";
import { NetworkError, NotFoundError } from "../../core/errors";
import { lid } from "../../sources/lemmy/mappers";

function post(id: string): Post {
  return { id, title: id } as unknown as Post;
}

const lemmyAccount = (instance: string, name = "__guest__") => ({
  id: lid(instance, "user", name),
  source: "lemmy" as const,
  instance,
  username: name,
  isGuest: name === "__guest__",
});

/** A manager stub exposing only what groupFeed touches. */
function fakeManager(over: {
  reddit?: Partial<SourceAdapter>;
  lemmyByInstance?: Record<string, Partial<SourceAdapter>>;
  /** Instances you have an account on (their adapters come from the above). */
  signedIn?: string[];
}): AccountManager {
  const reddit = {
    source: "reddit",
    instance: "www.reddit.com",
    ...over.reddit,
  } as SourceAdapter;
  const lemmy = (instance: string) =>
    ({
      source: "lemmy",
      instance,
      account: lemmyAccount(
        instance,
        over.signedIn?.includes(instance) ? "me" : undefined,
      ),
      ...over.lemmyByInstance?.[instance],
    }) as SourceAdapter;
  return {
    defaultLemmy: "lemmy.ml",
    reddit: () => reddit,
    adapterForEntity: (e: { source: string; instance: string }) =>
      lemmy(e.instance),
    signedInAdapters: () => [reddit, ...(over.signedIn ?? []).map(lemmy)],
  } as unknown as AccountManager;
}

describe("createGroupFeed", () => {
  const members: CommunityAddress[] = [
    { source: "reddit", name: "privacy" },
    { source: "lemmy", instance: "lemmy.ml", name: "privacy" },
    { source: "lemmy", instance: "hexbear.net", name: "technology" },
  ];

  it("resolves each member on its own instance and merges round-robin", async () => {
    const redditFeed = jest.fn(async (_q: { communityId: string }) => {
      // Reddit routing id is built offline from the subreddit name.
      expect(buildId).toBeDefined();
      return { items: [post("r1")], nextCursor: undefined };
    });
    const mlResolve = jest.fn(async (_url: string) => ({
      kind: "community" as const,
      id: buildId({
        source: "lemmy",
        instance: "lemmy.ml",
        kind: "community",
        nativeId: "10",
      }),
    }));
    const mlFeed = jest.fn(async () => ({ items: [post("m1")] }));
    const hexResolve = jest.fn(async () => ({
      kind: "community" as const,
      id: buildId({
        source: "lemmy",
        instance: "hexbear.net",
        kind: "community",
        nativeId: "20",
      }),
    }));
    const hexFeed = jest.fn(async () => ({ items: [post("h1")] }));

    const manager = fakeManager({
      reddit: { getFeed: redditFeed as never },
      lemmyByInstance: {
        "lemmy.ml": {
          resolveRemoteUrl: mlResolve as never,
          getFeed: mlFeed as never,
        },
        "hexbear.net": {
          resolveRemoteUrl: hexResolve as never,
          getFeed: hexFeed as never,
        },
      },
    });

    const page = await createGroupFeed(manager, members, { sort: "hot" })({
      limit: 25,
    });
    expect(page.items.map((p) => p.id)).toEqual(["r1", "m1", "h1"]);
    // Each Lemmy member resolved against its own instance URL.
    expect(mlResolve).toHaveBeenCalledWith("https://lemmy.ml/c/privacy");
    expect(hexResolve).toHaveBeenCalledWith("https://hexbear.net/c/technology");
  });

  it("drops members that fail to resolve without sinking the group", async () => {
    const manager = fakeManager({
      reddit: { getFeed: (async () => ({ items: [post("r1")] })) as never },
      lemmyByInstance: {
        "lemmy.ml": {
          resolveRemoteUrl: (async () => {
            throw new Error("instance down");
          }) as never,
          getFeed: (async () => ({ items: [post("m1")] })) as never,
        },
      },
    });
    const page = await createGroupFeed(
      manager,
      [
        { source: "reddit", name: "privacy" },
        { source: "lemmy", instance: "lemmy.ml", name: "privacy" },
      ],
      {},
    )({ limit: 25 });
    expect(page.items.map((p) => p.id)).toEqual(["r1"]); // lemmy dropped
  });

  it("resolves only once across pages", async () => {
    const resolve = jest.fn(async () => ({
      kind: "community" as const,
      id: buildId({
        source: "lemmy",
        instance: "lemmy.ml",
        kind: "community",
        nativeId: "10",
      }),
    }));
    const getFeed = jest.fn(async () => ({ items: [post("m1")] }));
    const manager = fakeManager({
      lemmyByInstance: {
        "lemmy.ml": {
          resolveRemoteUrl: resolve as never,
          getFeed: getFeed as never,
        },
      },
    });
    const feed = createGroupFeed(
      manager,
      [{ source: "lemmy", instance: "lemmy.ml", name: "privacy" }],
      {},
    );
    await feed({ limit: 25 });
    await feed({ limit: 25 });
    expect(resolve).toHaveBeenCalledTimes(1); // cached in the closure
  });
});

describe("a Lemmy member, read through an account of yours", () => {
  const URL = "https://programming.dev/c/programming";
  const member: CommunityAddress = {
    source: "lemmy",
    instance: "programming.dev",
    name: "programming",
  };
  /** An instance's adapter: what it calls the community, and what it holds. */
  const instance = (
    name: string,
    knows:
      | { subscription?: string; localSubscriberCount?: number }
      | Error
      | "never" = {},
  ) => ({
    resolveRemoteUrl: jest.fn(async () => {
      if (knows === "never") return new Promise(() => {});
      if (knows instanceof Error) throw knows;
      return { kind: "community", id: lid(name, "community", 7) };
    }) as never,
    getCommunity: jest.fn(async () => ({
      subscription: "none",
      ...(knows as object),
    })) as never,
    getFeed: jest.fn(async (q: { communityId: string }) => ({
      items: [post(`${name}:${q.communityId.split(":").pop()}`)],
    })) as never,
  });
  const read = async (
    lemmyByInstance: Record<string, ReturnType<typeof instance>>,
    signedIn = ["hexbear.net", "lemmy.ml"],
  ) => {
    const manager = fakeManager({ lemmyByInstance, signedIn });
    const page = await createGroupFeed(manager, [member], {})({ limit: 5 });
    return page.items.map((p) => p.id);
  };

  it("goes through the one that carries it, so you can vote and reply", async () => {
    const at = {
      "programming.dev": instance("programming.dev"),
      "hexbear.net": instance(
        "hexbear.net",
        new NetworkError("Lemmy: couldnt_find_object", 400),
      ),
      "lemmy.ml": instance("lemmy.ml", { localSubscriberCount: 1279 }),
    };
    expect(await read(at)).toEqual(["lemmy.ml:7"]);
    expect(at["lemmy.ml"].resolveRemoteUrl).toHaveBeenCalledWith(URL);
    // Built again (another sort): nobody is asked twice, not even to say no.
    expect(await read(at)).toEqual(["lemmy.ml:7"]);
    for (const name of ["hexbear.net", "lemmy.ml"] as const)
      expect(at[name].resolveRemoteUrl).toHaveBeenCalledTimes(1);
    expect(at["programming.dev"].resolveRemoteUrl).not.toHaveBeenCalled();
  });

  it("prefers the account that follows it", async () => {
    expect(
      await read({
        "hexbear.net": instance("hexbear.net", { localSubscriberCount: 3 }),
        "lemmy.ml": instance("lemmy.ml", { subscription: "subscribed" }),
      }),
    ).toEqual(["lemmy.ml:7"]);
  });

  it("a copy nobody there follows gets no new posts: the home instance has them", async () => {
    expect(
      await read({
        "programming.dev": instance("programming.dev"),
        "hexbear.net": instance("hexbear.net", { localSubscriberCount: 0 }),
        "lemmy.ml": instance("lemmy.ml", new NetworkError("timed out")),
      }),
    ).toEqual(["programming.dev:7"]);
  });

  it("an account on its home instance needs no detour", async () => {
    const at = {
      "programming.dev": instance("programming.dev"),
      "lemmy.ml": instance("lemmy.ml", { subscription: "subscribed" }),
    };
    expect(await read(at, ["lemmy.ml", "programming.dev"])).toEqual([
      "programming.dev:7",
    ]);
    expect(at["lemmy.ml"].resolveRemoteUrl).not.toHaveBeenCalled();
  });

  it("an instance that takes too long to answer doesn't hold the group", async () => {
    jest.useFakeTimers();
    try {
      let got: string[] | undefined;
      void read({
        "programming.dev": instance("programming.dev"),
        "hexbear.net": instance("hexbear.net", "never"),
        "lemmy.ml": instance("lemmy.ml", "never"),
      }).then((ids) => (got = ids));
      await jest.advanceTimersByTimeAsync(3_900);
      expect(got).toBeUndefined();
      await jest.advanceTimersByTimeAsync(200);
      expect(got).toEqual(["programming.dev:7"]);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("a member that can't be looked up", () => {
  const ml: CommunityAddress = {
    source: "lemmy",
    instance: "lemmy.ml",
    name: "privacy",
  };
  const found = { kind: "community", id: lid("lemmy.ml", "community", 10) };

  it("is named as missing, and tried again when the feed starts over", async () => {
    const resolve = jest
      .fn()
      .mockRejectedValueOnce(new NetworkError("lemmy.ml timed out."))
      .mockResolvedValue(found);
    const manager = fakeManager({
      reddit: { getFeed: (async () => ({ items: [post("r1")] })) as never },
      lemmyByInstance: {
        "lemmy.ml": {
          resolveRemoteUrl: resolve as never,
          getFeed: (async () => ({ items: [post("m1")] })) as never,
        },
      },
    });
    const feed = createGroupFeed(
      manager,
      [{ source: "reddit", name: "privacy" }, ml],
      {},
    );
    const page = await feed({ limit: 25 });
    expect(page.items.map((p) => p.id)).toEqual(["r1"]);
    expect(page.partialFailures).toMatchObject([{ instance: "lemmy.ml" }]);

    const again = await feed({ limit: 25 });
    expect(again.items.map((p) => p.id)).toEqual(["r1", "m1"]);
    expect(again.partialFailures).toBeUndefined();
  });

  it("one that no longer exists is left out without a word", async () => {
    const manager = fakeManager({
      reddit: { getFeed: (async () => ({ items: [post("r1")] })) as never },
      lemmyByInstance: {
        "lemmy.ml": {
          resolveRemoteUrl: (async () => {
            throw new NotFoundError();
          }) as never,
        },
      },
    });
    const page = await createGroupFeed(
      manager,
      [{ source: "reddit", name: "privacy" }, ml],
      {},
    )({ limit: 25 });
    expect(page.partialFailures).toBeUndefined();
  });

  it("nobody could be: the feed failed, it isn't empty", async () => {
    const manager = fakeManager({
      lemmyByInstance: {
        "lemmy.ml": {
          resolveRemoteUrl: (async () => {
            throw new NetworkError("lemmy.ml timed out.");
          }) as never,
        },
      },
    });
    await expect(
      createGroupFeed(manager, [ml], {})({ limit: 25 }),
    ).rejects.toThrow("lemmy.ml timed out.");
  });
});

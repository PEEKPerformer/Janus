import { readFileSync } from "fs";
import { join } from "path";

import type { AccountRef } from "../../../core/adapter";
import type { JanusId } from "../../../core/ids";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  ParseError,
} from "../../../core/errors";
import { Vote } from "../../../core/vote";
import {
  RedditAdapter,
  webGqlResult,
  type RedditBrowserBridge,
} from "../reddit-adapter";
import { rid } from "../mappers/shared";
import { redirected } from "../routeMarks";
import { __resetRoutesForTests } from "../routes";
import type { RedditTransport } from "../transport";

beforeEach(() => __resetRoutesForTests());

type Call = { url: string; opts: any };

function signedIn(
  respond: (url: string, opts: any) => unknown,
  extra: { browser?: RedditBrowserBridge; account?: AccountRef } = {},
) {
  const calls: Call[] = [];
  const transport = {
    request: async (url: string, opts: any = {}) => {
      calls.push({ url, opts });
      if (opts.requireAuth && !opts.auth?.modhash)
        throw new NotAuthenticatedError();
      const r = respond(url, opts);
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as RedditTransport;
  const adapter = new RedditAdapter({
    transport,
    auth: { modhash: "mh" },
    account: {
      id: "reddit:www.reddit.com:user:me",
      source: "reddit",
      instance: "www.reddit.com",
      username: "me",
      isGuest: false,
    } as never,
    webCookie: async (n) =>
      n === "csrf_token" ? "csrf1" : n === "token_v2" ? "tv2" : undefined,
    ...extra,
  });
  return { adapter, calls };
}

const gqlOk = (op: string) =>
  JSON.stringify({
    data: { [op[0].toLowerCase() + op.slice(1)]: { ok: true, errors: null } },
    errors: [],
  });

describe("a vote's result", () => {
  it("has no score, since Reddit never answers with one (a 0 read as 0 points)", async () => {
    const { adapter } = signedIn(() => ({}));
    expect(
      await adapter.vote(rid("post", "t3_abc") as JanusId, Vote.Up),
    ).toEqual({ userVote: Vote.Up });
  });
});

describe("classic writes: www, then oauth.reddit.com with the session's token_v2", () => {
  it("www carries reddit.com's own headers; a refusal goes to oauth with the bearer", async () => {
    const { adapter, calls } = signedIn((u) =>
      u.startsWith("https://www.") ? new ForbiddenError() : {},
    );
    await adapter.vote(rid("post", "t3_abc") as JanusId, Vote.Up);
    expect(calls[0].url).toBe("https://www.reddit.com/api/vote");
    expect(calls[0].opts.headers).toMatchObject({
      Origin: "https://www.reddit.com",
      "Sec-Fetch-Site": "same-origin",
    });
    expect(calls[1].url).toBe("https://oauth.reddit.com/api/vote");
    expect(calls[1].opts.headers.Authorization).toBe("Bearer tv2");
    expect(calls[1].opts.auth).toEqual({});
    expect(calls[1].opts.body).toEqual({ id: "t3_abc", dir: Vote.Up });
    expect(calls).toHaveLength(2);
  });

  it("a timeout or lost signal never resends a write", async () => {
    const { adapter, calls } = signedIn(() => new NetworkError("timeout"));
    await expect(
      adapter.submitComment({
        parentId: rid("post", "t3_abc") as JanusId,
        postId: rid("post", "t3_abc") as JanusId,
        markdown: "hi",
      }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toHaveLength(1);
  });

  it("health is per endpoint: compose refusing doesn't move votes", async () => {
    const { adapter, calls } = signedIn((u) =>
      u.endsWith("/api/compose") ? new ForbiddenError() : {},
    );
    for (let i = 0; i < 3; i++)
      await adapter
        .sendMessage({ to: "x", subject: "s", markdown: "m" } as never)
        .catch(() => {});
    calls.length = 0;
    await adapter.vote(rid("post", "t3_abc") as JanusId, Vote.Up);
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["www.reddit.com"]);
  });
});

describe("the web app's own way, when every classic route refuses", () => {
  const refuseClassic =
    (respond: (u: string, o: any) => unknown) => (u: string, o: any) =>
      u.includes("/api/") ? new ForbiddenError() : respond(u, o);

  it("votes and saves with reddit.com's GraphQL operations", async () => {
    const { adapter, calls } = signedIn(
      refuseClassic((_u, o) => {
        const op = JSON.parse(o.rawBody).operation;
        return gqlOk(op);
      }),
    );
    await adapter.vote(rid("comment", "t1_c1") as JanusId, Vote.Down);
    await adapter.save(rid("post", "t3_p1") as JanusId, true);
    const gql = calls.filter((c) => c.url.endsWith("/svc/shreddit/graphql"));
    expect(gql.map((c) => JSON.parse(c.opts.rawBody))).toEqual([
      {
        operation: "UpdateCommentVoteState",
        variables: { input: { commentId: "t1_c1", voteState: "DOWN" } },
        csrf_token: "csrf1",
      },
      {
        operation: "UpdatePostSaveState",
        variables: { input: { postId: "t3_p1", saveState: "SAVED" } },
        csrf_token: "csrf1",
      },
    ]);
  });

  it("subscribes by the community's t5_ id", async () => {
    const { adapter, calls } = signedIn(
      refuseClassic((u, o) =>
        u.includes("/r/pics/about")
          ? { data: { name: "t5_2qh0u", display_name: "pics" } }
          : o.rawBody
            ? gqlOk("UpdateSubredditSubscriptions")
            : {},
      ),
    );
    await adapter
      .setSubscription(rid("community", "pics") as JanusId, true)
      .catch(() => {});
    const gql = calls.find((c) => c.url.endsWith("/graphql"))!;
    expect(JSON.parse(gql.opts.rawBody).variables).toEqual({
      input: {
        inputs: [{ subredditId: "t5_2qh0u", subscribeState: "SUBSCRIBED" }],
      },
    });
  });

  it("comments through reddit.com's comment form and returns the new comment", async () => {
    const created = readFileSync(
      join(__dirname, "../__fixtures__/shredditMoreNested.html"),
      "utf8",
    );
    const { adapter, calls } = signedIn(refuseClassic(() => created));
    const c = await adapter.submitComment({
      parentId: rid("comment", "t1_parent") as JanusId,
      postId: rid("post", "t3_post1") as JanusId,
      markdown: "hello **there**",
    });
    const form = calls.find((x) => x.url.includes("/create-comment"))!;
    expect(form.url).toBe(
      "https://www.reddit.com/svc/shreddit/t3_post1/create-comment",
    );
    const fields = new URLSearchParams(form.opts.rawBody);
    expect(fields.get("content")).toBe("hello **there**");
    expect(fields.get("mode")).toBe("markdown");
    expect(fields.get("parentId")).toBe("t1_parent");
    expect(fields.get("csrf_token")).toBe("csrf1");
    expect(c.id).toMatch(/^reddit:www\.reddit\.com:comment:t1_/);
  });

  it("a comment form that says no is an error, not a phantom comment", async () => {
    const { adapter } = signedIn(
      refuseClassic(
        () =>
          '<faceplate-alert level="error" message="Unable to create comment" data-action-info-error-codes="[&quot;RATE_LIMITED&quot;]" data-action-info-reason="Slow down"></faceplate-alert>',
      ),
    );
    await expect(
      adapter.submitComment({
        parentId: rid("post", "t3_p") as JanusId,
        postId: rid("post", "t3_p") as JanusId,
        markdown: "x",
      }),
    ).rejects.toThrow(/Slow down/);
  });

  it("a comment form that says neither yes nor no may have posted", async () => {
    const { adapter } = signedIn(refuseClassic(() => "<html>hello</html>"));
    const e = await adapter
      .submitComment({
        parentId: rid("post", "t3_p") as JanusId,
        postId: rid("post", "t3_p") as JanusId,
        markdown: "x",
      })
      .catch((x) => x);
    expect(e).toBeInstanceOf(ParseError);
  });

  describe("a 200 web page where a write's answer was expected", () => {
    const created = readFileSync(
      join(__dirname, "../__fixtures__/shredditMoreNested.html"),
      "utf8",
    );
    const comment = {
      parentId: rid("post", "t3_post1") as JanusId,
      postId: rid("post", "t3_post1") as JanusId,
      markdown: "once",
    };

    it("stops a comment: it may have been posted", async () => {
      const { adapter, calls } = signedIn((u) =>
        u.includes("/api/")
          ? new ParseError("Reddit sent a web page.", u)
          : created,
      );
      await expect(adapter.submitComment(comment)).rejects.toBeInstanceOf(
        ParseError,
      );
      expect(calls.map((c) => c.url)).toEqual([
        "https://www.reddit.com/api/comment",
      ]);
      expect(calls[0].opts.idempotent).toBe(false);
    });

    it("lets a comment move on when the page came by redirect (a login wall)", async () => {
      const { adapter, calls } = signedIn((u) =>
        u.includes("/api/")
          ? redirected(new ParseError("login wall"))
          : created,
      );
      const c = await adapter.submitComment(comment);
      expect(c.id).toMatch(/^reddit:www\.reddit\.com:comment:t1_/);
      expect(
        calls.map((x) => new URL(x.url).host + new URL(x.url).pathname),
      ).toEqual([
        "www.reddit.com/api/comment",
        "oauth.reddit.com/api/comment",
        "www.reddit.com/svc/shreddit/t3_post1/create-comment",
      ]);
    });

    it("lets a vote move on: a second vote is harmless", async () => {
      const { adapter, calls } = signedIn((u, o) =>
        u.includes("/api/")
          ? new ParseError("Reddit sent a web page.")
          : gqlOk(JSON.parse(o.rawBody).operation),
      );
      await adapter.vote(rid("post", "t3_p") as JanusId, Vote.Up);
      expect(
        calls.map((c) => new URL(c.url).host + new URL(c.url).pathname),
      ).toEqual([
        "www.reddit.com/api/vote",
        "oauth.reddit.com/api/vote",
        "www.reddit.com/svc/shreddit/graphql",
      ]);
    });
  });

  it("signed out, the web app isn't asked: the classic refusal stands", async () => {
    // A guest, even one with a stale modhash around.
    const { adapter, calls } = signedIn(() => new ForbiddenError("nope"), {
      account: {
        id: rid("user", "__guest__"),
        source: "reddit",
        instance: "www.reddit.com",
        username: "Guest",
        isGuest: true,
      },
    });
    await expect(
      adapter.vote(rid("post", "t3_p") as JanusId, Vote.Up),
    ).rejects.toThrow("nope");
    await expect(
      adapter.submitComment({
        parentId: rid("post", "t3_p") as JanusId,
        postId: rid("post", "t3_p") as JanusId,
        markdown: "x",
      }),
    ).rejects.toThrow("nope");
    expect(calls.some((c) => c.url.includes("/svc/shreddit/"))).toBe(false);
  });

  it("if Reddit turns the app's GraphQL away, reddit.com itself sends it", async () => {
    const browser = {
      fetch: jest.fn(async () => ({
        status: 200,
        text: gqlOk("UpdatePostVoteState"),
      })),
      csrfToken: jest.fn(async () => "page-csrf"),
    };
    const { adapter } = signedIn(() => new ForbiddenError(), { browser });
    await adapter.vote(rid("post", "t3_p") as JanusId, Vote.Up);
    expect(browser.fetch).toHaveBeenCalledWith(
      "https://www.reddit.com/svc/shreddit/graphql",
      expect.objectContaining({ method: "POST" }),
    );
    const sent = JSON.parse(
      (browser.fetch.mock.calls[0] as unknown as [string, { body: string }])[1]
        .body,
    );
    expect(sent.csrf_token).toBe("page-csrf");
  });
});

describe("webGqlResult", () => {
  it("accepts ok, and finds CreatePost's createSubredditPost", () => {
    expect(
      webGqlResult("UpdatePostVoteState", gqlOk("UpdatePostVoteState")),
    ).toMatchObject({ ok: true });
    expect(
      webGqlResult(
        "CreatePost",
        JSON.stringify({
          data: { createSubredditPost: { ok: true, post: { id: "t3_n" } } },
          errors: [],
        }),
      ),
    ).toMatchObject({ post: { id: "t3_n" } });
  });

  it("maps auth, permission, warnings and block pages to errors", () => {
    const err = (code: string) =>
      JSON.stringify({
        data: { x: null },
        errors: [{ message: "m", extensions: { code } }],
      });
    expect(() => webGqlResult("X", err("NOT_AUTHENTICATED"))).toThrow(
      NotAuthenticatedError,
    );
    expect(() => webGqlResult("X", err("FORBIDDEN"))).toThrow(ForbiddenError);
    expect(() =>
      webGqlResult(
        "X",
        JSON.stringify({
          data: { x: { ok: true } },
          errors: [],
          extensions: { warnings: [{ message: "Fallback value returned" }] },
        }),
      ),
    ).toThrow(/rejected/);
    expect(() => webGqlResult("X", "<html>blocked</html>")).toThrow(
      ForbiddenError,
    );
    expect(() =>
      webGqlResult(
        "X",
        JSON.stringify({ error: { code: "CHALLENGE_REQUIRED" } }),
      ),
    ).toThrow(/human check/);
  });
});

describe("web pages through reddit.com itself", () => {
  it("a page Reddit refuses the app is fetched by the hidden browser", async () => {
    const listing = readFileSync(
      join(__dirname, "../__fixtures__/shredditListing.html"),
      "utf8",
    );
    const browser = {
      fetch: jest.fn(async () => ({ status: 200, text: listing })),
      csrfToken: async () => undefined,
    };
    const { adapter } = signedIn(
      (u) =>
        u.includes(".json")
          ? new ForbiddenError()
          : "<html>You've been blocked by network security.</html>",
      { browser },
    );
    const page = await adapter.getFeed({ listingType: "home" }, {});
    expect(browser.fetch).toHaveBeenCalledWith(
      "https://www.reddit.com/hot/",
      expect.anything(),
    );
    expect(page.items.length).toBeGreaterThan(3);
  });
});

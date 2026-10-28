import { readdirSync, readFileSync } from "fs";
import { join } from "path";

import { NotAuthenticatedError, NotFoundError } from "../../../../core/errors";
import { Vote } from "../../../../core/vote";
import { isFinal, isPreflight, isRefused } from "../../routeMarks";
import { GqlAuthError } from "../errors";
import { __resetGqlRegistryForTests } from "../operations";
import { WRITE_OPS } from "../ops/writes";
import { fakeGqlCtx, type FakeRoute } from "../testing/fakeCtx";
import * as votes from "../writes/votes";
import { gqlSave, gqlVote } from "../writes/votes";

beforeEach(() => __resetGqlRegistryForTests());

const ok = (root: string): FakeRoute => ({
  body: { data: { [root]: { ok: true, errors: null } } },
});

/**
 * What Reddit would answer each write, so a missing guest check would show
 * as a write that worked. A post save answers a guest exactly this.
 */
const wouldBe = {
  UpdatePostVoteState: ok("updatePostVoteState"),
  UpdateCommentVoteState: ok("updateCommentVoteState"),
  UpdatePostSaveState: "UpdatePostSaveState-guest-silent-ok",
  UpdateCommentSaveState: ok("updateCommentSaveState"),
} as const;

describe("a guest", () => {
  const writes: Record<
    keyof typeof votes,
    (ctx: ReturnType<typeof fakeGqlCtx>) => Promise<unknown>
  > = {
    gqlVote: (ctx) => gqlVote(ctx, "t3_x", Vote.Up),
    gqlSave: (ctx) => gqlSave(ctx, "t3_x", true),
  };
  const comments: typeof writes = {
    gqlVote: (ctx) => gqlVote(ctx, "t1_x", Vote.Down),
    gqlSave: (ctx) => gqlSave(ctx, "t1_x", true),
  };

  it("sends nothing and is told to sign in, on a post or a comment", async () => {
    for (const guest of [
      { account: "guest" as const },
      // Signed in, but the web session lapsed to a guest token.
      { account: "me" as const, tokenKind: "guest" as const },
    ])
      for (const [name, write] of [
        ...Object.entries(writes),
        ...Object.entries(comments),
      ]) {
        const ctx = fakeGqlCtx({ responses: wouldBe, ...guest });
        const e = await write(ctx).catch((x) => x);
        expect([name, e]).toEqual([name, expect.any(NotAuthenticatedError)]);
        expect([name, isPreflight(e)]).toEqual([name, true]);
        expect([name, ctx.calls]).toEqual([name, []]);
      }
  });

  it("covers every write in the module", () => {
    const exported = Object.entries(votes)
      .filter(([, v]) => typeof v === "function")
      .map(([k]) => k);
    expect(exported.sort()).toEqual(Object.keys(writes).sort());
  });
});

describe("gqlVote", () => {
  it("sends the vote it wants on a post", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlVote(ctx, "t3_1abcde", Vote.Up);
    await gqlVote(ctx, "t3_1abcde", Vote.Down);
    await gqlVote(ctx, "t3_1abcde", Vote.None);
    expect(ctx.calls).toEqual(
      ["UP", "DOWN", "NONE"].map((voteState) => ({
        op: "UpdatePostVoteState",
        vars: { input: { postId: "t3_1abcde", voteState } },
      })),
    );
  });

  it("votes on a comment by its own op", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlVote(ctx, "t1_abc", Vote.Down);
    expect(ctx.calls).toEqual([
      {
        op: "UpdateCommentVoteState",
        vars: { input: { commentId: "t1_abc", voteState: "DOWN" } },
      },
    ]);
  });

  it("reads a bare id as a post", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlVote(ctx, "1abcde", Vote.Up);
    expect(ctx.calls[0].vars.input.postId).toBe("t3_1abcde");
  });

  it("says a session Reddit no longer takes needs signing in, and may move on", async () => {
    // Signed in by Janus's reckoning; Reddit answers as it does a guest.
    const ctx = fakeGqlCtx({
      responses: { UpdateCommentVoteState: "UpdateCommentVoteState-guest" },
      account: "me",
    });
    const e = await gqlVote(ctx, "t1_abc", Vote.Up).catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isRefused(e)).toBe(true);
    expect(isPreflight(e)).toBe(false);
  });
});

describe("gqlSave", () => {
  it("saves and unsaves a post", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlSave(ctx, "t3_1abcde", true);
    await gqlSave(ctx, "t3_1abcde", false);
    expect(ctx.calls).toEqual([
      {
        op: "UpdatePostSaveState",
        vars: { input: { postId: "t3_1abcde", saveState: "SAVED" } },
      },
      {
        op: "UpdatePostSaveState",
        vars: { input: { postId: "t3_1abcde", saveState: "NONE" } },
      },
    ]);
  });

  it("saves a comment by its own op", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlSave(ctx, "t1_abc", true);
    expect(ctx.calls).toEqual([
      {
        op: "UpdateCommentSaveState",
        vars: { input: { commentId: "t1_abc", saveState: "SAVED" } },
      },
    ]);
  });

  it("takes a refusal with no reason as Reddit's final answer", async () => {
    const ctx = fakeGqlCtx({
      responses: { UpdateCommentSaveState: "UpdateCommentSaveState-guest" },
      account: "me",
    });
    const e = await gqlSave(ctx, "t1_abc", true).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("Reddit rejected UpdateCommentSaveState: rejected");
    expect(isFinal(e)).toBe(true);
  });
});

describe("every write", () => {
  const dir = join(__dirname, "../writes");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));

  it("goes through ctx.mutate, never ctx.run", () => {
    // ctx.run would skip the signed-in check, and a guest token answers
    // some writes ok while doing nothing.
    expect(files.sort()).toEqual(["account.ts", "content.ts", "votes.ts"]);
    for (const f of files) {
      const text = readFileSync(join(dir, f), "utf8");
      expect([f, /\.run\s*[<(]/.test(text)]).toEqual([f, false]);
      expect([f, /ctx\.mutate\b/.test(text)]).toEqual([f, true]);
    }
  });

  it("is a signed-in mutation in the registry", () => {
    for (const [name, def] of Object.entries(WRITE_OPS))
      expect([name, def.kind, def.auth]).toEqual([name, "mutation", "user"]);
  });
});

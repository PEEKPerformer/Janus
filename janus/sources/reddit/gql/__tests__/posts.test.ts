import { NotFoundError } from "../../../../core/errors";
import { rid } from "../../mappers/shared";
import { isPreflight } from "../../routeMarks";
import { GqlHashError, GqlSchemaError } from "../errors";
import { __resetGqlRegistryForTests } from "../operations";
import { gqlPost, gqlPostsByIds } from "../reads/posts";
import { fakeGqlCtx } from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import { POSTS_BY_IDS_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const nodes: any[] = [
  ...JSON.parse(loadGqlFixture("PostsByIds-variety")).data.postsInfoByIds,
  ...JSON.parse(loadGqlFixture("PostsByIds-sequential")).data.postsInfoByIds,
].filter(Boolean);
const template = nodes.find((n) => n.id === "t3_1x65iks");

/**
 * PostsByIds as Reddit answers it: one slot per id, in order. A fixture
 * node where there is one, a copy of a self post under the id otherwise,
 * and null for the ids in `missing`.
 */
const postsByIds =
  (missing: string[] = []) =>
  (vars: { ids: string[] }) => ({
    body: {
      data: {
        postsInfoByIds: vars.ids.map((id) =>
          missing.includes(id)
            ? null
            : (nodes.find((n) => n.id === id) ?? {
                ...template,
                id,
                permalink: `/r/pics/comments/${id.slice(3)}/x/`,
              }),
        ),
      },
    },
  });

describe("gqlPostsByIds", () => {
  it("sends the app's flags with the ids and keeps their order", async () => {
    const ctx = fakeGqlCtx({ responses: { PostsByIds: postsByIds() } });
    const ids = ["t3_1xhfx4e", "t3_1x65iks", "t3_1xhty0t"];
    const posts = await gqlPostsByIds(ctx, ids);
    expect(ctx.calls).toEqual([
      { op: "PostsByIds", vars: { ...POSTS_BY_IDS_VARIABLES, ids } },
    ]);
    expect(posts.map((p) => p?.dedupKey)).toEqual(ids);
    // A post its author deleted is still a post.
    expect(posts[2]?.author.username).toBe("[deleted]");
  });

  it("has null for an unknown id and for an ad", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostsByIds: postsByIds(["t3_0"]) },
    });
    const posts = await gqlPostsByIds(ctx, [
      "t3_0",
      "t3_1xh1xls",
      "t3_1xhty0g",
    ]);
    expect(posts.map((p) => p?.dedupKey ?? null)).toEqual([
      null,
      null,
      "t3_1xhty0g",
    ]);
  });

  it("asks for at most 40 ids at a time", async () => {
    const ctx = fakeGqlCtx({ responses: { PostsByIds: postsByIds() } });
    const ids = Array.from({ length: 85 }, (_, i) => `t3_x${i}`);
    const posts = await gqlPostsByIds(ctx, ids);
    expect(ctx.calls.map((c) => c.vars.ids.length)).toEqual([40, 40, 5]);
    expect(ctx.calls.flatMap((c) => c.vars.ids)).toEqual(ids);
    expect(posts.map((p) => p?.dedupKey)).toEqual(ids);
  });

  it("asks for a repeated id once and answers each place it's in", async () => {
    const ctx = fakeGqlCtx({ responses: { PostsByIds: postsByIds() } });
    const posts = await gqlPostsByIds(ctx, [
      "t3_1xhfx4e",
      "t3_1x65iks",
      "t3_1xhfx4e",
    ]);
    expect(ctx.calls[0].vars.ids).toEqual(["t3_1xhfx4e", "t3_1x65iks"]);
    expect(posts.map((p) => p?.dedupKey)).toEqual([
      "t3_1xhfx4e",
      "t3_1x65iks",
      "t3_1xhfx4e",
    ]);
    expect(ctx.remembered.map((p) => p.dedupKey)).toEqual([
      "t3_1xhfx4e",
      "t3_1x65iks",
    ]);
  });

  it("sends nothing for no ids", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    expect(await gqlPostsByIds(ctx, [])).toEqual([]);
    expect(ctx.calls).toEqual([]);
  });

  it("matches posts by id: one left out costs only itself", async () => {
    const other = nodes.find((n) => n.id === "t3_1xhfx4e");
    // A profile post its author deleted comes back as its type alone.
    const postsInfoByIds = [other, { __typename: "DeletedProfilePost" }];
    const ctx = fakeGqlCtx({
      responses: { PostsByIds: { body: { data: { postsInfoByIds } } } },
    });
    const posts = await gqlPostsByIds(ctx, [
      "t3_1x65iks",
      "t3_1xhfx4e",
      "t3_gone",
    ]);
    expect(posts.map((p) => p?.dedupKey ?? null)).toEqual([
      null,
      "t3_1xhfx4e",
      null,
    ]);
  });

  it("never takes an answer with no list for posts that are gone", async () => {
    for (const postsInfoByIds of [null, []]) {
      const ctx = fakeGqlCtx({
        responses: { PostsByIds: { body: { data: { postsInfoByIds } } } },
      });
      await expect(
        gqlPostsByIds(ctx, ["t3_1x65iks", "t3_1xhfx4e"]),
      ).rejects.toBeInstanceOf(GqlSchemaError);
    }
  });

  it("passes on the registry's errors", async () => {
    // The 400 Amqx's PostsByIds document gives: a variable it requires
    // that Janus doesn't send.
    const refused = fakeGqlCtx({
      responses: {
        PostsByIds: { file: "PostsByIds-amqxhash-missing-var", status: 400 },
      },
    });
    await expect(gqlPostsByIds(refused, ["t3_1"])).rejects.toMatchObject({
      reason: "bad_variables",
    });
    const dead = fakeGqlCtx({
      responses: { PostsByIds: postsByIds() },
      usable: { PostsByIds: false },
    });
    const e = await gqlPostsByIds(dead, ["t3_1"]).catch((err) => err);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isPreflight(e)).toBe(true);
    expect(dead.calls).toEqual([]);
  });
});

describe("gqlPost", () => {
  it("reads one post and remembers its community and permalink", async () => {
    const ctx = fakeGqlCtx({ responses: { PostsByIds: postsByIds() } });
    const id = rid("post", "t3_1xhfx4e");
    const post = await gqlPost(ctx, id);
    expect(post.id).toBe(id);
    expect(ctx.calls[0].vars.ids).toEqual(["t3_1xhfx4e"]);
    expect(ctx.remembered).toEqual([post]);
    expect(ctx.postMeta(id)).toEqual({
      sub: "pics",
      permalink:
        "/r/pics/comments/1xhfx4e/president_chapo_of_mozambique_meets_president/",
    });
  });

  it("takes an id without its t3_ prefix", async () => {
    const ctx = fakeGqlCtx({ responses: { PostsByIds: postsByIds() } });
    await gqlPost(ctx, rid("post", "1xhfx4e"));
    expect(ctx.calls[0].vars.ids).toEqual(["t3_1xhfx4e"]);
  });

  it("is not found when Reddit has no post to show", async () => {
    for (const fullname of ["t3_0", "t3_1xh1xls"]) {
      const ctx = fakeGqlCtx({
        responses: { PostsByIds: postsByIds(["t3_0"]) },
      });
      const e = await gqlPost(ctx, rid("post", fullname)).catch((err) => err);
      expect(e).toBeInstanceOf(NotFoundError);
      expect(e.message).toBe("Post not found.");
      expect(ctx.remembered).toEqual([]);
    }
  });
});

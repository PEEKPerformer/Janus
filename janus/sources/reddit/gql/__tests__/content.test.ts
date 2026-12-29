import {
  SubmissionPendingError,
  type SubmitPostInput,
} from "../../../../core/adapter";
import {
  CapabilityError,
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
} from "../../../../core/errors";
import { Vote } from "../../../../core/vote";
import { rid } from "../../mappers/shared";
import { isFinal, isPreflight, isRefused, isUpstream } from "../../routeMarks";
import { GqlAuthError, GqlForbiddenError, GqlSchemaError } from "../errors";
import { __resetGqlRegistryForTests, gqlOperation } from "../operations";
import { fakeGqlCtx, type FakeRoute } from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import * as content from "../writes/content";
import {
  gqlCreateComment,
  gqlDelete,
  gqlEdit,
  gqlReport,
  gqlSetNsfw,
  gqlSubmitPost,
  gqlUploadLease,
} from "../writes/content";

beforeEach(() => __resetGqlRegistryForTests());

type Ctx = ReturnType<typeof fakeGqlCtx>;

const ok = (root: string, extra: object = {}): FakeRoute => ({
  body: { data: { [root]: { ok: true, errors: null, ...extra } } },
});

const POST = rid("post", "t3_1abcde");
const COMMENT = rid("comment", "t1_parent");
const jpeg = { uri: "file:///x.jpg", mimeType: "image/jpeg", name: "x.jpg" };
const selfPost: SubmitPostInput = {
  communityId: rid("community", "test"),
  title: "Hello",
  kind: "self",
  markdown: "Body",
};

/** What Reddit would answer each write: each would land, were it sent. */
const wouldBe = {
  CreateComment: "CreateComment-amqx-synthetic-ok",
  UpdateComment: ok("updateComment"),
  UpdatePost: ok("updatePost"),
  UpdatePostNsfwState: ok("updatePostNsfwState"),
  DeletePost: ok("deletePost"),
  DeleteComment: ok("deleteComment"),
  CreateSubredditPost: "CreateSubredditPost-synthetic-ok",
  BatchCreateMediaUploadLease: "BatchCreateMediaUploadLease-synthetic-ok",
  ReportPost: ok("reportPost"),
  ReportComment: ok("reportComment"),
} as const;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("a guest", () => {
  const writes: Record<keyof typeof content, (ctx: Ctx) => Promise<unknown>> = {
    gqlCreateComment: (ctx) =>
      gqlCreateComment(ctx, { postId: POST, parentId: POST, markdown: "x" }),
    gqlEdit: (ctx) => gqlEdit(ctx, "t1_x", "x"),
    gqlSetNsfw: (ctx) => gqlSetNsfw(ctx, "t3_x", true),
    gqlDelete: (ctx) => gqlDelete(ctx, "t3_x"),
    gqlSubmitPost: (ctx) => gqlSubmitPost(ctx, selfPost),
    gqlUploadLease: (ctx) => gqlUploadLease(ctx, jpeg),
    gqlReport: (ctx) => gqlReport(ctx, "t1_x", "spam"),
  };

  it("sends nothing and is told to sign in", async () => {
    for (const guest of [
      { account: "guest" as const },
      { account: "me" as const, tokenKind: "guest" as const },
    ])
      for (const [name, write] of Object.entries(writes)) {
        const ctx = fakeGqlCtx({ responses: wouldBe, ...guest });
        const e = await write(ctx).catch((x) => x);
        expect([name, e]).toEqual([name, expect.any(NotAuthenticatedError)]);
        expect([name, isPreflight(e)]).toEqual([name, true]);
        expect([name, ctx.calls]).toEqual([name, []]);
      }
  });

  it("is the only thing stopping them: the same answers let an account through", async () => {
    for (const [name, write] of Object.entries(writes)) {
      const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
      const result = await write(ctx).then(
        () => "ok",
        (e) => e,
      );
      expect([name, result]).toEqual([name, "ok"]);
      expect([name, ctx.calls.length]).toEqual([name, 1]);
    }
  });

  it("covers every write in the module", () => {
    const exported = Object.entries(content)
      .filter(([, v]) => typeof v === "function")
      .map(([k]) => k);
    expect(exported.sort()).toEqual(Object.keys(writes).sort());
  });
});

describe("gqlCreateComment", () => {
  it("comments on a post by postId alone, and maps the comment Reddit sends", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    const c = await gqlCreateComment(ctx, {
      postId: POST,
      parentId: POST,
      markdown: "hello **world**",
    });
    expect(ctx.calls).toEqual([
      {
        op: "CreateComment",
        vars: {
          input: {
            postId: "t3_1abcde",
            content: { markdown: "hello **world**" },
          },
        },
      },
    ]);
    expect(c).toMatchObject({
      id: rid("comment", "t1_newc0mm"),
      dedupKey: "t1_newc0mm",
      postId: POST,
      parentId: undefined,
      author: { username: "me" },
      body: { markdown: "hello **world**", text: "hello **world**" },
      score: 1,
      userVote: Vote.Up,
      depth: 0,
      childCount: 0,
      permalinkRoute: {
        params: {
          permalink: "/r/pics/comments/1abcde/sunset_over_the_bay/newc0mm/",
        },
      },
    });
    // In its thread, like the JSON route's: no out-of-thread context.
    expect(c).not.toHaveProperty("context");
  });

  it("replies to a comment by parentId alone", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    const c = await gqlCreateComment(ctx, {
      postId: POST,
      parentId: COMMENT,
      markdown: "a reply",
    });
    expect(ctx.calls[0].vars).toEqual({
      input: { parentId: "t1_parent", content: { markdown: "a reply" } },
    });
    expect(c.parentId).toBe(COMMENT);
  });

  /** Hydra's document: `ok`, and nothing about the comment. */
  const hydraOk = ok("createComment");

  it("builds the comment itself when Hydra's document answered", async () => {
    const ctx = fakeGqlCtx({
      responses: { CreateCommentHydra: hydraOk },
      account: "me",
      usable: { CreateComment: false },
      postMeta: { [POST]: { sub: "pics", permalink: "/r/pics/comments/x/" } },
    });
    const before = Date.now();
    const c = await gqlCreateComment(ctx, {
      postId: POST,
      parentId: COMMENT,
      markdown: "a reply",
    });
    expect(ctx.calls).toEqual([
      {
        op: "CreateCommentHydra",
        vars: {
          input: { parentId: "t1_parent", content: { markdown: "a reply" } },
        },
      },
    ]);
    expect(ctx.events).toEqual([
      {
        kind: "op",
        op: "CreateComment",
        outcome: "backup_used",
        code: "CreateCommentHydra",
      },
    ]);
    expect(c).toMatchObject({
      postId: POST,
      parentId: COMMENT,
      author: { username: "me", handle: "u/me" },
      body: { markdown: "a reply", text: "a reply" },
      score: 1,
      userVote: Vote.Up,
      saved: false,
      depth: 0,
      childCount: 0,
      permalinkRoute: { params: { permalink: "/r/pics/comments/x/" } },
      ext: { source: "reddit" },
    });
    expect(c.id).toMatch(/^reddit:www\.reddit\.com:comment:t1_local_\w+$/);
    expect(c.createdAt).toBeGreaterThanOrEqual(before);
  });

  it("tries Hydra's document once when Reddit says Amqx's is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        CreateComment: "GetSubredditRules-err-unknown-hash",
        CreateCommentHydra: hydraOk,
      },
      account: "me",
    });
    const input = { postId: POST, parentId: POST, markdown: "x" };
    const a = await gqlCreateComment(ctx, input);
    const b = await gqlCreateComment(ctx, input);
    // The retired hash ran nothing, so the comment was made once per call.
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "CreateComment",
      "CreateCommentHydra",
      "CreateCommentHydra",
    ]);
    expect(ctx.events.map((e) => [e.outcome, e.code])).toEqual([
      ["hash_dead", gqlOperation("CreateComment").hash.slice(0, 8)],
      ["backup_used", "CreateCommentHydra"],
      ["backup_used", "CreateCommentHydra"],
    ]);
    // Two local comments, two ids.
    expect(a.id).not.toBe(b.id);
  });

  it("builds the comment itself when an ok answer carries none it can read", async () => {
    // Reddit made the comment; an error would invite a second one.
    const ctx = fakeGqlCtx({
      responses: { CreateComment: ok("createComment", { commentInfo: null }) },
      account: "me",
    });
    const c = await gqlCreateComment(ctx, {
      postId: POST,
      parentId: POST,
      markdown: "x",
    });
    expect(c.id).toContain(":t1_local_");
    expect(c.permalinkRoute.params?.permalink).toBe("");
  });

  it("says a session Reddit no longer takes needs signing in, on either document", async () => {
    for (const responses of [
      { CreateComment: "CreateComment-amqx-guest" },
      {
        CreateComment: "GetSubredditRules-err-unknown-hash",
        CreateCommentHydra: "CreateComment-guest",
      },
    ]) {
      const ctx = fakeGqlCtx({ responses, account: "me" });
      const e = await gqlCreateComment(ctx, {
        postId: POST,
        parentId: POST,
        markdown: "x",
      }).catch((x) => x);
      expect(e).toBeInstanceOf(GqlAuthError);
      expect(isRefused(e)).toBe(true);
    }
  });

  it("takes Reddit's refusal of the comment as final", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        CreateComment: {
          body: {
            data: {
              createComment: {
                ok: false,
                errors: [{ message: "that comment is too long" }],
                commentInfo: null,
              },
            },
          },
        },
      },
      account: "me",
    });
    const e = await gqlCreateComment(ctx, {
      postId: POST,
      parentId: POST,
      markdown: "x",
    }).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe(
      "Reddit rejected CreateComment: that comment is too long",
    );
    expect(isFinal(e)).toBe(true);
  });
});

describe("gqlEdit", () => {
  it("replaces a comment's or a post's markdown", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlEdit(ctx, "t1_abc", "new text");
    await gqlEdit(ctx, "t3_1abcde", "new body");
    expect(ctx.calls).toEqual([
      {
        op: "UpdateComment",
        vars: {
          input: { commentId: "t1_abc", content: { markdown: "new text" } },
        },
      },
      {
        op: "UpdatePost",
        vars: {
          input: { postId: "t3_1abcde", content: { markdown: "new body" } },
        },
      },
    ]);
  });

  it("takes a refusal with no reason as final", async () => {
    const ctx = fakeGqlCtx({
      responses: { UpdateComment: "UpdateComment-guest" },
      account: "me",
    });
    const e = await gqlEdit(ctx, "t1_abc", "x").catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("Reddit rejected UpdateComment: rejected");
    expect(isFinal(e)).toBe(true);
  });

  it("reads 'User is not logged in' as a refusal to sign in, not an answer", async () => {
    const ctx = fakeGqlCtx({
      responses: { UpdatePost: "UpdatePost-guest" },
      account: "me",
    });
    const e = await gqlEdit(ctx, "t3_1abcde", "x").catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isRefused(e)).toBe(true);
    expect(isFinal(e)).toBe(false);
  });
});

describe("gqlSetNsfw", () => {
  it("marks and unmarks a post", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlSetNsfw(ctx, "t3_1abcde", true);
    await gqlSetNsfw(ctx, "1abcde", false);
    expect(ctx.calls).toEqual([
      {
        op: "UpdatePostNsfwState",
        vars: { input: { postId: "t3_1abcde", nsfwState: "NSFW" } },
      },
      {
        op: "UpdatePostNsfwState",
        vars: { input: { postId: "t3_1abcde", nsfwState: "NONE" } },
      },
    ]);
  });

  it("says a lapsed session needs signing in", async () => {
    const ctx = fakeGqlCtx({
      responses: { UpdatePostNsfwState: "UpdatePostNsfwState-guest" },
      account: "me",
    });
    const e = await gqlSetNsfw(ctx, "t3_x", true).catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isRefused(e)).toBe(true);
  });
});

describe("gqlDelete", () => {
  it("deletes a comment or a post by its own op", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlDelete(ctx, "t1_abc");
    await gqlDelete(ctx, "t3_1abcde");
    expect(ctx.calls).toEqual([
      { op: "DeleteComment", vars: { input: { commentId: "t1_abc" } } },
      { op: "DeletePost", vars: { input: { postId: "t3_1abcde" } } },
    ]);
  });

  it("passes on Reddit's no and its 'permission denied'", async () => {
    const post = fakeGqlCtx({
      responses: { DeletePost: "DeletePost-guest" },
      account: "me",
    });
    const no = await gqlDelete(post, "t3_x").catch((x) => x);
    expect(no).toBeInstanceOf(NotFoundError);
    expect(no.message).toBe("Reddit rejected DeletePost: rejected");
    expect(isFinal(no)).toBe(true);

    const comment = fakeGqlCtx({
      responses: { DeleteComment: "DeleteComment-guest" },
      account: "me",
    });
    const denied = await gqlDelete(comment, "t1_x").catch((x) => x);
    expect(denied).toBeInstanceOf(GqlForbiddenError);
    expect(denied.reason).toBe("forbidden");
    expect(isRefused(denied)).toBe(true);
  });
});

describe("gqlSubmitPost", () => {
  /** Every flag Reddit's app sends with a post (Hydra's SubmitPost.ts). */
  const sent = (input: Record<string, unknown>) => ({
    input: {
      subredditName: "test",
      title: "Hello",
      isSpoiler: false,
      isNsfw: false,
      isSendReplies: true,
      isResubmit: true,
      isCommercialCommunication: false,
      isClubContent: false,
      postSet: {},
      correlationId: expect.stringMatching(UUID),
      ...input,
    },
  });

  it("posts text and names the new post", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    expect(await gqlSubmitPost(ctx, selfPost)).toEqual({
      postFullname: "t3_1zzzzz",
    });
    expect(ctx.calls).toEqual([
      {
        op: "CreateSubredditPost",
        vars: sent({ content: { markdown: "Body" } }),
      },
    ]);
  });

  it("posts a link or an image, with its flags and flair", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlSubmitPost(ctx, {
      ...selfPost,
      kind: "link",
      markdown: undefined,
      url: "https://example.com/a",
      nsfw: true,
      spoiler: true,
      flairId: "abc-123",
    });
    await gqlSubmitPost(ctx, {
      ...selfPost,
      kind: "image",
      markdown: undefined,
      imageRef: "https://reddit-uploaded-media.s3.amazonaws.com/rte_images/k",
    });
    expect(ctx.calls.map((c) => c.vars)).toEqual([
      sent({
        isSpoiler: true,
        isNsfw: true,
        flair: { id: "abc-123" },
        link: { url: "https://example.com/a" },
      }),
      sent({
        image: {
          url: "https://reddit-uploaded-media.s3.amazonaws.com/rte_images/k",
        },
      }),
    ]);
    // A fresh correlation id per post.
    const [a, b] = ctx.calls.map((c) => c.vars.input.correlationId);
    expect(a).not.toBe(b);
  });

  it("sends a link's or an image's body, and only when there is one", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    const link = { ...selfPost, kind: "link" as const, url: "https://e.com/a" };
    await gqlSubmitPost(ctx, link);
    await gqlSubmitPost(ctx, { ...link, markdown: "  \n" });
    await gqlSubmitPost(ctx, {
      ...selfPost,
      kind: "image",
      url: "https://s3/k",
      markdown: "Taken last night.",
    });
    expect(ctx.calls.map((c) => c.vars)).toEqual([
      sent({
        link: { url: "https://e.com/a" },
        content: { markdown: "Body" },
      }),
      sent({ link: { url: "https://e.com/a" } }),
      sent({
        image: { url: "https://s3/k" },
        content: { markdown: "Taken last night." },
      }),
    ]);
  });

  describe("a gallery", () => {
    const gallery = (captions: (string | undefined)[]): SubmitPostInput => ({
      ...selfPost,
      kind: "image",
      markdown: undefined,
      url: "https://s3/m0",
      gallery: captions.map((caption, i) => ({
        url: `https://s3/m${i}`,
        mediaId: `m${i}`,
        caption,
      })),
    });
    /** Reddit turning a variable down: a 400 that names where it is. */
    const refusedAt = (path: (string | number)[]): FakeRoute => ({
      status: 400,
      body: {
        errors: [
          {
            message: "Invalid input",
            path,
            extensions: { code: "INVALID_INPUT" },
          },
        ],
      },
    });

    it("names its pictures by id, in order, with their captions", async () => {
      const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
      const out = await gqlSubmitPost(ctx, gallery([" Before ", undefined]));
      expect(out).toEqual({ postFullname: "t3_1zzzzz" });
      expect(ctx.calls[0].vars).toEqual(
        sent({
          gallery: {
            items: [{ mediaId: "m0", caption: "Before" }, { mediaId: "m1" }],
          },
        }),
      );
    });

    it("one picture is an image post, as in Reddit's app", async () => {
      const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
      await gqlSubmitPost(ctx, gallery([undefined]));
      expect(ctx.calls[0].vars).toEqual(
        sent({ image: { url: "https://s3/m0" } }),
      );
    });

    it("goes without captions Reddit won't take, and says so", async () => {
      const at = ["variable", "input", "gallery", "items", 0, "caption"];
      const ctx = fakeGqlCtx({
        responses: {
          CreateSubredditPost: (_vars, n) =>
            n === 0
              ? (refusedAt(at) as { status: number })
              : "CreateSubredditPost-synthetic-ok",
        },
        account: "me",
      });
      await expect(
        gqlSubmitPost(ctx, gallery(["One", "Two"])),
      ).resolves.toEqual({ postFullname: "t3_1zzzzz", captionsDropped: true });
      expect(ctx.calls.map((c) => c.vars.input.gallery.items)).toEqual([
        [
          { mediaId: "m0", caption: "One" },
          { mediaId: "m1", caption: "Two" },
        ],
        [{ mediaId: "m0" }, { mediaId: "m1" }],
      ]);
    });

    it("isn't sent again over something else, or when it has no captions", async () => {
      for (const [captions, path] of [
        [
          ["One", "Two"],
          ["variable", "input", "flair"],
        ],
        [
          [undefined, undefined],
          ["variable", "input", "gallery"],
        ],
      ] as const) {
        const ctx = fakeGqlCtx({
          responses: { CreateSubredditPost: refusedAt([...path]) },
          account: "me",
        });
        const e = await gqlSubmitPost(ctx, gallery([...captions])).catch(
          (x) => x,
        );
        expect(e).toBeInstanceOf(GqlSchemaError);
        expect(isRefused(e)).toBe(true);
        expect(ctx.calls).toHaveLength(1);
      }
    });
  });

  it("refuses a captcha, so another route may still post it", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        CreateSubredditPost: "CreateSubredditPost-synthetic-captcha",
      },
      account: "me",
    });
    const e = await gqlSubmitPost(ctx, selfPost).catch((x) => x);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e.message).toMatch(/captcha/);
    expect(isRefused(e)).toBe(true);
    expect(isFinal(e)).toBe(false);
  });

  it.each([
    ["code", { code: "BAD_CAPTCHA", message: "Try again" }],
    ["field", { field: "captchaToken", message: "Required" }],
  ])("tells a captcha by its %s, as Hydra does", async (_, error) => {
    const ctx = fakeGqlCtx({
      responses: {
        CreateSubredditPost: {
          body: {
            data: {
              createSubredditPost: {
                ok: false,
                post: null,
                errors: null,
                fieldErrors: [error],
              },
            },
          },
        },
      },
      account: "me",
    });
    const e = await gqlSubmitPost(ctx, selfPost).catch((x) => x);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(isRefused(e)).toBe(true);
  });

  it("takes a field error as Reddit's final answer, in its words", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        CreateSubredditPost: "CreateSubredditPost-synthetic-fielderror",
      },
      account: "me",
    });
    const e = await gqlSubmitPost(ctx, selfPost).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe(
      "Reddit rejected CreateSubredditPost: this is too long (max: 300)",
    );
    // Reddit's words for the user, and its errors for the caller.
    expect(e.redditReason).toBe("this is too long (max: 300)");
    expect(e.fieldErrors).toEqual([
      expect.objectContaining({ field: "title", code: "TOO_LONG" }),
    ]);
    expect(isFinal(e)).toBe(true);
  });

  it("takes a community Reddit doesn't know as final", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        CreateSubredditPost: "CreateSubredditPost-guest-nonexistent",
      },
      account: "me",
    });
    const e = await gqlSubmitPost(ctx, selfPost).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(isFinal(e)).toBe(true);
  });

  it("reads an ok with an error in it and no post as turned down, as Hydra does", async () => {
    const answer = (extra: object) =>
      fakeGqlCtx({
        responses: { CreateSubredditPost: ok("createSubredditPost", extra) },
        account: "me",
      });
    const errors = [
      { code: "SUBMIT_VALIDATION_FLAIR_REQUIRED", message: "Pick a flair" },
    ];
    const e = await gqlSubmitPost(answer({ errors }), selfPost).catch((x) => x);
    expect(isFinal(e)).toBe(true);
    expect(e.message).toBe("Reddit rejected CreateSubredditPost: Pick a flair");
    // With its post named, it's up.
    const made = answer({ errors, post: { id: "t3_new" } });
    expect(await gqlSubmitPost(made, selfPost)).toMatchObject({
      postFullname: "t3_new",
    });
  });

  it("calls a post Reddit made but didn't name pending, never an error to retry", async () => {
    const ctx = fakeGqlCtx({
      responses: { CreateSubredditPost: ok("createSubredditPost") },
      account: "me",
    });
    const e = await gqlSubmitPost(ctx, selfPost).catch((x) => x);
    expect(e).toBeInstanceOf(SubmissionPendingError);
    expect(e.pending).toBe(true);
  });
});

describe("gqlUploadLease", () => {
  it("leases an S3 slot and says where the image will be", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    const lease = await gqlUploadLease(ctx, jpeg);
    expect(ctx.calls).toEqual([
      {
        op: "BatchCreateMediaUploadLease",
        vars: {
          input: {
            fileInputs: [{ mimeType: "JPEG", uploadStrategy: "BASIC" }],
          },
        },
      },
    ]);
    const headers = JSON.parse(
      loadGqlFixture("BatchCreateMediaUploadLease-synthetic-ok"),
    ).data.batchCreateMediaUploadLease.leases[0].lease.uploadHeaders;
    expect(lease).toEqual({
      uploadUrl: "https://reddit-uploaded-media.s3-accelerate.amazonaws.com",
      fields: headers,
      assetUrl:
        "https://reddit-uploaded-media.s3-accelerate.amazonaws.com/rte_images/abc123def456",
      mediaId: "abc123def456",
    });
  });

  it("names each image type the way Reddit does", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    for (const mimeType of [
      "image/jpg",
      "image/PNG",
      "image/gif",
      "image/webp",
    ])
      await gqlUploadLease(ctx, { ...jpeg, mimeType });
    expect(ctx.calls.map((c) => c.vars.input.fileInputs[0].mimeType)).toEqual([
      "JPEG",
      "PNG",
      "GIF",
      "WEBP",
    ]);
  });

  it("refuses a type Reddit doesn't take before sending anything", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    const e = await gqlUploadLease(ctx, {
      ...jpeg,
      mimeType: "image/heic",
    }).catch((x) => x);
    expect(e).toBeInstanceOf(CapabilityError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.calls).toEqual([]);
  });

  it("passes on the router turning a type down (nothing ran)", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        BatchCreateMediaUploadLease: {
          file: "BatchCreateMediaUploadLease-invalid-mimetype",
          status: 400,
        },
      },
      account: "me",
    });
    const e = await gqlUploadLease(ctx, jpeg).catch((x) => x);
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(e.reason).toBe("bad_variables");
    expect(isRefused(e)).toBe(true);
  });

  it("won't hand out a lease with nowhere to upload to", async () => {
    for (const lease of [
      { uploadUrl: null, uploadHeaders: [{ name: "key", value: "k" }] },
      { uploadUrl: "https://bucket", uploadHeaders: [] },
      null,
    ]) {
      const ctx = fakeGqlCtx({
        responses: {
          BatchCreateMediaUploadLease: ok("batchCreateMediaUploadLease", {
            leases: [{ lease }],
          }),
        },
        account: "me",
      });
      const e = await gqlUploadLease(ctx, jpeg).catch((x) => x);
      expect(e).toBeInstanceOf(GqlSchemaError);
      expect(isRefused(e)).toBe(false);
    }
  });

  it("completes a protocol-relative upload URL", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        BatchCreateMediaUploadLease: ok("batchCreateMediaUploadLease", {
          leases: [
            {
              lease: {
                uploadUrl: "//bucket.s3.amazonaws.com/",
                uploadHeaders: [{ name: "key", value: "rte_images/k" }],
              },
            },
          ],
        }),
      },
      account: "me",
    });
    expect(await gqlUploadLease(ctx, jpeg)).toMatchObject({
      uploadUrl: "https://bucket.s3.amazonaws.com/",
      assetUrl: "https://bucket.s3.amazonaws.com/rte_images/k",
    });
  });
});

describe("gqlReport", () => {
  it("names the community rule when one is cited, and never sends the free text", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlReport(ctx, "t3_1abcde", "it's spam", {
      ruleReason: "  No spam  ",
    });
    await gqlReport(ctx, "t1_abc", "rude");
    await gqlReport(ctx, "t1_abc", "rude", { ruleReason: "   " });
    expect(ctx.calls).toEqual([
      {
        op: "ReportPost",
        vars: {
          input: {
            postId: "t3_1abcde",
            siteRule: "SUBREDDIT",
            subredditRule: "No spam",
          },
        },
      },
      {
        op: "ReportComment",
        vars: { input: { commentId: "t1_abc", siteRule: "OTHER" } },
      },
      {
        op: "ReportComment",
        vars: { input: { commentId: "t1_abc", siteRule: "OTHER" } },
      },
    ]);
  });

  it("caps a rule name as the classic route does", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlReport(ctx, "t3_x", "", { ruleReason: "r".repeat(150) });
    expect(ctx.calls[0].vars.input.subredditRule).toHaveLength(100);
  });

  it("passes on the router's refusal and Reddit's backend failing", async () => {
    const refusedCtx = fakeGqlCtx({
      responses: {
        ReportPost: { file: "ReportPost-invalid-input", status: 400 },
      },
      account: "me",
    });
    const e = await gqlReport(refusedCtx, "t3_x", "x").catch((x) => x);
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(isRefused(e)).toBe(true);

    // It may have run: a report is never sent twice.
    const failed = fakeGqlCtx({
      responses: { ReportComment: "ReportComment-guest-internal-error" },
      account: "me",
    });
    const f = await gqlReport(failed, "t1_x", "x").catch((x) => x);
    expect(f).toBeInstanceOf(NetworkError);
    expect(isUpstream(f)).toBe(true);
  });
});

describe("ids", () => {
  it("never sends a Janus id where Reddit wants a fullname", async () => {
    const ctx = fakeGqlCtx({ responses: wouldBe, account: "me" });
    await gqlCreateComment(ctx, {
      postId: rid("post", "1abcde"),
      parentId: rid("post", "1abcde"),
      markdown: "x",
    });
    expect(ctx.calls[0].vars.input.postId).toBe("t3_1abcde");
  });
});

import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
  RateLimitError,
} from "../../../../core/errors";
import { isFinal, isRefused, isUpstream } from "../../routeMarks";
import { writeMayFallThrough } from "../../routes";
import {
  assertMutationOk,
  classifyGqlResponse,
  nestedFailure,
  type Classified,
} from "../classify";
import {
  GqlAuthError,
  GqlForbiddenError,
  GqlHashError,
  GqlSchemaError,
  isGqlHashDead,
} from "../errors";
import {
  __resetGqlRegistryForTests,
  gqlOperation,
  type GqlOpName,
} from "../operations";
import { loadGqlFixture } from "../testing/fixtures";

beforeEach(() => __resetGqlRegistryForTests());

/** What a failed classification must be: class, reason and marks. */
interface Expected {
  cls: new (...args: any[]) => Error;
  reason?: string;
  refused: boolean;
  refresh?: "auth" | "edge";
  event?: string;
  final?: boolean;
  upstream?: boolean;
  status?: number;
}

function classify(
  op: GqlOpName,
  status: number,
  body: string,
  headers: Record<string, string> = {},
) {
  return classifyGqlResponse(gqlOperation(op), { status, text: body, headers });
}

function expectFailure(c: Classified<unknown>, x: Expected): Error {
  if (c.ok) throw new Error("expected a failure, got data");
  expect(c.error).toBeInstanceOf(x.cls);
  if (x.reason) expect((c.error as { reason?: string }).reason).toBe(x.reason);
  expect(isRefused(c.error)).toBe(x.refused);
  expect(c.refresh).toBe(x.refresh);
  expect(c.event).toBe(x.event);
  expect(isFinal(c.error)).toBe(!!x.final);
  expect(isUpstream(c.error)).toBe(!!x.upstream);
  if (x.status !== undefined)
    expect((c.error as { status?: number }).status).toBe(x.status);
  return c.error;
}

const AUTH: Expected = {
  cls: GqlAuthError,
  reason: "auth_required",
  refused: true,
  refresh: "auth",
};
const EDGE: Expected = {
  cls: GqlForbiddenError,
  reason: "token_rejected",
  refused: true,
  refresh: "edge",
};
const BAD_VARIABLES: Expected = {
  cls: GqlSchemaError,
  reason: "bad_variables",
  refused: true,
  event: "schema_error",
};
const UPSTREAM: Expected = {
  cls: NetworkError,
  refused: false,
  event: "upstream_error",
  upstream: true,
  status: 502,
};

describe("the transport cases, as probed live", () => {
  const { cases } = JSON.parse(loadGqlFixture("_transport-cases"));
  // The mint cases (www.reddit.com) belong to the token manager's tests.
  const gqlCases = cases.filter((c: any) => c.host.includes("gql-fed"));

  const OP: Record<string, GqlOpName> = {
    "viewer-query-as-guest": "UserSubreddits",
    "mutation-as-guest": "UpdatePostVoteState",
  };
  const EXPECTED: Record<string, Expected | "ok"> = {
    ok: "ok",
    "ok-fastly": "ok",
    "unknown-variable": "ok",
    "loid-bucket": "ok",
    "no-auth-header": AUTH,
    "inline-query": AUTH,
    "bad-token-cf": EDGE,
    "bad-token-fastly": EDGE,
    "ua-blocked-cf1010": {
      cls: GqlForbiddenError,
      reason: "ua_block",
      refused: true,
      event: "ua_block",
    },
    "unknown-hash": {
      cls: GqlHashError,
      reason: "hash_dead",
      refused: true,
      event: "hash_dead",
    },
    "wrong-operation-name": {
      cls: GqlSchemaError,
      reason: "validation",
      refused: true,
      event: "schema_error",
    },
    "wrong-variable-type": BAD_VARIABLES,
    "missing-required-variable": BAD_VARIABLES,
    "entity-not-found": { cls: NotFoundError, refused: false },
    // An identity query's null root is "not signed in": a new token
    // wouldn't change who is asking.
    "viewer-query-as-guest": {
      cls: GqlAuthError,
      reason: "auth_required",
      refused: true,
    },
    "mutation-as-guest": AUTH,
  };

  it("covers every gql-fed case", () => {
    expect(gqlCases.map((c: any) => c.case).sort()).toEqual(
      Object.keys(EXPECTED).sort(),
    );
  });

  it.each<[string, any]>(gqlCases.map((c: any) => [c.case, c]))(
    "%s",
    (name, c) => {
      const res = classify(
        OP[name] ?? "GetSubredditRules",
        c.status,
        loadGqlFixture(c.body),
        c.headers,
      );
      const x = EXPECTED[name];
      if (x === "ok") {
        expect(res.ok).toBe(true);
        expect(res.event).toBeUndefined();
        if (res.ok)
          expect(
            (res.result.data as any).subredditInfoByName.rules.length,
          ).toBeGreaterThan(0);
      } else expectFailure(res, x);
    },
  );

  it("marks only a retired hash as dead", () => {
    const dead = classify(
      "GetSubredditRules",
      200,
      loadGqlFixture("GetSubredditRules-err-unknown-hash"),
    );
    expect(!dead.ok && dead.hashDead).toBe(true);
    expect(!dead.ok && isGqlHashDead(dead.error)).toBe(true);
    const missing = classify(
      "GetSubredditRules",
      400,
      loadGqlFixture("GetSubredditRules-err-missing-var"),
    );
    expect(!missing.ok && missing.hashDead).toBeFalsy();
  });
});

describe("guest and error fixtures", () => {
  it.each([
    ["GetAccount", "GetAccount-guest", 200, { ...AUTH, refresh: undefined }],
    [
      "UserSubreddits",
      "UserSubreddits-guest",
      200,
      { ...AUTH, refresh: undefined },
    ],
    ["UpdatePostVoteState", "UpdatePostVoteState-guest", 200, AUTH],
    // NOT_AUTHENTICATED under the inbox's null root (path [root, "elements"]).
    [
      "GetInboxNotificationFeedV2",
      "GetInboxNotificationFeedV2-guest",
      200,
      AUTH,
    ],
    [
      "DeleteComment",
      "DeleteComment-guest",
      200,
      { cls: GqlForbiddenError, reason: "forbidden", refused: true },
    ],
    [
      "CreateSubredditPost",
      "CreateSubredditPost-guest-nonexistent",
      200,
      { cls: NotFoundError, refused: false, final: true },
    ],
    [
      "AddSubredditsToMultireddit",
      "AddSubredditsToMultireddit-invalid-id",
      200,
      { cls: NotFoundError, refused: false, final: true },
    ],
    ["ReportComment", "ReportComment-guest-internal-error", 200, UPSTREAM],
    ["PostComments", "PostComments-error-missing-var", 400, BAD_VARIABLES],
    [
      "SubredditFeedSdui",
      "SubredditFeedSdui-err-invalid-sort",
      400,
      BAD_VARIABLES,
    ],
    [
      "PostsByIds",
      "GqlBatch-unsupported",
      400,
      {
        cls: GqlSchemaError,
        reason: "validation",
        refused: true,
        event: "schema_error",
      },
    ],
  ] as const)("%s ← %s", (op, file, status, x: Expected) => {
    expectFailure(classify(op, status, loadGqlFixture(file)), x);
  });

  it("says what Reddit rejected when it ran the write", () => {
    const res = classify(
      "AddSubredditsToMultireddit",
      200,
      loadGqlFixture("AddSubredditsToMultireddit-invalid-id"),
    );
    expect(!res.ok && res.error.message).toBe(
      "Reddit rejected AddSubredditsToMultireddit: Invalid ID(s): ['t5_0']",
    );
  });

  it("hands back a feed whose elements failed, for the reader to explain", () => {
    const res = classify(
      "SavedPostsFeedSdui",
      200,
      loadGqlFixture("SavedPostsFeedSdui-guest"),
    );
    expect(res.ok && res.event).toBe("partial_data");
    if (!res.ok) return;
    const e = nestedFailure("SavedPostsFeedSdui", res.result.errors, [
      "savedV3",
      "elements",
    ]);
    expect(e).toBeInstanceOf(NetworkError);
    expect(isUpstream(e)).toBe(true);
  });

  it.each([
    "UpdatePostSaveState-guest-silent-ok",
    "UpdateSubredditSubscriptions-guest-silent-ok",
    "UpdateRedditorBlockState-guest-silent-ok",
  ])("passes %s: the signed-in check is what stops a guest", (file) => {
    const op = file.split("-")[0] as GqlOpName;
    const res = classify(op, 200, loadGqlFixture(file));
    expect(res.ok).toBe(true);
    if (res.ok)
      expect(assertMutationOk(gqlOperation(op), res.result)).toMatchObject({
        ok: true,
      });
  });
});

describe("other statuses and shapes", () => {
  const body = (v: unknown) => JSON.stringify(v);

  it("makes a 5xx the transport's retries didn't get past a backend failure", () => {
    // A read moves to the next route; a write stops, as before.
    for (const status of [500, 502, 503, 504])
      for (const op of ["PostsByIds", "CreateComment"] as const) {
        const e = expectFailure(classify(op, status, "Bad gateway"), {
          cls: NetworkError,
          refused: false,
          upstream: true,
          event: "upstream_error",
          status,
        });
        expect(writeMayFallThrough(e, false)).toBe(false);
      }
  });

  it("refuses any other non-2xx without data", () => {
    expectFailure(classify("PostsByIds", 404, "Not found"), {
      cls: GqlSchemaError,
      reason: "no_data",
      refused: true,
      status: 404,
    });
  });

  it("keeps a 429 a rate limit", () => {
    const res = classify("PostsByIds", 429, "", { "retry-after": "30" });
    const e = expectFailure(res, { cls: RateLimitError, refused: false });
    expect((e as RateLimitError).retryAfterSeconds).toBe(30);
  });

  it("doesn't refuse a 2xx it can't read: it may have run", () => {
    const e = expectFailure(
      classify("CreateComment", 200, "<html>Blocked</html>"),
      { cls: GqlSchemaError, reason: "not_json", refused: false },
    );
    expect(e).toBeInstanceOf(ParseError);
  });

  it("a mutation nulled by a field below its root ran: it's never sent again", () => {
    // The comment is up; one field of it couldn't be read back. The code is
    // about that field, so a "forbidden" there refuses nothing.
    for (const data of [{ createComment: null }, null])
      for (const code of ["NOT_AUTHENTICATED", "FORBIDDEN", "NOT_FOUND", 0]) {
        const errors = [
          {
            message: "no",
            path: ["createComment", "commentInfo", "authorInfo"],
            extensions: { code },
          },
        ];
        const res = classify("CreateComment", 200, body({ data, errors }));
        const e = expectFailure(res, {
          cls: GqlSchemaError,
          reason: "no_data",
          refused: false,
          event: "schema_error",
        });
        expect(writeMayFallThrough(e, false)).toBe(false);
        expect(writeMayFallThrough(e, true)).toBe(true);
      }
  });

  it("reads JSON whatever the content type", () => {
    const res = classify(
      "PostsByIds",
      200,
      body({ data: { postsInfoByIds: [] } }),
      { "content-type": "text/plain; charset=utf-8" },
    );
    expect(res.ok).toBe(true);
  });

  it("sends a backend failure with no data to the next route", () => {
    expectFailure(
      classify(
        "PostsByIds",
        200,
        body({ errors: [{ message: "internal error" }], data: null }),
      ),
      UPSTREAM,
    );
  });

  it("reads the router's and the backend's errors when no data came back", () => {
    const noData = (error: object) =>
      classify("PostsByIds", 200, body({ errors: [error], data: null }));
    expectFailure(
      noData({
        message: "Authentication required",
        extensions: { code: "NOT_AUTHENTICATED" },
      }),
      AUTH,
    );
    expectFailure(
      noData({
        message: "Invalid input",
        path: ["variable", "ids"],
        extensions: { code: "INVALID_INPUT" },
      }),
      BAD_VARIABLES,
    );
    expectFailure(
      noData({
        message: "missing variable `$ids`",
        extensions: { code: "VALIDATION_INVALID_TYPE_VARIABLE" },
      }),
      BAD_VARIABLES,
    );
    expectFailure(
      noData({ message: "Upstream timeout", extensions: { code: 0 } }),
      UPSTREAM,
    );
    expectFailure(
      noData({
        message: "Upstream timeout",
        extensions: { code: "UPSTREAM_TIMEOUT" },
      }),
      UPSTREAM,
    );
  });

  describe("a backend call the router made that failed (SUBREQUEST_HTTP_ERROR)", () => {
    const subrequest = (message: string, extra: object[] = []) =>
      body({
        errors: [
          {
            message,
            extensions: {
              code: "SUBREQUEST_HTTP_ERROR",
              service: "graphql-go",
            },
          },
          ...extra,
        ],
        data: null,
      });

    it.each([
      "HTTP fetch failed from 'graphql-go': 504: Gateway Timeout",
      "HTTP fetch failed from 'graphql-go': request timed out",
      "HTTP fetch failed from 'graphql-go': 500: Internal Server Error",
    ])("may have run: %s is a backend failure, never refused", (message) => {
      for (const op of ["CreateComment", "PostsByIds"] as const) {
        const e = expectFailure(
          classify(op, 200, subrequest(message)),
          UPSTREAM,
        );
        // A comment that may have posted never goes out on another route.
        expect(writeMayFallThrough(e, false)).toBe(false);
      }
    });

    it("is refused when the backend turned the call down (a 4xx)", () => {
      expectFailure(
        classify(
          "CreateComment",
          200,
          subrequest("HTTP fetch failed from 'graphql-go': 400: Bad Request"),
        ),
        {
          cls: GqlSchemaError,
          reason: "validation",
          refused: true,
          event: "schema_error",
        },
      );
    });

    it("is refused alongside the router's own validation failure", () => {
      expectFailure(
        classify(
          "CreateComment",
          200,
          subrequest("HTTP fetch failed from 'graphql-go': request timed out", [
            {
              message: "Cannot query field",
              extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
            },
          ]),
        ),
        {
          cls: GqlSchemaError,
          reason: "validation",
          refused: true,
          event: "schema_error",
        },
      );
    });

    it("a backend failure beside a validation error still isn't refused", () => {
      expectFailure(
        classify(
          "CreateComment",
          200,
          body({
            errors: [
              {
                message: "Cannot query field",
                extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
              },
              { message: "Upstream timeout", extensions: { code: 0 } },
            ],
            data: null,
          }),
        ),
        UPSTREAM,
      );
    });

    it("on a null root it may have run too, so it's a backend failure", () => {
      expectFailure(
        classify(
          "PostComments",
          200,
          body({
            errors: [
              {
                message:
                  "HTTP fetch failed from 'graphql-go': 504: Gateway Timeout",
                path: ["postInfoById"],
                extensions: { code: "SUBREQUEST_HTTP_ERROR" },
              },
            ],
            data: { postInfoById: null },
          }),
        ),
        UPSTREAM,
      );
    });
  });

  it("refuses FORBIDDEN with no data, and keeps unknown errors unrefused", () => {
    expectFailure(
      classify(
        "PostsByIds",
        200,
        body({
          errors: [{ message: "no", extensions: { code: "FORBIDDEN" } }],
          data: null,
        }),
      ),
      { cls: GqlForbiddenError, reason: "forbidden", refused: true },
    );
    expectFailure(
      classify(
        "PostsByIds",
        200,
        body({ errors: [{ message: "?", extensions: { code: "WAT" } }] }),
      ),
      { cls: GqlSchemaError, reason: "no_data", refused: false },
    );
  });

  it("maps errors on a null root", () => {
    const onRoot = (code: string | number | undefined, message = "x") =>
      classify(
        "PostComments",
        200,
        body({
          errors: [{ message, path: ["postInfoById"], extensions: { code } }],
          data: { postInfoById: null },
        }),
      );
    expectFailure(onRoot("NOT_FOUND"), { cls: NotFoundError, refused: false });
    expectFailure(onRoot("UPSTREAM_TIMEOUT"), UPSTREAM);
    expectFailure(onRoot(0, "internal error"), UPSTREAM);
    expectFailure(onRoot("INVALID_INPUT"), {
      cls: NotFoundError,
      refused: false,
      final: true,
    });
    expectFailure(onRoot("SOMETHING_NEW"), {
      cls: GqlSchemaError,
      reason: "no_data",
      refused: false,
    });
  });

  it("applies onNullRoot when no error explains the null", () => {
    expectFailure(
      classify("PostComments", 200, body({ data: { postInfoById: null } })),
      { cls: NotFoundError, refused: false },
    );
    const empty = classify(
      "SubredditInfoByName",
      200,
      body({ data: { subredditInfoByName: null } }),
    );
    expect(empty).toEqual({
      ok: true,
      result: { data: { subredditInfoByName: null }, errors: [] },
      event: undefined,
    });
  });

  it("reports data that came with errors as partial", () => {
    const res = classify(
      "PostsByIds",
      200,
      body({
        data: { postsInfoByIds: [null] },
        errors: [{ message: "one post failed", path: ["postsInfoByIds", 0] }],
      }),
    );
    expect(res.ok && res.event).toBe("partial_data");
    expect(res.ok && res.result.errors).toHaveLength(1);
  });
});

describe("nestedFailure", () => {
  const errors = [
    {
      message: "Resource not found",
      path: ["subredditV3", "elements"],
      extensions: { code: "NOT_FOUND" },
    },
  ];

  it("explains a nulled field by the error on its path", () => {
    expect(
      nestedFailure("SubredditFeedSdui", errors, ["subredditV3", "elements"]),
    ).toBeInstanceOf(NotFoundError);
  });

  it("lets another route try when the nested error isn't a verdict", () => {
    const at = (code: string | number | undefined, message: string) =>
      nestedFailure(
        "SubredditFeedSdui",
        [{ message, path: ["subredditV3", "elements"], extensions: { code } }],
        ["subredditV3", "elements"],
      );
    // Live: a raw fullname as the feed's `after`.
    for (const e of [
      at("UPSTREAM_TIMEOUT", "Upstream timeout"),
      at(0, "internal error"),
    ]) {
      expect(e).toBeInstanceOf(NetworkError);
      expect(isUpstream(e)).toBe(true);
    }
    for (const e of [
      at("INVALID_INPUT", "Invalid input"),
      at(undefined, "?"),
    ]) {
      expect(e).toBeInstanceOf(GqlSchemaError);
      expect((e as GqlSchemaError).reason).toBe("no_data");
      expect(isFinal(e)).toBe(false);
    }
    const auth = at("NOT_AUTHENTICATED", "Authentication required");
    expect(auth).toBeInstanceOf(GqlAuthError);
    expect(isRefused(auth)).toBe(true);
  });

  it("finds nothing when no error points there", () => {
    expect(
      nestedFailure("SubredditFeedSdui", errors, ["profileFeed", "elements"]),
    ).toBeUndefined();
    expect(
      nestedFailure("SubredditFeedSdui", [], ["subredditV3"]),
    ).toBeUndefined();
  });
});

describe("assertMutationOk", () => {
  const op = () => gqlOperation("UpdatePost");
  const result = (payload: unknown, errors: any[] = []) => ({
    data: { updatePost: payload },
    errors,
  });

  it("returns the payload when Reddit says ok", () => {
    expect(assertMutationOk(op(), result({ ok: true, errors: null }))).toEqual({
      ok: true,
      errors: null,
    });
  });

  it("treats 'not logged in' as refused: nothing ran", () => {
    const res = classify("UpdatePost", 200, loadGqlFixture("UpdatePost-guest"));
    if (!res.ok) throw res.error;
    let e: unknown;
    try {
      assertMutationOk(op(), res.result);
    } catch (err) {
      e = err;
    }
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isRefused(e)).toBe(true);
    expect(() =>
      assertMutationOk(
        op(),
        result({ ok: false, errors: [{ message: "User ID not found" }] }),
      ),
    ).toThrow(NotAuthenticatedError);
  });

  it("makes any other rejection final, with Reddit's reason", () => {
    const res = classify(
      "UpdateComment",
      200,
      loadGqlFixture("UpdateComment-guest"),
    );
    if (!res.ok) throw res.error;
    const rejection = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundError);
        expect(isFinal(e)).toBe(true);
        return (e as Error).message;
      }
      throw new Error("expected a rejection");
    };
    expect(
      rejection(() =>
        assertMutationOk(gqlOperation("UpdateComment"), res.result),
      ),
    ).toBe("Reddit rejected UpdateComment: rejected");
    expect(
      rejection(() =>
        assertMutationOk(
          op(),
          result({
            ok: false,
            errors: [{ message: "second" }],
            fieldErrors: [{ field: "title", message: "Title too long" }],
          }),
        ),
      ),
    ).toBe("Reddit rejected UpdatePost: Title too long");
    rejection(() => assertMutationOk(op(), result(null)));
    expect(
      rejection(() =>
        assertMutationOk(
          op(),
          result({ ok: false }, [
            { message: "Invalid input", path: ["updatePost"] },
          ]),
        ),
      ),
    ).toBe("Reddit rejected UpdatePost: Invalid input");
  });

  it("takes ok as landed, whatever comes beside it", () => {
    for (const extra of [
      { errors: [{ message: "couldn't load the flair" }] },
      { fieldErrors: [{ message: "bad" }] },
      { warnings: [{ message: "ignored" }] },
    ])
      expect(
        assertMutationOk(op(), result({ ok: true, ...extra })),
      ).toMatchObject({ ok: true });
    // One field of the new comment failed to load: the comment is up.
    const res = classify(
      "CreateComment",
      200,
      JSON.stringify({
        data: {
          createComment: { ok: true, commentInfo: { authorFlair: null } },
        },
        errors: [
          {
            message: "internal error",
            path: ["createComment", "commentInfo", "authorFlair"],
            extensions: { code: 0 },
          },
        ],
      }),
    );
    if (!res.ok) throw res.error;
    expect(
      assertMutationOk(gqlOperation("CreateComment"), res.result),
    ).toMatchObject({ ok: true });
  });

  it("names the document by its wire name", () => {
    expect(() =>
      assertMutationOk(gqlOperation("CreateCommentHydra"), {
        data: { createComment: { ok: false } },
        errors: [],
      }),
    ).toThrow("Reddit rejected CreateComment: rejected");
  });
});

describe("error classes", () => {
  it("subclass the errors routes.ts treats as blocks", () => {
    expect(new GqlHashError("X", "a".repeat(64))).toBeInstanceOf(ParseError);
    expect(new GqlSchemaError("X", "no_data")).toBeInstanceOf(ParseError);
    expect(new GqlAuthError("X")).toBeInstanceOf(NotAuthenticatedError);
    expect(new GqlForbiddenError("X", "edge_block")).toBeInstanceOf(
      ForbiddenError,
    );
    expect(isGqlHashDead(new GqlHashError("X", "a".repeat(64)))).toBe(true);
    expect(isGqlHashDead(new GqlSchemaError("X", "no_data"))).toBe(false);
    expect(isGqlHashDead(undefined)).toBe(false);
  });
});

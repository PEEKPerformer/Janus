import { readFileSync } from "fs";
import { join } from "path";

import { buildCommentTree, flattenVisible } from "../../../core/comment-tree";
import { ForbiddenError, NotFoundError } from "../../../core/errors";
import type { Comment } from "../../../core/model";
import { __resetGqlRegistryForTests } from "../gql/operations";
import { rid } from "../mappers/shared";
import { __resetRoutesForTests } from "../routes";
import { gqlAdapter } from "../testing/gqlHarness";

/**
 * getComments with `parentId`: one comment with what it answers and its
 * replies, for a comment the thread's first page doesn't have (an inbox
 * reply in a busy thread). Each of Reddit's routes has its own way to ask.
 */

const names = (items: Comment[]) => items.map((c) => c.dedupKey);

const t1 = (id: string, parent: string, replies: unknown[] = []) => ({
  kind: "t1",
  data: {
    id,
    name: `t1_${id}`,
    parent_id: parent,
    author: "ann",
    body: id,
    created: 1_700_000_000,
    replies: replies.length ? { data: { children: replies } } : "",
  },
});
const jsonThread = (children: unknown[]) => [
  { data: { children: [] } },
  { data: { children } },
];

beforeEach(() => {
  __resetRoutesForTests();
  __resetGqlRegistryForTests();
});

describe("a Reddit comment on its own", () => {
  const post = rid("post", "t3_1xh2sk9");

  it("JSON: the comment's own address, with the comments above it", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () =>
        jsonThread([
          t1("up2", "t1_up3", [t1("up1", "t1_up2", [t1("me1", "t1_up1")])]),
        ]),
    });
    const { items } = await r.adapter.getComments(post, {
      parentId: rid("comment", "t1_me1"),
      sort: "top",
    });
    expect(names(items)).toEqual(["t1_up2", "t1_up1", "t1_me1"]);
    // Cut off above, but it still says what it answered.
    expect(items[0].parentId).toBe(rid("comment", "t1_up3"));
    expect(items[2].parentId).toBe(items[1].id);
    expect(r.jsonCalls()).toHaveLength(1);
    const url = new URL(r.jsonCalls()[0].url);
    expect(url.pathname).toBe("/comments/1xh2sk9/comment/me1.json");
    expect(url.searchParams.get("context")).toBe("8");
    expect(url.searchParams.get("sort")).toBe("top");
  });

  it("JSON: a comment Reddit no longer has is not found, on any route", async () => {
    const r = gqlAdapter({ account: "me", json: () => jsonThread([]) });
    await expect(
      r.adapter.getComments(post, { parentId: rid("comment", "t1_gone") }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(r.calls).toHaveLength(1);
  });

  it("the app API: the same, with a row for what else each comment has", async () => {
    const r = gqlAdapter({
      gql: { PostComments: "PostComments-big-focused-context2" },
    });
    const { items } = await r.adapter.getComments(post, {
      parentId: rid("comment", "t1_19rr559apbbkx"),
    });
    expect(names(items)).toEqual([
      "t1_19rr2kd0yhzky",
      "t1_19rr3befuryar",
      "t1_19rr559apbbkx",
    ]);
    expect(r.gqlCalls()[0].vars).toMatchObject({
      id: "t3_1xh2sk9",
      focusedCommentContext: {
        commentId: "t1_19rr559apbbkx",
        isFocusedThreadOnly: true,
        minDeepCommentParents: 8,
      },
      numParents: 8,
    });
    const rows = flattenVisible(buildCommentTree(items), new Set());
    expect(
      rows
        .filter((v) => v.loadMore)
        .map((v) => (v.loadMore as { missingCount: number }).missingCount),
    ).toEqual([5, 3, 17]);
  });

  it("the app API answering without the comment is not found", async () => {
    const r = gqlAdapter({
      gql: { PostComments: "PostComments-big-focused-context2" },
    });
    await expect(
      r.adapter.getComments(post, { parentId: rid("comment", "t1_other") }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("the web page, when everything else refuses, and only if it has the comment", async () => {
    const html = readFileSync(
      join(__dirname, "../__fixtures__/shredditComments.html"),
      "utf8",
    );
    const [, shown] = /thingId="(t1_[a-z0-9]+)"/i.exec(html)!;
    const pages: string[] = [];
    const asked = (comment: string) =>
      gqlAdapter({
        account: "me",
        json: () => new ForbiddenError(),
        gql: { PostComments: { status: 403, body: "<html>edge</html>" } },
        page: (url) => {
          pages.push(url);
          return html;
        },
      }).adapter.getComments(post, { parentId: rid("comment", comment) });
    const { items } = await asked(shown);
    expect(names(items)).toContain(shown);
    expect(pages[0]).toBe(
      `https://www.reddit.com/comments/1xh2sk9/comment/${shown.slice(3)}/?context=8`,
    );
    __resetRoutesForTests();
    await expect(asked("t1_other")).rejects.toThrow();
  });
});

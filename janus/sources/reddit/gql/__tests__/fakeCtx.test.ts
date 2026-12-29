import { createHash } from "crypto";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

import type { JanusId } from "../../../../core/ids";
import type { Post } from "../../../../core/model";
import { isPreflight } from "../../routeMarks";
import { GqlAuthError, GqlHashError } from "../errors";
import {
  __resetGqlRegistryForTests,
  gqlOperation,
  setGqlOverrides,
} from "../operations";
import { fakeGqlCtx } from "../testing/fakeCtx";
import { testJwt } from "../testing/jwt";

beforeEach(() => __resetGqlRegistryForTests());

const silentOk = {
  UpdatePostSaveState: "UpdatePostSaveState-guest-silent-ok",
} as const;

describe("fakeGqlCtx", () => {
  it("refuses a guest a signed-in op before sending anything", async () => {
    const ctx = fakeGqlCtx({ responses: { GetAccount: "GetAccount-guest" } });
    const e = await ctx.run("GetAccount", {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.calls).toEqual([]);
  });

  it("lets restore ask for a signed-in token while still the guest", async () => {
    const ctx = fakeGqlCtx({ responses: { GetAccount: "GetAccount-guest" } });
    const e = await ctx
      .run("GetAccount", {}, { expectUser: true })
      .catch((x) => x);
    // Sent, and the guest answer classified for real.
    expect(ctx.calls).toHaveLength(1);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isPreflight(e)).toBe(false);
  });

  it("runs the backup when the primary's hash is dead", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPostsAmqx: { body: { data: { search: {} } } } },
      usable: { SearchPosts: false },
    });
    const res = await ctx.run("SearchPosts", { sort: "TOP" });
    expect(res.data).toEqual({ search: {} });
    expect(ctx.calls).toEqual([
      { op: "SearchPostsAmqx", vars: { sort: "TOP" } },
    ]);
    expect(ctx.events).toEqual([
      {
        kind: "op",
        op: "SearchPosts",
        outcome: "backup_used",
        code: "SearchPostsAmqx",
      },
    ]);
  });

  it("an op switched off runs neither itself nor its backup", async () => {
    setGqlOverrides({ off: ["SearchPosts"] });
    const ctx = fakeGqlCtx({
      responses: { SearchPostsAmqx: { body: { data: { search: {} } } } },
    });
    const e = await ctx.run("SearchPosts", {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.calls).toEqual([]);
    expect(ctx.events).toEqual([]);
  });

  it("preflights a dead op with no usable backup", async () => {
    const ctx = fakeGqlCtx({ responses: {}, usable: { GetRules: false } });
    const e = await ctx.run("GetRules", {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isPreflight(e)).toBe(true);
    setGqlOverrides({ off: ["SearchPostsAmqx"] });
    const ctx2 = fakeGqlCtx({ responses: {}, usable: { SearchPosts: false } });
    expect(isPreflight(await ctx2.run("SearchPosts", {}).catch((x) => x))).toBe(
      true,
    );
    expect(ctx2.calls).toEqual([]);
  });

  it("tries the backup once when Reddit says the hash is retired, then remembers", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: "GetSubredditRules-err-unknown-hash",
        PostCommentsAmqx: { body: { data: { postInfoById: { id: "t3_x" } } } },
      },
    });
    await ctx.run("PostComments", { id: "t3_x" });
    await ctx.run("PostComments", { id: "t3_x" });
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "PostComments",
      "PostCommentsAmqx",
      "PostCommentsAmqx",
    ]);
    expect(ctx.events.map((e) => e.outcome)).toEqual([
      "hash_dead",
      "backup_used",
      "backup_used",
    ]);
    // The codes the real client reports: the dead document, the backup.
    expect(ctx.events[0]).toEqual({
      kind: "op",
      op: "PostComments",
      outcome: "hash_dead",
      code: gqlOperation("PostComments").hash.slice(0, 8),
    });
    expect(ctx.events[1]).toMatchObject({ code: "PostCommentsAmqx" });
  });

  it("skips the backup when asked to", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "GetSubredditRules-err-unknown-hash" },
    });
    const e = await ctx
      .run("PostComments", {}, { noBackup: true })
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(ctx.calls.map((c) => c.op)).toEqual(["PostComments"]);
  });

  it("throws for an op the test didn't route", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    await expect(ctx.run("PostsByIds", {})).rejects.toThrow(
      "no fake response for PostsByIds",
    );
  });

  it("hands a route the variables and how many calls came before", async () => {
    const seen: [unknown, number][] = [];
    const ctx = fakeGqlCtx({
      responses: {
        PostsByIds: (vars, n) => {
          seen.push([vars.ids, n]);
          return { body: { data: { postsInfoByIds: [] } } };
        },
      },
    });
    await ctx.run("PostsByIds", { ids: ["t3_a"] });
    await ctx.run("PostsByIds", { ids: ["t3_b"] });
    expect(seen).toEqual([
      [["t3_a"], 0],
      [["t3_b"], 1],
    ]);
  });

  describe("mutate", () => {
    it("never sends a write for a guest, even one Reddit would 'accept'", async () => {
      for (const opts of [
        { account: "guest" as const },
        { account: "me" as const, tokenKind: "guest" as const },
      ]) {
        const ctx = fakeGqlCtx({ responses: silentOk, ...opts });
        const e = await ctx
          .mutate("UpdatePostSaveState", {
            input: { postId: "t3_0", saveState: "SAVED" },
          })
          .catch((x) => x);
        expect(e).toBeInstanceOf(GqlAuthError);
        expect(isPreflight(e)).toBe(true);
        expect(ctx.calls).toEqual([]);
      }
    });

    it("returns the payload for a signed-in account", async () => {
      const ctx = fakeGqlCtx({ responses: silentOk, account: "me" });
      expect(
        await ctx.mutate("UpdatePostSaveState", {
          input: { postId: "t3_x", saveState: "SAVED" },
        }),
      ).toEqual({ errors: null, ok: true });
      expect(ctx.account()).toMatchObject({ username: "me", isGuest: false });
    });

    it("throws what Reddit rejected", async () => {
      const ctx = fakeGqlCtx({
        responses: { UpdateComment: "UpdateComment-guest" },
        account: "me",
      });
      await expect(ctx.mutate("UpdateComment", {})).rejects.toThrow(
        "Reddit rejected UpdateComment: rejected",
      );
    });
  });

  it("remembers posts and their community", () => {
    const id = "reddit:www.reddit.com:post:t3_x" as JanusId;
    const ctx = fakeGqlCtx({
      responses: {},
      postMeta: { "reddit:www.reddit.com:post:t3_y": { sub: "pics" } },
    });
    const post = {
      id,
      community: { name: "aww" },
      permalinkRoute: { kind: "post", params: { permalink: "/r/aww/x/" } },
    } as unknown as Post;
    expect(ctx.remember([post])).toEqual([post]);
    expect(ctx.remembered).toEqual([post]);
    expect(ctx.postMeta(id)).toEqual({ sub: "aww", permalink: "/r/aww/x/" });
    expect(ctx.postMeta("reddit:www.reddit.com:post:t3_y" as JanusId)).toEqual({
      sub: "pics",
    });
    expect(ctx.budgetLow()).toBe(false);
  });
});

describe("testJwt", () => {
  it("carries the claims and never looks like a live token", () => {
    const jwt = testJwt({ sub: "loid", lid: "t2_test", exp: 1.5 });
    const [header, payload, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({
      sub: "loid",
      lid: "t2_test",
      exp: 1.5,
    });
    expect(JSON.parse(Buffer.from(header, "base64url").toString()).alg).toBe(
      "none",
    );
    expect(sig).toBe("unsigned");
    expect(jwt).not.toMatch(/^eyJhbGci/);
  });
});

describe("gql fixtures", () => {
  const dir = join(__dirname, "../../__fixtures__/gql");
  const files = readdirSync(dir);
  // Place names the probes' location could leak through (geo-targeted
  // feeds), kept as hashes so this test doesn't publish them either, with
  // their lengths so they can be found inside longer words ("r/<Town>CT"),
  // the way the plan's grep finds them.
  const PLACES = new Map([
    ["c76e1c8f366279da648fcc12a1bf99355a04257e23f22697ef13ec86c3994953", 11],
    ["9a08498936078c81ec926fedbce5e7c98ddccd9ab86cca60b3f4b9ee7477f5e3", 5],
    ["79757f55a28b64240191dcb0478d17a68c594b2040e3b56ad82a8af5e40bfb1c", 6],
    ["f6eafacb6bcd76ff644d2f027d06a021bedff024c6d500ea89340ed049410973", 8],
  ]);
  const sha = (w: string) => createHash("sha256").update(w).digest("hex");
  const placesIn = (text: string, places = PLACES) => {
    const lengths = [...new Set(places.values())];
    const hits = new Set<string>();
    for (const word of new Set(text.toLowerCase().match(/[a-z]+/g) ?? []))
      for (const n of lengths)
        for (let i = 0; i + n <= word.length; i++)
          if (places.has(sha(word.slice(i, i + n)))) hits.add(word);
    return [...hits];
  };

  it("finds a name inside a longer word, as the grep would", () => {
    const pics = new Map([[sha("pics"), 4]]);
    expect(placesIn('{"name":"r/PicsCT","n":"t3_pi"}', pics)).toEqual([
      "picsct",
    ]);
    expect(placesIn('{"name":"r/pic"}', pics)).toEqual([]);
  });

  it("hold no live token, geo field or place name", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(dir, f), "utf8");
      expect([f, /eyJhbGci|geo_subreddits/i.test(text)]).toEqual([f, false]);
      expect([f, placesIn(text)]).toEqual([f, []]);
    }
  });
});

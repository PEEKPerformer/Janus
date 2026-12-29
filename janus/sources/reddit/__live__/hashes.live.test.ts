/**
 * LIVE check that Reddit still knows every persisted query in the registry
 * (gql/ops/*.ts). Skipped unless REDDIT_LIVE_HASHES=1; never part of a
 * normal run:
 *
 *   REDDIT_LIVE_HASHES=1 npx jest janus/sources/reddit/__live__/hashes.live
 *
 * Signed out, with a fresh jar: one guest token, then one request per
 * registry key, 1.5 s apart (~60 requests). Queries get the least they
 * need. Mutations go out ONLY with the guest token and ONLY against ids
 * and names that can't exist (t3_0, t1_0, t2_0, t5_0, a name with a
 * hyphen), so nothing can change anywhere. A hash is dead when Reddit
 * answers "persisted query not found"; any other answer (data, a
 * validation error, "not logged in") means Reddit still has the document.
 * Prints an op → live/dead table; fails if any is dead.
 */
import { tokenClaims, tokenKind } from "../gql/token";
import {
  GQL_HOST_URLS,
  GQL_OP_NAMES,
  gqlOperation,
  type GqlOpName,
} from "../gql/operations";
import {
  COMMENT_FRAGMENT_VARIABLES,
  POST_FRAGMENT_VARIABLES,
  SUBREDDIT_INFO_VARIABLES,
} from "../gql/vars";
import { safariUserAgent } from "../userAgent";

const live = process.env.REDDIT_LIVE_HASHES === "1" ? describe : describe.skip;

/** A name no community or user can have: Reddit's names take no hyphen. */
const NO_NAME = "-janus-hash-check-";

/** What each query asks, at its smallest. */
const QUERY_VARS: Partial<Record<GqlOpName, Record<string, unknown>>> = {
  HomeFeedSdui: { sort: "HOT" },
  PopularFeedSdui: { sort: "HOT" },
  SubredditFeedSdui: { subredditName: "pics", sort: "HOT" },
  CustomFeedSdui: { path: "/user/reddit/m/x", sort: "HOT" },
  PostsByIds: { ...POST_FRAGMENT_VARIABLES, ids: ["t3_0"] },
  PostComments: { ...POST_FRAGMENT_VARIABLES, id: "t3_0" },
  PostCommentsAmqx: { ...POST_FRAGMENT_VARIABLES, id: "t3_0" },
  LiveCommentsByIds: { ...COMMENT_FRAGMENT_VARIABLES, ids: ["t1_0"] },
  LiveCommentsByIdsAmqx: { ...COMMENT_FRAGMENT_VARIABLES, ids: ["t1_0"] },
  SubredditInfoByName: { ...SUBREDDIT_INFO_VARIABLES, subredditName: "pics" },
  SubredditInfoByNameAmqx: {
    ...SUBREDDIT_INFO_VARIABLES,
    subredditName: "pics",
  },
  GetRules: { subredditId: "t5_2qh0u" },
  GetSubredditRules: { name: "pics" },
  SearchPosts: { query: "pics", productSurface: "android", pageSize: 1 },
  SearchPostsAmqx: { query: "pics", productSurface: "android", pageSize: 1 },
  SearchPeople: { query: "spez", productSurface: "android", pageSize: 1 },
  SearchPeopleAmqx: { query: "spez", productSurface: "android", pageSize: 1 },
  SearchCommunities: {
    query: "pics",
    productSurface: "android",
    pageSize: 1,
    first: 1,
  },
  CommunityPickerSearchPaginated: {
    query: "pics",
    productSurface: "android",
    pageSize: 1,
    first: 1,
  },
  ExploreFeedSdui: { includeCarouselRecommendations: true },
  UserProfile: { name: "spez", includePremiumAvatarTreatment: false },
  GetProfilePostFlairTemplates: { username: "spez", range: "ALL" },
  SubmittedPostsFeedSdui: { username: "spez", sort: "NEW" },
  SubmittedComments: { name: "spez", sort: "NEW", pageSize: 1 },
  GetPostFlairSettings: { subredditName: "pics" },
  GetPostFlairs: { subredditId: "t5_2qh0u" },
};

/** Every mutation, aimed at nothing: ids and names that can't exist. */
const MUTATION_VARS: Partial<Record<GqlOpName, Record<string, unknown>>> = {
  UpdatePostVoteState: { input: { postId: "t3_0", voteState: "NONE" } },
  UpdateCommentVoteState: { input: { commentId: "t1_0", voteState: "NONE" } },
  UpdatePostSaveState: { input: { postId: "t3_0", saveState: "NONE" } },
  UpdateCommentSaveState: { input: { commentId: "t1_0", saveState: "NONE" } },
  CreateComment: { input: { postId: "t3_0", content: { markdown: "x" } } },
  CreateCommentHydra: {
    input: { postId: "t3_0", content: { markdown: "x" } },
  },
  UpdateComment: { input: { commentId: "t1_0", content: { markdown: "x" } } },
  UpdatePost: { input: { postId: "t3_0", content: { markdown: "x" } } },
  DeletePost: { input: { postId: "t3_0" } },
  DeleteComment: { input: { commentId: "t1_0" } },
  UpdateSubredditSubscriptions: {
    input: { inputs: [{ subredditId: "t5_0", subscribeState: "NONE" }] },
  },
  UpdateProfileFollowState: { input: { accountId: "t2_0", state: "NONE" } },
  UpdateRedditorBlockState: { redditorId: "t2_0", blockState: "NONE" },
  CreateSubredditPost: {
    input: {
      subredditName: NO_NAME,
      title: "x",
      isSpoiler: false,
      isNsfw: false,
      content: { markdown: "x" },
    },
  },
  BatchCreateMediaUploadLease: {
    input: { fileInputs: [{ mimeType: "INVALID", uploadStrategy: "BASIC" }] },
  },
  ReadNotificationLoggedIn: { input: { notificationId: "0" } },
  MarkInboxAsRead: { input: { types: ["INVALID"] } },
  AddSubredditsToMultireddit: {
    input: { multiLabel: `/user/${NO_NAME}/m/x/`, subredditIds: ["t5_0"] },
  },
  UpdateOptInToQuarantinedSubreddit: {
    input: { subredditId: "t5_0", optInState: "OPTED_IN" },
  },
  UpdateOptInToGatedSubreddit: { input: { subredditName: NO_NAME } },
  ReportPost: { input: { postId: "t3_0", siteRule: "OTHER" } },
  ReportComment: { input: { commentId: "t1_0", siteRule: "OTHER" } },
  UpdatePostNsfwState: { input: { postId: "t3_0", nsfwState: "NONE" } },
};

const UA = safariUserAgent("26.0");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Runs in every jest run: it sends nothing, and keeps the live check's
// mutations harmless as the registry grows.
describe("the hash check's mutations", () => {
  it("every mutation is aimed at nothing", () => {
    for (const name of GQL_OP_NAMES) {
      if (gqlOperation(name).kind !== "mutation") continue;
      const vars = MUTATION_VARS[name];
      expect([name, vars !== undefined]).toEqual([name, true]);
      // No id but the invalid ones, no name but one no community can have.
      const ids = JSON.stringify(vars).match(/t\d_[a-z0-9]+/g) ?? [];
      expect(ids.filter((id) => !/^t\d_0$/.test(id))).toEqual([]);
    }
  });
});

live("persisted queries, live (signed out)", () => {
  jest.setTimeout(300_000);
  const jar = new Map<string, string>();

  /** Node fetch with the jar; stops the run on a 429. */
  async function send(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ): Promise<{ status: number; text: string }> {
    await sleep(1500);
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(url, {
      ...init,
      headers: {
        "User-Agent": UA,
        ...init.headers,
        ...(cookie && { Cookie: cookie }),
      },
    });
    for (const c of (res.headers as any).getSetCookie?.() ?? []) {
      const [kv] = c.split(";");
      const i = kv.indexOf("=");
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    if (res.status === 429) throw new Error(`429 from ${url}: stopping.`);
    return { status: res.status, text: await res.text() };
  }

  /** A guest token from /svc/shreddit/token (a 400 first sets the csrf). */
  async function guestToken(): Promise<string> {
    for (let i = 0; i < 2; i++) {
      const res = await send("https://www.reddit.com/svc/shreddit/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csrf_token: jar.get("csrf_token") ?? "" }),
      });
      if (res.status === 200) return JSON.parse(res.text).token;
    }
    throw new Error("Reddit didn't issue a guest token.");
  }

  it("Reddit still knows every document in the registry", async () => {
    const token = await guestToken();
    const claims = tokenClaims(token);
    // Never send a mutation with anything but a guest token.
    expect(claims && tokenKind(claims)).toBe("guest");
    const rows: {
      op: string;
      kind: string;
      status: number;
      verdict: string;
    }[] = [];
    for (const name of GQL_OP_NAMES) {
      const op = gqlOperation(name);
      const variables =
        op.kind === "mutation" ? MUTATION_VARS[name] : QUERY_VARS[name];
      if (!variables) {
        rows.push({ op: name, kind: op.kind, status: 0, verdict: "no vars" });
        continue;
      }
      const res = await send(GQL_HOST_URLS.cf, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(jar.get("loid") && { "X-Reddit-Loid": jar.get("loid")! }),
        },
        body: JSON.stringify({
          operationName: op.operationName ?? name,
          variables,
          extensions: { persistedQuery: { version: 1, sha256Hash: op.hash } },
        }),
      });
      const dead =
        /persisted\s*query\s*not\s*found|PersistedQueryNotFound/i.test(
          res.text,
        );
      let detail = "";
      try {
        const body = JSON.parse(res.text);
        detail = body?.errors?.[0]?.message ?? (body?.data ? "data" : "");
      } catch {
        detail = "not json";
      }
      rows.push({
        op: name,
        kind: op.kind,
        status: res.status,
        verdict: dead ? "DEAD" : `live (${String(detail).slice(0, 60)})`,
      });
    }
    console.log(
      rows
        .map(
          (r) =>
            `${r.op.padEnd(36)} ${r.kind.padEnd(9)} ${r.status} ${r.verdict}`,
        )
        .join("\n"),
    );
    expect(rows.filter((r) => r.verdict === "DEAD").map((r) => r.op)).toEqual(
      [],
    );
  });
});

import type { RouteStore } from "../../routes";
import {
  DEAD_HASH_MS,
  GQL_HOST_URLS,
  GQL_OPERATIONS,
  GQL_OP_NAMES,
  MAX_HASH_OVERRIDES,
  __resetGqlRegistryForTests,
  clearDeadHashes,
  gqlHosts,
  gqlOpUsable,
  gqlOperation,
  gqlRegistryStatus,
  markHashDead,
  mergeOps,
  setGqlOverrides,
  type GqlOpName,
} from "../operations";
import type { GqlOperationDef } from "../opTypes";

let t = 1_000_000;
let kv: Map<string, string>;
beforeEach(() => {
  t = 1_000_000;
  kv = new Map();
  const store: RouteStore = {
    get: (k) => kv.get(k),
    set: (k, v) => void kv.set(k, v),
    clear: () => kv.clear(),
  };
  __resetGqlRegistryForTests({ store, now: () => t });
});

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

// The plan's op table (§2): every op Janus uses in v1, and nothing else.
const EXPECTED_OPS = [
  "HomeFeedSdui",
  "PopularFeedSdui",
  "SubredditFeedSdui",
  "CustomFeedSdui",
  "PostsByIds",
  "PostComments",
  "PostCommentsAmqx",
  "LiveCommentsByIds",
  "LiveCommentsByIdsAmqx",
  "SubredditInfoByName",
  "SubredditInfoByNameAmqx",
  "GetRules",
  "GetSubredditRules",
  "PostComposerCommunity",
  "SearchPosts",
  "SearchPostsAmqx",
  "SearchPeople",
  "SearchPeopleAmqx",
  "SearchComments",
  "SearchCommunities",
  "CommunityPickerSearchPaginated",
  "ExploreFeedSdui",
  "GetPostFlairSettings",
  "GetPostFlairs",
  "UserProfile",
  "GetProfilePostFlairTemplates",
  "SubmittedPostsFeedSdui",
  "SubmittedComments",
  "SavedPostsFeedSdui",
  "SavedPostsFeedSduiAmqx",
  "SavedComments",
  "UpvotedPosts",
  "UpvotedPostsAmqx",
  "DownvotedPosts",
  "HiddenPosts",
  "GetAccount",
  "UserSubreddits",
  "MyAuthoredMultireddits",
  "GetInboxNotificationFeedV2",
  "GetAccountPreferences",
  "UpdatePostVoteState",
  "UpdateCommentVoteState",
  "UpdatePostSaveState",
  "UpdateCommentSaveState",
  "CreateComment",
  "CreateCommentHydra",
  "UpdateComment",
  "UpdatePost",
  "DeletePost",
  "DeleteComment",
  "UpdateSubredditSubscriptions",
  "UpdateProfileFollowState",
  "UpdateRedditorBlockState",
  "CreateSubredditPost",
  "BatchCreateMediaUploadLease",
  "ReadNotificationLoggedIn",
  "MarkInboxAsRead",
  "AddSubredditsToMultireddit",
  "UpdateOptInToQuarantinedSubreddit",
  "UpdateOptInToGatedSubreddit",
  "ReportPost",
  "ReportComment",
  "UpdatePostNsfwState",
];

// Writes that create something: a timeout must never resend them.
const CREATES = [
  "CreateComment",
  "CreateCommentHydra",
  "CreateSubredditPost",
  "ReportPost",
  "ReportComment",
];

const defs = () =>
  GQL_OP_NAMES.map((name) => [name, GQL_OPERATIONS[name]] as const) as [
    GqlOpName,
    GqlOperationDef,
  ][];

describe("the registry", () => {
  it("has exactly the op table's ops", () => {
    expect([...GQL_OP_NAMES].sort()).toEqual([...EXPECTED_OPS].sort());
  });

  it("refuses an op registered twice", () => {
    const op: GqlOperationDef = {
      hash: HASH_A,
      kind: "query",
      auth: "any",
      root: "x",
    };
    expect(() => mergeOps({ A: op }, { B: op }, { A: op })).toThrow(/A/);
    expect(Object.keys(mergeOps({ A: op }, { B: op }))).toEqual(["A", "B"]);
  });

  it("has one well-formed hash per op", () => {
    const hashes = defs().map(([, d]) => d.hash);
    for (const h of hashes) expect(h).toMatch(/^[0-9a-f]{64}$/);
    // Dead-hash memory is keyed by hash, so two ops must never share one.
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("backs an op only with an existing op of the same kind, auth and root", () => {
    for (const [name, def] of defs()) {
      if (!def.backup) continue;
      const backup = (GQL_OPERATIONS as Record<string, GqlOperationDef>)[
        def.backup
      ];
      expect([name, backup && backup.kind]).toEqual([name, def.kind]);
      expect(backup.auth).toBe(def.auth);
      expect(backup.root).toBe(def.root);
      expect(backup.backup).toBeUndefined();
    }
  });

  it("sends a backup document under its primary's name", () => {
    const wire = (n: GqlOpName) => gqlOperation(n).operationName;
    expect(wire("SearchPostsAmqx")).toBe("SearchPosts");
    expect(wire("PostCommentsAmqx")).toBe("PostComments");
    expect(wire("CreateCommentHydra")).toBe("CreateComment");
    expect(wire("CommunityPickerSearchPaginated")).toBe(
      "CommunityPickerSearchPaginated",
    );
    expect(wire("GetRules")).toBe("GetRules");
  });

  it("never resends a write that creates something", () => {
    for (const [name, def] of defs()) {
      if (def.kind === "query") {
        expect([name, def.idempotent]).toEqual([name, undefined]);
        continue;
      }
      expect([name, def.auth]).toEqual([name, "user"]);
      expect([name, def.idempotent]).toEqual([name, !CREATES.includes(name)]);
    }
  });

  it("only knows its own ops", () => {
    // @ts-expect-error not an op
    expect(() => gqlOperation("NotAnOp")).toThrow(/NotAnOp/);
  });

  it("has a URL per host, cf first", () => {
    expect(GQL_HOST_URLS.cf).toBe("https://cf.gql-fed.reddit.com/");
    expect(GQL_HOST_URLS.fastly).toBe("https://gql-fed.reddit.com/");
    expect(gqlHosts()).toEqual(["cf", "fastly"]);
  });
});

describe("setGqlOverrides", () => {
  it("swaps a known op's hash and keeps valid siblings of bad entries", () => {
    setGqlOverrides({
      hosts: ["fastly", "fastly", "akamai", "cf"],
      hashes: {
        PostsByIds: HASH_A,
        GetRules: HASH_B.toUpperCase(),
        SearchPosts: "c".repeat(63),
        SearchPeople: "c".repeat(65),
        NewOp: HASH_A,
        postsbyids: HASH_B,
      },
      off: ["CreateSubredditPost", "Nope", 7],
    });
    expect(gqlOperation("PostsByIds")).toMatchObject({
      hash: HASH_A,
      overridden: true,
    });
    for (const n of ["GetRules", "SearchPosts", "SearchPeople"] as const)
      expect(gqlOperation(n)).toMatchObject({
        hash: GQL_OPERATIONS[n].hash,
        overridden: false,
      });
    expect(GQL_OP_NAMES).not.toContain("NewOp");
    expect(gqlHosts()).toEqual(["fastly", "cf"]);
    expect(gqlOpUsable("CreateSubredditPost")).toBe(false);
    expect(gqlRegistryStatus()).toMatchObject({
      offOps: ["CreateSubredditPost"],
      overridden: ["PostsByIds"],
    });
  });

  it("goes back to the built-ins for {} or anything not an object", () => {
    for (const raw of [{}, undefined, null, "gql", [], 42, { hosts: [] }]) {
      setGqlOverrides({ hashes: { PostsByIds: HASH_A }, off: ["GetRules"] });
      setGqlOverrides(raw);
      expect(gqlOperation("PostsByIds").hash).toBe(
        GQL_OPERATIONS.PostsByIds.hash,
      );
      expect(gqlOpUsable("GetRules")).toBe(true);
      expect(gqlHosts()).toEqual(["cf", "fastly"]);
    }
  });

  it("ignores hashes that aren't an object", () => {
    setGqlOverrides({ hashes: [HASH_A], off: ["GetRules"] });
    expect(gqlRegistryStatus().overridden).toEqual([]);
    expect(gqlOpUsable("GetRules")).toBe(false);
  });

  it(`reads at most ${MAX_HASH_OVERRIDES} hash entries`, () => {
    const hashes: Record<string, string> = {};
    for (let i = 0; i < MAX_HASH_OVERRIDES; i++) hashes[`Junk${i}`] = HASH_A;
    hashes.PostsByIds = HASH_B;
    setGqlOverrides({ hashes });
    expect(gqlOperation("PostsByIds").hash).toBe(
      GQL_OPERATIONS.PostsByIds.hash,
    );
    setGqlOverrides({ hashes: { PostsByIds: HASH_B, ...hashes } });
    expect(gqlOperation("PostsByIds").hash).toBe(HASH_B);
  });
});

describe("dead hashes", () => {
  it("are remembered by hash, persisted, for six hours", () => {
    const hash = GQL_OPERATIONS.GetRules.hash;
    markHashDead("GetRules", hash);
    expect(gqlOpUsable("GetRules")).toBe(false);
    expect(kv.has(`dead:${hash}`)).toBe(true);
    expect(gqlRegistryStatus().deadOps).toEqual([
      { op: "GetRules", hash8: hash.slice(0, 8) },
    ]);
    t += DEAD_HASH_MS - 1;
    expect(gqlOpUsable("GetRules")).toBe(false);
    t += 1;
    expect(gqlOpUsable("GetRules")).toBe(true);
  });

  it("come back to life with a new hash from the remote file", () => {
    markHashDead("GetRules", GQL_OPERATIONS.GetRules.hash);
    setGqlOverrides({ hashes: { GetRules: HASH_A } });
    expect(gqlOpUsable("GetRules")).toBe(true);
    markHashDead("GetRules", HASH_A);
    expect(gqlOpUsable("GetRules")).toBe(false);
    setGqlOverrides({});
    expect(gqlOpUsable("GetRules")).toBe(false);
  });

  it("are forgotten by clearDeadHashes", () => {
    markHashDead("PostsByIds", GQL_OPERATIONS.PostsByIds.hash);
    clearDeadHashes();
    expect(gqlOpUsable("PostsByIds")).toBe(true);
    expect(gqlRegistryStatus().deadOps).toEqual([]);
  });

  it("ignore an unreadable store entry", () => {
    kv.set(`dead:${GQL_OPERATIONS.PostsByIds.hash}`, "{not json");
    expect(gqlOpUsable("PostsByIds")).toBe(true);
  });
});

import type { GqlOperationDef } from "../opTypes";

/**
 * Communities, their rules, search and discovery (after Hydra's
 * api/gql/SubredditAccess.ts, SubredditDetails.ts, SubmitPost.ts and Search.ts,
 * and Amqx/reddit-gql's operations).
 */
export const COMMUNITY_OPS = {
  // Subreddit, UnavailableSubreddit (banned, private, quarantined, gated) or
  // null when the name doesn't exist: callers read all three.
  SubredditInfoByName: {
    hash: "8c1815b07b762aee3c086cc84306f14b3907018e9ee152046c8e4d08ad4c7b88",
    kind: "query",
    auth: "any",
    root: "subredditInfoByName",
    onNullRoot: "empty",
    backup: "SubredditInfoByNameAmqx",
  },
  // Its variables are a subset of Hydra's, which the builder sends.
  SubredditInfoByNameAmqx: {
    hash: "6b9c1679e69097e1c6df364adc11183afe6e2b6545dd1c0c1cc8f7490448c3e5",
    kind: "query",
    auth: "any",
    root: "subredditInfoByName",
    onNullRoot: "empty",
    operationName: "SubredditInfoByName",
  },
  GetRules: {
    hash: "4902196475197c7a61271b7381b0229f42cd698929899be77b878a90e15fa5b8",
    kind: "query",
    auth: "any",
    root: "subredditInfoById",
    onNullRoot: "not_found",
  },
  // Not GetRules' backup: it takes a name, not an id, and returns HTML only.
  GetSubredditRules: {
    hash: "31711128de3533e8c03ad64c7b5229e6524b8c194995de8c817ef934a1f5331c",
    kind: "query",
    auth: "any",
    root: "subredditInfoByName",
    onNullRoot: "not_found",
  },
  // The app's own post composer: the community's rules for a new post and
  // which kinds of post it takes (Hydra's SubmitPost.ts).
  PostComposerCommunity: {
    hash: "f1a29ca73fcaa3acf880a71516c7216a73659bcc2284eabcbacd58c683608c07",
    kind: "query",
    auth: "any",
    root: "subredditInfoByName",
    onNullRoot: "empty",
  },
  SearchPosts: {
    hash: "c3d31b88bfa15180fdcd0c8f6f13b8c0e131d0c981c9b9c8a7c537ddd0ed3348",
    kind: "query",
    auth: "any",
    root: "search",
    backup: "SearchPostsAmqx",
  },
  SearchPostsAmqx: {
    hash: "8610e33521c90caa8d12576800c18b708ce0d19df3dfac8e2aad55d9860e4bf9",
    kind: "query",
    auth: "any",
    root: "search",
    operationName: "SearchPosts",
  },
  SearchPeople: {
    hash: "db3607c1a7deea8441614a053c5f434f60da0c8c931db952f819a59d534d9743",
    kind: "query",
    auth: "any",
    root: "search",
    backup: "SearchPeopleAmqx",
  },
  SearchPeopleAmqx: {
    hash: "d9211ac33f72079f25cb4c8a8e00a2b4889e984f70278ec91283965c7856d33d",
    kind: "query",
    auth: "any",
    root: "search",
    operationName: "SearchPeople",
  },
  SearchComments: {
    hash: "168fc25b93376ff2f4f2087770b6b26ee8ce2ea1c404c2ca0e8a7596ccc735ce",
    kind: "query",
    auth: "any",
    root: "search",
  },
  // The builder sends the union of both documents' variables, so Hydra's
  // community picker can stand in when this hash dies.
  SearchCommunities: {
    hash: "a3333069c1ead3ceec6d9bf4da4185ff584f69d0ba8b586e545b32ea62170932",
    kind: "query",
    auth: "any",
    root: "search",
    backup: "CommunityPickerSearchPaginated",
  },
  CommunityPickerSearchPaginated: {
    hash: "b58025ad0c98bdb93e9dc1db909accf440573bd7d3a48d2c73a02e96d33f1943",
    kind: "query",
    auth: "any",
    root: "search",
  },
  ExploreFeedSdui: {
    hash: "78c98e9b4f7845ebe3bd5a22f614a84fb77b9e0bd527a73bbf1eb4a8b348183e",
    kind: "query",
    auth: "any",
    root: "exploreFeedV1",
  },
} as const satisfies Record<string, GqlOperationDef>;

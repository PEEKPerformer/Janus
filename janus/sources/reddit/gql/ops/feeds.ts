import type { GqlOperationDef } from "../opTypes";

/**
 * Post feeds and full posts. Every feed is two requests, like Reddit's app:
 * a *FeedSdui query for the page's post ids, then PostsByIds for the posts
 * (after Hydra's api/gql/Posts.ts).
 */
export const FEED_OPS = {
  HomeFeedSdui: {
    hash: "03d0ec0f2674005fe6c9777f952bd063ea2236527794344d4579fec8a669bea0",
    kind: "query",
    auth: "any",
    root: "homeV3",
  },
  PopularFeedSdui: {
    hash: "effee8db2d66287bea4e08a3ccf3a5fcb2db245c363be6fe50a3ba01e9962a24",
    kind: "query",
    auth: "any",
    root: "popularV3",
  },
  AllFeedSdui: {
    hash: "dea8ebf08bd9127a580fd664b9c312e590a195690f5c04c32d60b9370d876fb0",
    kind: "query",
    auth: "any",
    root: "allV3",
    backup: "AllFeedSduiAmqx",
  },
  // Another app version's r/all document (Amqx/reddit-gql), same variables.
  AllFeedSduiAmqx: {
    hash: "0e9c0045dd244e934efd0ea4fefc00cb0b4d91523e2f09c8af075856cb59b937",
    kind: "query",
    auth: "any",
    root: "allV3",
    operationName: "AllFeedSdui",
  },
  SubredditFeedSdui: {
    hash: "45faffc9969af3d623a079e279c9d9a535b6f877809426a9a8ed203f046a23f0",
    kind: "query",
    auth: "any",
    root: "subredditV3",
  },
  // Multireddits ("custom feeds" in Reddit's app).
  CustomFeedSdui: {
    hash: "5a7d82da6ae429dcc26d7e7f0530c09dabc27f140db52c44312d6c9a5fac5a04",
    kind: "query",
    auth: "any",
    root: "customFeedV3",
  },
  PostsByIds: {
    hash: "b210ea1d852cdc2c25d9bff2d9fa8a406e1a968f36392798812f336694ac27f4",
    kind: "query",
    auth: "any",
    root: "postsInfoByIds",
  },
} as const satisfies Record<string, GqlOperationDef>;

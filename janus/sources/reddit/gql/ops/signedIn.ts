import type { GqlOperationDef } from "../opTypes";

/**
 * The signed-in account's own reads (account, subscriptions, multireddits,
 * inbox, preferences), plus post flairs, which the same area maps (after
 * Hydra's api/gql/User.ts, Subreddits.ts, Multireddit.ts, Inbox.ts,
 * AccountSettings.ts and PostFlair.ts).
 *
 * A guest asking an identity query gets `identity: null` with no error, so
 * those ops treat a null root as "not signed in".
 */
export const SIGNED_IN_OPS = {
  GetAccount: {
    hash: "b5ad6715b375f0a4c5347979f1237364025b78028b90a8a618e9b1e8036b26ef",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
  },
  UserSubreddits: {
    hash: "333abc2dc448cbfa598f984225c4a05a69c70db0ed55d88a33a526d5403389ef",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
  },
  MyAuthoredMultireddits: {
    hash: "39752da7022860e18d1b899324d28ee4cd2571e07f8fa2049a6905d525e4f9b7",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
  },
  GetInboxNotificationFeedV2: {
    hash: "bfb3b015837f416e9ceb15d8c8082cd6bfc727124e8ac969eb25332c331ee614",
    kind: "query",
    auth: "user",
    root: "notificationInboxV2",
  },
  // The account's NSFW preferences (reads/signedIn.ts) and the diagnostics
  // capture. Like the inbox it has no onNullRoot here: the read turns a
  // null identity into "not signed in" itself.
  GetAccountPreferences: {
    hash: "dab05e88583988e98f4abbc9c93076fb7ae1babd0f641d6f9c03702ac6258425",
    kind: "query",
    auth: "user",
    root: "identity",
  },
  GetPostFlairSettings: {
    hash: "1a95d8e48fc3fef3fb1eb105254e148bdcd5ff9d0604751a0905f8b28b381cd3",
    kind: "query",
    auth: "any",
    root: "subredditInfoByName",
    onNullRoot: "empty",
  },
  GetPostFlairs: {
    hash: "06e921b63ee516eb478e1e298bc4d248ab07c26062bef08631a1acc967eaac0f",
    kind: "query",
    auth: "any",
    root: "subredditInfoById",
    onNullRoot: "empty",
  },
} as const satisfies Record<string, GqlOperationDef>;

import type { GqlOperationDef } from "../opTypes";

/**
 * Profiles and their tabs, plus the signed-in lists of saved, upvoted,
 * downvoted and hidden posts (after Hydra's api/gql/User.ts).
 */
export const USER_OPS = {
  // Redditor, UnavailableRedditor (suspended), DeletedRedditor, or null.
  UserProfile: {
    hash: "a05c628c5469c6b107c85988a8b1d0b79a2e7b6150ebd3a449c67e226e975ddc",
    kind: "query",
    auth: "any",
    root: "redditorInfoByName",
    onNullRoot: "empty",
  },
  // Asked only for a profile's t5 id, which UserProfile leaves out: the
  // cheapest of the app's queries that has it (Hydra's Multireddit.ts).
  GetProfilePostFlairTemplates: {
    hash: "2802ebddb0635b51e36e2b6e49002f184e78df0fd5c433105a0070859d71c239",
    kind: "query",
    auth: "any",
    root: "redditorInfoByName",
    onNullRoot: "not_found",
  },
  SubmittedPostsFeedSdui: {
    hash: "d973adb1955e30c12e200bd2dbe843172276aebbae0ff1a8dda76f0ad19a0605",
    kind: "query",
    auth: "any",
    root: "profileFeed",
  },
  SubmittedComments: {
    hash: "e1b37f521fb40af2120946b70e7fbf6a3d924db2abaf28ff2164d4cfacca28db",
    kind: "query",
    auth: "any",
    root: "redditorInfoByName",
    onNullRoot: "not_found",
  },
  SavedPostsFeedSdui: {
    hash: "929e762251408c04a8734d2ba51128c733dbabad9b8bbb313f919e2fd3ae54ce",
    kind: "query",
    auth: "user",
    root: "savedV3",
    backup: "SavedPostsFeedSduiAmqx",
  },
  SavedPostsFeedSduiAmqx: {
    hash: "41cf97311e5eb78e500d8f180b39b20c17a8274abedf98d4a972d63f83a199fd",
    kind: "query",
    auth: "user",
    root: "savedV3",
    operationName: "SavedPostsFeedSdui",
  },
  // A guest gets `identity: null` with no error at all.
  SavedComments: {
    hash: "f59debcda8c989bcd661947fb7cb311559d1d9df8329ef000dc31817a399de81",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
  },
  UpvotedPosts: {
    hash: "4997de5649516763ab57f3f70eeba4c7638978c8613fc81c3212b1b5dbd0497e",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
    backup: "UpvotedPostsAmqx",
  },
  UpvotedPostsAmqx: {
    hash: "2576b683a14896be80b6b3b0465a55b7a94ada8f062564d2bdc1e38975bb5837",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
    operationName: "UpvotedPosts",
  },
  DownvotedPosts: {
    hash: "8e0d27e0f698b8718928bc8ebb0c5b5690b51bceb862db7ce4c7da6c4deef0f5",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
  },
  HiddenPosts: {
    hash: "7548e75ad724b6888e7901b3a757d5111008c02624af20b0141b40fdca6276d2",
    kind: "query",
    auth: "user",
    root: "identity",
    onNullRoot: "not_authenticated",
  },
} as const satisfies Record<string, GqlOperationDef>;

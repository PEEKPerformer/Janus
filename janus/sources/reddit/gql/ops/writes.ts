import type { GqlOperationDef } from "../opTypes";

/**
 * Every write the app API can make for Janus (after Hydra's api/gql/Vote.ts,
 * Save.ts, UserContent.ts, Subreddits.ts, User.ts, SubmitPost.ts, Media.ts,
 * Inbox.ts, Multireddit.ts and SubredditAccess.ts, and Amqx/reddit-gql's
 * operations).
 *
 * All of them need a signed-in token: some answer a guest `ok: true` while
 * doing nothing (saves, subscriptions, blocks), so a guest must never send
 * them. Ops that create something are not idempotent, so a timeout never
 * resends them.
 */
export const WRITE_OPS = {
  UpdatePostVoteState: {
    hash: "2523ed203f983488aab97d84f12b46910008244b79a61073b419e33ff98cb7e5",
    kind: "mutation",
    auth: "user",
    root: "updatePostVoteState",
    idempotent: true,
  },
  UpdateCommentVoteState: {
    hash: "a353fb29741128e9346380c4706af0bf59fc5767608ea6848039c57ae0b08fec",
    kind: "mutation",
    auth: "user",
    root: "updateCommentVoteState",
    idempotent: true,
  },
  UpdatePostSaveState: {
    hash: "96dbe868ad5b00109ed72048a82290abb86f66ff653cde724458b6f7549918f8",
    kind: "mutation",
    auth: "user",
    root: "updatePostSaveState",
    idempotent: true,
  },
  UpdateCommentSaveState: {
    hash: "2d2a823e0b5053d39de7d319fd8ccf8b87ddf0ab3ad97cfd621d82f376fcf174",
    kind: "mutation",
    auth: "user",
    root: "updateCommentSaveState",
    idempotent: true,
  },
  // Amqx/reddit-gql's document: it returns the new comment (commentInfo).
  CreateComment: {
    hash: "838c2cdc36ee8c33281bdde4d3f80404ade78dc938a9c4e33b051e72991a4fdc",
    kind: "mutation",
    auth: "user",
    root: "createComment",
    idempotent: false,
    backup: "CreateCommentHydra",
  },
  // Hydra's document: same input, but only `ok` comes back.
  CreateCommentHydra: {
    hash: "2e8285b8591b0a4af3a8d1dec0194ca472837013fd444ad613c957fa5424c1ce",
    kind: "mutation",
    auth: "user",
    root: "createComment",
    idempotent: false,
    operationName: "CreateComment",
  },
  UpdateComment: {
    hash: "c43517a749d070bc2d19b123fbdb680de815f4b92c7720ccb9010c2eb0a4a4f8",
    kind: "mutation",
    auth: "user",
    root: "updateComment",
    idempotent: true,
  },
  UpdatePost: {
    hash: "57f90e3c6f02d0ee7c22d5128b8b9bd6584ee98417f9c47be485298259dd24ff",
    kind: "mutation",
    auth: "user",
    root: "updatePost",
    idempotent: true,
  },
  DeletePost: {
    hash: "4273f1b33ccd13e613cf7c56804f8b753b5364df9f17705a7924efc9c9917881",
    kind: "mutation",
    auth: "user",
    root: "deletePost",
    idempotent: true,
  },
  DeleteComment: {
    hash: "e9ffb38ef6f33293f6e6e4f8a444827023bd4e988a0c5ebda8c7c60033261467",
    kind: "mutation",
    auth: "user",
    root: "deleteComment",
    idempotent: true,
  },
  UpdateSubredditSubscriptions: {
    hash: "5de46969ea6ea4ba6ec17ad2f7174498982453f96b1b9cc1172b63c18f2a7f2f",
    kind: "mutation",
    auth: "user",
    root: "updateSubredditSubscriptions",
    idempotent: true,
  },
  // A profile is followed by its account, not by the profile's own t5 id.
  UpdateProfileFollowState: {
    hash: "5b5bcb2267013236e67b37c4a7341a157467777c2de5599bfed135ed8ea30eba",
    kind: "mutation",
    auth: "user",
    root: "updateProfileFollowState",
    idempotent: true,
  },
  UpdateRedditorBlockState: {
    hash: "86c22ca218ee5ea71e5b6304f6546482d568afcbd4cf194b0631b787ab87075c",
    kind: "mutation",
    auth: "user",
    root: "updateRedditorBlockState",
    idempotent: true,
  },
  CreateSubredditPost: {
    hash: "637a0679b68fc92f3372181ea344ce3ce29cd95bccd2e65f9cad8fb08ddafdd2",
    kind: "mutation",
    auth: "user",
    root: "createSubredditPost",
    idempotent: false,
  },
  BatchCreateMediaUploadLease: {
    hash: "f71516bedb1e72c437061c8e405259c86039f6347eb5d4e520586653416ca0c5",
    kind: "mutation",
    auth: "user",
    root: "batchCreateMediaUploadLease",
    idempotent: true,
  },
  ReadNotificationLoggedIn: {
    hash: "24b629a06ffa10ec063019055a89c02e3779649a21c46850911dd71498fc548d",
    kind: "mutation",
    auth: "user",
    root: "readNotificationLoggedIn",
    idempotent: true,
  },
  MarkInboxAsRead: {
    hash: "0f753ac3800283cf281af884e096c7d2bbb90894315e8b01eae65ac337dd93be",
    kind: "mutation",
    auth: "user",
    root: "markInboxAsRead",
    idempotent: true,
  },
  AddSubredditsToMultireddit: {
    hash: "3dbe9de6840b240e9e45480e384fdc52dd3ea633afd18b1984a8d3dc0381fb3e",
    kind: "mutation",
    auth: "user",
    root: "addSubredditsToMultireddit",
    idempotent: true,
  },
  // The two opt-ins answer under a field that isn't their name.
  UpdateOptInToQuarantinedSubreddit: {
    hash: "48f2a98b4df9e6ebb67451c25b35be3f6bd597391a1e13984e0c68680dbdf84a",
    kind: "mutation",
    auth: "user",
    root: "updateSubredditQuarantineOptInState",
    idempotent: true,
  },
  UpdateOptInToGatedSubreddit: {
    hash: "2f5d960d89de68ea1ce9fcac9cbacfd1161c78e990c8bf79668cf03555bd5678",
    kind: "mutation",
    auth: "user",
    root: "optInToGatedSubreddit",
    idempotent: true,
  },
  ReportPost: {
    hash: "a16926790a0d91ba97d1bcf25388d78674f4e1533c076609aa0c2861acc96721",
    kind: "mutation",
    auth: "user",
    root: "reportPost",
    idempotent: false,
  },
  ReportComment: {
    hash: "6b55eb68b0c8cb0d908cba2f9801d393003a41c347e98a4906c12d137532edf9",
    kind: "mutation",
    auth: "user",
    root: "reportComment",
    idempotent: false,
  },
  UpdatePostNsfwState: {
    hash: "cac3f3a414d8a03de1b030af74db9bb1fd691ce23dd9934ce9b8e4279a771b6e",
    kind: "mutation",
    auth: "user",
    root: "updatePostNsfwState",
    idempotent: true,
  },
} as const satisfies Record<string, GqlOperationDef>;

import type { GqlOperationDef } from "../opTypes";

/**
 * Comment threads and comments by id (after Hydra's api/gql/PostDetail.ts).
 * PostComments serves a thread's first page and every "load more".
 */
export const COMMENT_OPS = {
  PostComments: {
    hash: "8a25ae56c1d4813102f4eded0c427b99f46f6a63f77630e78767f27ef5186f1f",
    kind: "query",
    auth: "any",
    root: "postInfoById",
    onNullRoot: "not_found",
    backup: "PostCommentsAmqx",
  },
  // Amqx/reddit-gql's PostComments: identical shape, same variables.
  PostCommentsAmqx: {
    hash: "314f29c2494fd78c7844ef2c6b09acb4bef5b37ab50b4ddc01691d6d5c8433f8",
    kind: "query",
    auth: "any",
    root: "postInfoById",
    onNullRoot: "not_found",
    operationName: "PostComments",
  },
  LiveCommentsByIds: {
    hash: "f6ea957fbe5df4386492b6f153c90e8f0f3d2d3556e908e4e4eb9c5afdb1ffa1",
    kind: "query",
    auth: "any",
    root: "commentsByIds",
    backup: "LiveCommentsByIdsAmqx",
  },
  LiveCommentsByIdsAmqx: {
    hash: "51ab9f2e0eb87b6dac9aac02012ba7046049e516ec55ec442abfed0f19c6f311",
    kind: "query",
    auth: "any",
    root: "commentsByIds",
    operationName: "LiveCommentsByIds",
  },
} as const satisfies Record<string, GqlOperationDef>;

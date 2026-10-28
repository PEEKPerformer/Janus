import type { Vote } from "../../../../core/vote";
import type { GqlCtx } from "../context";
import { asFullname } from "../mappers/shared";

/**
 * Votes and saves through Reddit's app GraphQL (after Hydra's
 * api/gql/Vote.ts and Save.ts). Each is one mutation on a post or on a
 * comment, told apart by the fullname's prefix; anything that isn't a
 * comment is a post, the way the JSON route's ids read.
 *
 * Both go through ctx.mutate, which refuses before sending unless the token
 * is a signed-in one: a guest token answers a post save `ok: true` while
 * saving nothing.
 */

const isComment = (fullname: string) => fullname.startsWith("t1_");

/**
 * Set the account's vote on a post or a comment. Janus sends the vote it
 * wants rather than a toggle: Hydra's "the same vote again clears it" is the
 * UI's call.
 */
export async function gqlVote(
  ctx: GqlCtx,
  fullname: string,
  vote: Vote,
): Promise<void> {
  const voteState = vote > 0 ? "UP" : vote < 0 ? "DOWN" : "NONE";
  if (isComment(fullname))
    await ctx.mutate("UpdateCommentVoteState", {
      input: { commentId: fullname, voteState },
    });
  else
    await ctx.mutate("UpdatePostVoteState", {
      input: { postId: asFullname("t3_", fullname), voteState },
    });
}

/** Save or unsave a post or a comment. */
export async function gqlSave(
  ctx: GqlCtx,
  fullname: string,
  saved: boolean,
): Promise<void> {
  const saveState = saved ? "SAVED" : "NONE";
  if (isComment(fullname))
    await ctx.mutate("UpdateCommentSaveState", {
      input: { commentId: fullname, saveState },
    });
  else
    await ctx.mutate("UpdatePostSaveState", {
      input: { postId: asFullname("t3_", fullname), saveState },
    });
}

import type { AccountRef } from "../../../core/adapter";
import type { AuthorRef } from "../../../core/model";

/**
 * Did the signed-in account write this? By user id, not username: Lemmy
 * usernames are per-instance, so a remote bob@lemmy.ml must not get Edit /
 * Delete (and lose Report) because you're bob@lemmy.world. Author ids and the
 * account id are both minted by the fetching instance, so they compare
 * directly. Reddit has one global, case-insensitive namespace, so a username
 * match is also safe there.
 */
export function isOwnAuthor(
  author: Pick<AuthorRef, "id" | "username">,
  account: Pick<AccountRef, "id" | "username" | "source" | "isGuest"> | null,
): boolean {
  if (!account || account.isGuest) return false;
  if (author.id === account.id) return true;
  // Defensive: fixture/deleted authors and half-restored accounts can lack a
  // username — never let ownership checks crash the thread.
  const a = author.username?.toLowerCase();
  return (
    account.source === "reddit" && !!a && a === account.username?.toLowerCase()
  );
}

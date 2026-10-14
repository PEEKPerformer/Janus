/**
 * The outbox sends an action only as the account that queued it. With several
 * Reddit accounts (one active), an action queued as u/alice waits while the
 * app browses as u/bob — it never goes out as bob, and it never triggers a
 * session swap of its own.
 */
import {
  clearOutbox,
  drainOutbox,
  dropOutboxForAccount,
  enqueueComment,
  enqueueVote,
  listOutbox,
  outboxCountFor,
  outboxEntryHeld,
  setOutboxAccountResolver,
} from "../outbox";
import { outboxSubtitle } from "../../ui/planeCopy";
import type { AccountRef, SourceAdapter } from "../../core/adapter";
import { buildId } from "../../core/ids";
import { Vote } from "../../core/vote";

const user = (username: string, isGuest = false): AccountRef => ({
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: username,
  }),
  source: "reddit",
  instance: "www.reddit.com",
  username,
  isGuest,
});

const POST = "reddit:www.reddit.com:post:t3_abc";

function redditAs(account: AccountRef) {
  return {
    source: "reddit",
    instance: "www.reddit.com",
    account,
    vote: jest.fn(async () => {}),
    submitComment: jest.fn(async () => null),
  } as unknown as SourceAdapter & { vote: jest.Mock; submitComment: jest.Mock };
}

/** Queue as `who` — the shell's resolver reports the live account. */
function queueAs(who: AccountRef | null, fn: () => void) {
  setOutboxAccountResolver(() =>
    who ? { id: who.id, label: `u/${who.username}` } : null,
  );
  try {
    fn();
  } finally {
    setOutboxAccountResolver(null);
  }
}

beforeEach(() => clearOutbox());

describe("outbox × accounts", () => {
  it("stamps each queued action with the account that queued it", () => {
    queueAs(user("alice"), () => {
      enqueueVote(POST, Vote.Up);
      enqueueComment({
        postId: POST,
        parentId: POST,
        markdown: "hi",
        postTitle: "T",
      });
    });
    expect(listOutbox().map((e) => e.account)).toEqual([
      { id: user("alice").id, label: "u/alice" },
      { id: user("alice").id, label: "u/alice" },
    ]);
    expect(outboxCountFor(user("alice").id)).toBe(2);
  });

  it("holds actions for another Reddit account; sends them once it's active", async () => {
    queueAs(user("alice"), () => enqueueVote(POST, Vote.Up));
    const asBob = redditAs(user("bob"));
    expect(await drainOutbox(() => asBob)).toEqual({
      sent: 0,
      failed: 0,
      held: 1,
    });
    expect(asBob.vote).not.toHaveBeenCalled();
    const [entry] = listOutbox();
    expect(entry.status).toBe("queued"); // untouched: no attempt, no backoff
    expect(outboxEntryHeld(entry, [user("bob").id])).toBe(true);
    expect(outboxSubtitle(entry, Date.now(), true)).toBe(
      "Waiting for u/alice — sends after you switch to it",
    );

    // A manual "Send now" doesn't override the hold either.
    expect((await drainOutbox(() => asBob, "manual")).held).toBe(1);

    // Switched back to alice: it goes out as alice.
    const asAlice = redditAs(user("alice"));
    expect(await drainOutbox(() => asAlice)).toEqual({
      sent: 1,
      failed: 0,
      held: 0,
    });
    expect(asAlice.vote).toHaveBeenCalledWith(POST, Vote.Up);
    expect(listOutbox()).toHaveLength(0);
  });

  it("a signed-out (guest) adapter holds stamped actions", async () => {
    queueAs(user("alice"), () => enqueueVote(POST, Vote.Down));
    const guest = redditAs(user("guest", true));
    expect((await drainOutbox(() => guest)).held).toBe(1);
    expect(guest.vote).not.toHaveBeenCalled();
  });

  it("entries from before accounts were recorded send as whoever owns the target", async () => {
    queueAs(null, () => enqueueVote(POST, Vote.Up));
    expect(listOutbox()[0].account).toBeUndefined();
    const asBob = redditAs(user("bob"));
    expect((await drainOutbox(() => asBob)).sent).toBe(1);
  });

  it("removing an account drops only its queued actions", () => {
    queueAs(user("alice"), () => enqueueVote(POST, Vote.Up));
    queueAs(user("bob"), () =>
      enqueueVote("reddit:www.reddit.com:post:t3_other", Vote.Up),
    );
    expect(dropOutboxForAccount(user("alice").id)).toBe(1);
    expect(listOutbox().map((e) => e.account?.label)).toEqual(["u/bob"]);
  });
});

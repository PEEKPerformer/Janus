import { RedditAdapter } from "../reddit-adapter";
import type { RedditTransport } from "../transport";
import { NetworkError } from "../../../core/errors";
import type { AccountRef } from "../../../core/adapter";

/**
 * Offline cold start: /user/me/about can't be reached. restore() rethrows the
 * network error (AccountManager keeps the account) and restoreOffline signs
 * in from the stored identity with no I/O.
 */
describe("RedditAdapter offline restore", () => {
  const me: AccountRef = {
    id: "reddit:www.reddit.com:user:alice" as AccountRef["id"],
    source: "reddit",
    instance: "www.reddit.com",
    username: "alice",
    isGuest: false,
  };
  const secret = {
    source: "reddit" as const,
    sessionCookie: "c",
    modhash: "mh",
  };

  it("restore rethrows when Reddit is unreachable; restoreOffline signs in without I/O", async () => {
    const request = jest.fn(async () => {
      throw new NetworkError("Couldn't reach Reddit.");
    });
    const adapter = new RedditAdapter({
      transport: { request } as unknown as RedditTransport,
    });
    await expect(adapter.restore(secret)).rejects.toBeInstanceOf(NetworkError);
    request.mockClear();
    expect(adapter.restoreOffline(secret, me)).toEqual(me);
    expect(adapter.account.isGuest).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("never signs in a guest ref or another source's secret", () => {
    const adapter = new RedditAdapter({
      transport: {} as unknown as RedditTransport,
    });
    adapter.restoreOffline({ source: "lemmy", jwt: "j" }, me);
    expect(adapter.account.isGuest).toBe(true);
    adapter.restoreOffline(secret, { ...me, isGuest: true });
    expect(adapter.account.isGuest).toBe(true);
  });
});

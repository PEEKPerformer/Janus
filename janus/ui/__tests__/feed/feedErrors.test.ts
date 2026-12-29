import {
  errorWantsRedditSignIn,
  feedErrorCopy,
} from "../../screens/feed/feedErrors";
import { AggregateFeedError } from "../../feedFailures";
import { makeMockAdapter } from "../testUtils";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
} from "../../../core/errors";

const guestReddit = makeMockAdapter("reddit");
const signedInReddit = makeMockAdapter("reddit", {
  account: { ...guestReddit.account, isGuest: false },
} as any);
const lemmy = makeMockAdapter("lemmy");

describe("feedErrorCopy / errorWantsRedditSignIn", () => {
  it("a lone guest Reddit refusal asks for sign-in", () => {
    for (const e of [new ForbiddenError(), new NotAuthenticatedError()]) {
      expect(feedErrorCopy(e, guestReddit)).toEqual({
        title: "Reddit needs sign-in",
        detail:
          "Reddit refused the request without an account. Sign in to Reddit to load it.",
      });
      expect(errorWantsRedditSignIn(e, guestReddit)).toBe(true);
    }
  });

  it("not when Reddit said why: signing in won't open a private community", () => {
    const e = new ForbiddenError("private", {
      title: "Private community",
      detail: "Only its approved members can see r/x.",
    });
    expect(feedErrorCopy(e, guestReddit)).toEqual({});
    expect(errorWantsRedditSignIn(e, guestReddit)).toBe(false);
  });

  it("not for a signed-in Reddit, a Lemmy source, or no single source", () => {
    const e = new ForbiddenError();
    for (const single of [signedInReddit, lemmy, null]) {
      expect(feedErrorCopy(e, single)).toEqual({});
      expect(errorWantsRedditSignIn(e, single)).toBe(false);
    }
    expect(feedErrorCopy(new NetworkError("x"), guestReddit)).toEqual({});
  });

  it("an aggregate failure names each source; sign-in only for a guest Reddit block", () => {
    const blocked = new AggregateFeedError([
      {
        key: "r",
        source: "reddit",
        instance: "www.reddit.com",
        guest: true,
        error: new ForbiddenError(),
      },
      {
        key: "l",
        source: "lemmy",
        instance: "lemmy.world",
        guest: true,
        error: new NetworkError("Couldn't reach lemmy.world."),
      },
    ]);
    expect(feedErrorCopy(blocked, null)).toEqual({
      title: "Couldn't load your feed",
      detail:
        "Reddit blocked the request (sign in to Reddit to include it). lemmy.world couldn't be reached.",
    });
    expect(errorWantsRedditSignIn(blocked, null)).toBe(true);

    const down = new AggregateFeedError([
      {
        key: "l",
        source: "lemmy",
        instance: "lemmy.world",
        guest: true,
        error: new NetworkError("down"),
      },
    ]);
    expect(feedErrorCopy(down, null).title).toBe("Connection problem");
    expect(errorWantsRedditSignIn(down, guestReddit)).toBe(false);
  });
});

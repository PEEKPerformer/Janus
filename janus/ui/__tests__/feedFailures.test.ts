import {
  AggregateFeedError,
  describeAllFailed,
  describePartialFailures,
  failureSignature,
  isFeedConnectivityError,
  isGuestRedditBlock,
  rateLimitInfo,
  type SourceFailure,
} from "../feedFailures";
import {
  ForbiddenError,
  NetworkError,
  RateLimitError,
} from "../../core/errors";

const redditGuest403: SourceFailure = {
  key: "reddit:www.reddit.com",
  source: "reddit",
  instance: "www.reddit.com",
  guest: true,
  error: new ForbiddenError(),
};
const lemmyDown: SourceFailure = {
  key: "lemmy:lemmy.ml",
  source: "lemmy",
  instance: "lemmy.ml",
  guest: true,
  error: new NetworkError("Couldn't reach lemmy.ml."),
};

describe("feed failure copy", () => {
  it("partial: a guest's Reddit 403 reads as the expected sign-in block", () => {
    expect(isGuestRedditBlock(redditGuest403)).toBe(true);
    expect(describePartialFailures([redditGuest403], ["lemmy"])).toBe(
      "Reddit isn't loading (blocked without sign-in). Showing Lemmy only.",
    );
  });

  it("partial: an unreachable Lemmy instance names the instance", () => {
    expect(describePartialFailures([lemmyDown], ["reddit"])).toBe(
      "lemmy.ml isn't responding. Showing Reddit only.",
    );
    expect(describePartialFailures([lemmyDown], ["reddit", "lemmy"])).toBe(
      "lemmy.ml isn't responding. Showing the rest.",
    );
  });

  it("partial: a signed-in Reddit 403 is a block, not a sign-in prompt", () => {
    const f = { ...redditGuest403, guest: false };
    expect(isGuestRedditBlock(f)).toBe(false);
    expect(describePartialFailures([f], ["lemmy"])).toBe(
      "Reddit isn't loading (blocked). Showing Lemmy only.",
    );
  });

  it("all failed: lists each source with its own reason", () => {
    expect(describeAllFailed([redditGuest403, lemmyDown])).toEqual({
      title: "Couldn't load your feed",
      detail:
        "Reddit blocked the request (sign in to Reddit to include it). lemmy.ml couldn't be reached.",
    });
    const limited = { ...lemmyDown, error: new RateLimitError() };
    expect(describeAllFailed([limited]).detail).toBe(
      "lemmy.ml is rate-limiting requests.",
    );
  });

  it("all failed over the network → a connection problem (and counts as offline)", () => {
    const other = {
      ...lemmyDown,
      key: "lemmy:beehaw.org",
      instance: "beehaw.org",
    };
    expect(describeAllFailed([lemmyDown, other]).title).toBe(
      "Connection problem",
    );
    expect(
      isFeedConnectivityError(new AggregateFeedError([lemmyDown, other])),
    ).toBe(true);
    // A Reddit 403 next to a dead instance must NOT flip the app offline.
    expect(
      isFeedConnectivityError(
        new AggregateFeedError([redditGuest403, lemmyDown]),
      ),
    ).toBe(false);
  });

  it("signature is order-independent", () => {
    expect(failureSignature([lemmyDown, redditGuest403])).toBe(
      failureSignature([redditGuest403, lemmyDown]),
    );
  });
});

describe("rateLimitInfo", () => {
  const throttled = (instance: string, wait?: number): SourceFailure => ({
    key: `lemmy:${instance}`,
    source: "lemmy",
    instance,
    guest: true,
    error: new RateLimitError(wait),
  });

  it("a lone source's 429 carries its retry-after", () => {
    expect(rateLimitInfo(new RateLimitError(90))).toEqual({
      retryAfterSeconds: 90,
    });
    expect(rateLimitInfo(new NetworkError("x"))).toBeNull();
  });

  it("an aggregate is rate-limited only when EVERY source was; waits the longest", () => {
    expect(
      rateLimitInfo(
        new AggregateFeedError([
          throttled("lemmy.ml", 60),
          throttled("lemmy.world", 180),
        ]),
      ),
    ).toEqual({ retryAfterSeconds: 180 });
    expect(
      rateLimitInfo(new AggregateFeedError([throttled("a"), throttled("b")])),
    ).toEqual({ retryAfterSeconds: undefined });
    expect(
      rateLimitInfo(
        new AggregateFeedError([throttled("lemmy.ml", 60), lemmyDown]),
      ),
    ).toBeNull();
  });
});

import { writeErrorInfo, writeErrorMessage } from "../writeErrors";
import {
  InstanceMismatchError,
  SubmissionPendingError,
} from "../../core/adapter";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
  RateLimitError,
} from "../../core/errors";
import {
  GqlRejectedError,
  GqlSchemaError,
} from "../../sources/reddit/gql/errors";
import { redirected, refused } from "../../sources/reddit/routeMarks";

const lemmy = { source: "lemmy" as const, instance: "lemmy.ml" };

describe("writeErrorInfo (W15)", () => {
  it("turns raw Lemmy codes into plain language", () => {
    expect(
      writeErrorMessage(
        new NetworkError("Lemmy: rate_limit_error", 400),
        lemmy,
      ),
    ).toBe("Slow down — try again in a minute");
    expect(
      writeErrorMessage(
        new ForbiddenError("Lemmy: only_mods_can_post_in_community"),
        lemmy,
      ),
    ).toBe("Only moderators can post in this community");
    const unknown = writeErrorInfo(new NetworkError("Lemmy: weird_code", 400), {
      ...lemmy,
      action: "comment",
    });
    expect(unknown.message).toBe("Couldn't post your comment — try again");
    expect(unknown.message).not.toContain("weird_code");
  });

  it("asks you to sign in to the right instance", () => {
    const info = writeErrorInfo(new NotAuthenticatedError(), {
      ...lemmy,
      action: "reply",
    });
    expect(info).toMatchObject({
      kind: "auth",
      signIn: true,
      message: "Sign in to lemmy.ml to post your reply",
    });
  });

  it("maps rate limits, offline, too-large and wrong-account", () => {
    expect(writeErrorInfo(new RateLimitError()).kind).toBe("rateLimit");
    const offline = writeErrorInfo(new NetworkError("Couldn't reach x"));
    expect(offline).toMatchObject({ kind: "offline", retryable: true });
    expect(
      writeErrorMessage(new NetworkError("Image too large", 413), {
        ...lemmy,
        action: "upload",
      }),
    ).toBe("Image too large for lemmy.ml");
    expect(
      writeErrorInfo(new InstanceMismatchError("lemmy.world", "lemmy.ml")),
    ).toMatchObject({ kind: "wrongAccount", retryable: false });
  });

  it("passes Reddit's readable rejection text through", () => {
    expect(
      writeErrorMessage(
        new Error("Reddit rejected the post: that's too long (max: 300)"),
        { source: "reddit" },
      ),
    ).toBe("That's too long (max: 300)");
  });

  it("shows an app API rejection's reason, never the op's name", () => {
    const e = new GqlRejectedError(
      "CreateSubredditPost",
      "this is too long (max: 300)",
    );
    expect(e.message).toContain("CreateSubredditPost");
    const info = writeErrorInfo(e, { source: "reddit", action: "post" });
    expect(info).toMatchObject({
      message: "This is too long (max: 300)",
      kind: "other",
      retryable: false,
    });
    expect(info.message).not.toContain("CreateSubredditPost");
  });

  it("says Reddit refused an app API rejection without a reason", () => {
    // Not "That no longer exists": the thing may well be there.
    const info = writeErrorInfo(new GqlRejectedError("UpdatePost", undefined), {
      source: "reddit",
      action: "edit",
    });
    expect(info).toEqual({
      message: "Reddit refused that",
      kind: "other",
      retryable: false,
      signIn: false,
    });
    expect(info.message).not.toContain("UpdatePost");
    // Whitespace for a reason is no reason.
    expect(
      writeErrorMessage(new GqlRejectedError("UpdatePost", "  "), {
        source: "reddit",
      }),
    ).toBe("Reddit refused that");
    // A plain not-found still reads as gone.
    expect(writeErrorInfo(new NotFoundError("gone")).kind).toBe("notFound");
  });

  it("says it's a captcha Reddit wants, whichever class carries it", () => {
    const captcha = new ForbiddenError(
      "Reddit rejected the request: Reddit wants a captcha for it. Use reddit.com instead.",
    );
    for (const action of ["message", "comment", "post"] as const)
      expect(writeErrorInfo(captcha, { source: "reddit", action })).toEqual({
        message: "Reddit wants a captcha for it. Use reddit.com instead.",
        kind: "other",
        retryable: false,
        signIn: false,
      });
  });

  it("a new post, comment or message that got no answer may exist", () => {
    const timedOut = new NetworkError("Network request timed out");
    expect(
      writeErrorInfo(timedOut, { source: "reddit", action: "post" }),
    ).toMatchObject({
      message:
        "Reddit didn't answer — your post may be up. Check your profile before you post it again.",
      kind: "mayHaveSent",
      retryable: false,
    });
    expect(
      writeErrorInfo(new NetworkError("Bad gateway", 502), {
        ...lemmy,
        action: "message",
      }),
    ).toMatchObject({
      message:
        "lemmy.ml had a problem with it — your message may have been sent. Check the conversation before you send it again.",
      kind: "mayHaveSent",
    });
    // Sending these again changes nothing.
    for (const action of ["edit", "upload", "report", "delete"] as const)
      expect(writeErrorInfo(timedOut, { ...lemmy, action }).retryable).toBe(
        true,
      );
    // Never got through, or answered with a reason: it isn't there.
    expect(
      writeErrorInfo(new NetworkError("Network request failed"), {
        source: "reddit",
        action: "post",
      }).kind,
    ).toBe("offline");
    expect(
      writeErrorMessage(new NetworkError("Lemmy: couldnt_create_post", 500), {
        ...lemmy,
        action: "post",
      }),
    ).toBe("The instance couldn't create the post");
  });

  it("an answer it can't read may stand for a comment that posted", () => {
    const say = (e: Error) =>
      writeErrorInfo(e, { source: "reddit", action: "comment" }).kind;
    expect(say(new ParseError("a web page"))).toBe("mayHaveSent");
    expect(say(new GqlSchemaError("CreateComment", "not_json"))).toBe(
      "mayHaveSent",
    );
    // These never ran: it can be sent again.
    expect(say(redirected(new ParseError("a login wall")))).toBe("other");
    expect(
      say(refused(new GqlSchemaError("CreateComment", "bad_variables"))),
    ).toBe("other");
  });

  it("never offers a retry for a pending (already-made) submission", () => {
    expect(writeErrorInfo(new SubmissionPendingError())).toMatchObject({
      kind: "pending",
      retryable: false,
    });
  });
});

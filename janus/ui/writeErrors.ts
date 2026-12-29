/**
 * writeErrors — one plain-language mapping for every failed WRITE (post,
 * comment, reply, edit, DM, report, image upload), shared by ComposeScreen,
 * CommentComposer hosts, the DM thread and the report sheet (W15). Raw Lemmy
 * codes (`rate_limit_error`, `only_mods_can_post_in_community`, …) never reach
 * the user; Reddit's own error text is already readable, so it passes through.
 *
 *   const info = writeErrorInfo(e, { source: "lemmy", instance: "lemmy.ml", action: "comment" });
 *   info.message   // "Slow down — try again in a minute"
 *   info.kind      // "rateLimit"
 *   info.retryable // whether a Retry button makes sense
 *   info.signIn    // true → offer "Sign in" (requestLogin(source, instance))
 *
 * `writeErrorMessage(e, ctx)` is the string-only shorthand.
 */
import { InstanceMismatchError, SubmissionPendingError } from "../core/adapter";
import { sendMayHaveLanded, serverFailedAfterSend } from "../app/outbox";
import { JanusError, isConnectivityError } from "../core/errors";
import { sourceName, type SourceKind } from "../core/ids";
import { GqlRejectedError } from "../sources/reddit/gql/errors";

export type WriteAction =
  | "post"
  | "comment"
  | "reply"
  | "edit"
  | "message"
  | "report"
  | "upload"
  | "delete";

export interface WriteErrorContext {
  source?: SourceKind;
  instance?: string;
  action?: WriteAction;
}

export type WriteErrorKind =
  | "auth"
  | "rateLimit"
  | "offline"
  | "tooLarge"
  | "forbidden"
  | "locked"
  | "banned"
  | "wrongAccount"
  | "pending"
  /** It went out and nothing came back: it may exist. Never resend blindly. */
  | "mayHaveSent"
  | "notFound"
  | "other";

export interface WriteErrorInfo {
  message: string;
  kind: WriteErrorKind;
  /** A Retry button makes sense (the same request may succeed). */
  retryable: boolean;
  /** Offer "Sign in" (requestLogin(source, instance)). */
  signIn: boolean;
}

const VERB: Record<WriteAction, string> = {
  post: "post",
  comment: "post your comment",
  reply: "post your reply",
  edit: "save your edit",
  message: "send your message",
  report: "send the report",
  upload: "upload the image",
  delete: "delete it",
};

/**
 * Writes that make something new, so sending one twice makes two. When the
 * answer is lost, these say it may be there and where to look; the others
 * (an edit, a report, an upload) are harmless to send again.
 */
const MAY_HAVE_SENT: Partial<Record<WriteAction, string>> = {
  post: "your post may be up. Check your profile before you post it again.",
  comment:
    "your comment may have posted. Check the thread before you send it again.",
  reply:
    "your reply may have posted. Check the thread before you send it again.",
  message:
    "your message may have been sent. Check the conversation before you send it again.",
};

/**
 * Known Lemmy API error codes → copy. Codes arrive as `Lemmy: <code>` in the
 * thrown message (see sources/lemmy/index.ts realFetchJson).
 */
const LEMMY_CODES: Record<string, { message: string; kind: WriteErrorKind }> = {
  rate_limit_error: {
    message: "Slow down — try again in a minute",
    kind: "rateLimit",
  },
  only_mods_can_post_in_community: {
    message: "Only moderators can post in this community",
    kind: "forbidden",
  },
  locked: { message: "This thread is locked", kind: "locked" },
  post_locked: { message: "This thread is locked", kind: "locked" },
  comment_locked: { message: "This thread is locked", kind: "locked" },
  banned_from_community: {
    message: "You're banned from this community",
    kind: "banned",
  },
  site_ban: {
    message: "Your account is banned on this instance",
    kind: "banned",
  },
  person_is_banned_from_site: {
    message: "Your account is banned on this instance",
    kind: "banned",
  },
  deleted: { message: "That's been deleted", kind: "notFound" },
  couldnt_find_post: {
    message: "That post no longer exists",
    kind: "notFound",
  },
  couldnt_find_comment: {
    message: "That comment no longer exists",
    kind: "notFound",
  },
  couldnt_create_comment: {
    message: "The instance couldn't save your comment",
    kind: "other",
  },
  couldnt_create_post: {
    message: "The instance couldn't create the post",
    kind: "other",
  },
  invalid_post_title: {
    message: "That title isn't allowed — try a different one",
    kind: "other",
  },
  invalid_url: { message: "That link isn't a valid URL", kind: "other" },
  invalid_body_field: { message: "The text is too long", kind: "other" },
  title_too_long: { message: "The title is too long", kind: "other" },
  report_reason_required: {
    message: "Choose a reason for the report",
    kind: "other",
  },
  report_too_long: { message: "The report reason is too long", kind: "other" },
  no_post_edit_allowed: {
    message: "You can't edit this post",
    kind: "forbidden",
  },
  no_comment_edit_allowed: {
    message: "You can't edit this comment",
    kind: "forbidden",
  },
  not_logged_in: { message: "", kind: "auth" },
  incorrect_login: { message: "", kind: "auth" },
  couldnt_create_private_message: {
    message: "The instance couldn't send the message",
    kind: "other",
  },
  private_messages_disabled: {
    message: "They don't accept private messages",
    kind: "forbidden",
  },
  person_is_blocked: {
    message: "You can't message someone who blocked you",
    kind: "forbidden",
  },
  community_is_blocked: {
    message: "You've blocked this community",
    kind: "forbidden",
  },
  too_large: { message: "", kind: "tooLarge" },
};

function lemmyCode(message: string): string | undefined {
  const m = /Lemmy:\s*([a-z_]+)/i.exec(message);
  if (m) return m[1].toLowerCase();
  return /^[a-z]+(_[a-z]+)+$/.test(message.trim()) ? message.trim() : undefined;
}

function where(ctx: WriteErrorContext): string {
  if (ctx.source === "reddit" || ctx.source === "hn")
    return sourceName(ctx.source);
  return ctx.instance ?? "this instance";
}

export function writeErrorInfo(
  e: unknown,
  ctx: WriteErrorContext = {},
): WriteErrorInfo {
  const action = ctx.action ?? "post";
  const signInMsg = `Sign in to ${where(ctx)} to ${VERB[action]}`;
  const generic = `Couldn't ${VERB[action]} — try again`;

  if (e instanceof SubmissionPendingError)
    return {
      message: e.message,
      kind: "pending",
      retryable: false,
      signIn: false,
    };
  if (e instanceof InstanceMismatchError)
    return {
      message: `That's on ${e.actual} — sign in there to ${VERB[action]}`,
      kind: "wrongAccount",
      retryable: false,
      signIn: true,
    };
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const code = msg ? lemmyCode(msg) : undefined;
  // Before "offline": a timeout has no status either, but the request went
  // out. A server error that names its reason did answer, and is below.
  const maybe = ctx.action && MAY_HAVE_SENT[ctx.action];
  const unanswered = sendMayHaveLanded(e);
  if (
    maybe &&
    (unanswered || (serverFailedAfterSend(e) && !(code && LEMMY_CODES[code])))
  )
    return {
      message: `${where(ctx)} ${unanswered ? "didn't answer" : "had a problem with it"} — ${maybe}`,
      kind: "mayHaveSent",
      retryable: false,
      signIn: false,
    };
  if (isConnectivityError(e))
    return {
      message: `You're offline — couldn't ${VERB[action]}`,
      kind: "offline",
      retryable: true,
      signIn: false,
    };

  const status =
    e && typeof e === "object" && "status" in e
      ? (e as { status?: number }).status
      : undefined;

  if (status === 413 || /too large|payload too large|\b413\b/i.test(msg))
    return {
      message: `Image too large for ${where(ctx)}`,
      kind: "tooLarge",
      retryable: false,
      signIn: false,
    };

  if (e instanceof JanusError) {
    switch (e.code) {
      case "NOT_AUTHENTICATED":
        return {
          message: signInMsg,
          kind: "auth",
          retryable: false,
          signIn: true,
        };
      case "RATE_LIMITED":
        return {
          message: "Slow down — try again in a minute",
          kind: "rateLimit",
          retryable: true,
          signIn: false,
        };
      default:
        break;
    }
  }

  if (code && LEMMY_CODES[code]) {
    const hit = LEMMY_CODES[code];
    if (hit.kind === "auth")
      return {
        message: signInMsg,
        kind: "auth",
        retryable: false,
        signIn: true,
      };
    if (hit.kind === "tooLarge")
      return {
        message: `Image too large for ${where(ctx)}`,
        kind: "tooLarge",
        retryable: false,
        signIn: false,
      };
    return {
      message: hit.message,
      kind: hit.kind,
      retryable: hit.kind === "rateLimit" || hit.kind === "other",
      signIn: false,
    };
  }

  // Reddit's rejection text ("Reddit rejected the post: that's too long") is
  // already human; strip our prefix and pass it through. An app API
  // rejection carries Reddit's words on their own (redditReason), so the
  // op's name in its message never reaches the user.
  const reason =
    redditReason(e) ?? /^Reddit rejected the \w+:\s*(.+)$/i.exec(msg)?.[1];
  if (reason?.trim()) {
    const text = reason.trim();
    return {
      message: text.charAt(0).toUpperCase() + text.slice(1),
      kind: "other",
      retryable: false,
      signIn: false,
    };
  }
  // Without its words, an app API rejection is a refusal. It is a
  // NotFoundError by class, but what was refused may well still be there.
  if (e instanceof GqlRejectedError)
    return {
      message: "Reddit refused that",
      kind: "other",
      retryable: false,
      signIn: false,
    };

  if (e instanceof JanusError && e.code === "FORBIDDEN")
    return {
      // With advice, it's in words meant to be read.
      message: e.advice ? e.message : `${where(ctx)} didn't allow that`,
      kind: "forbidden",
      retryable: false,
      signIn: false,
    };
  if (e instanceof JanusError && e.code === "NOT_FOUND")
    return {
      // With advice, it's the server that doesn't have the feature.
      message: e.advice
        ? e.message
        : "That no longer exists — it may have been deleted",
      kind: "notFound",
      retryable: false,
      signIn: false,
    };

  // Anything else (including an unrecognised raw code, which reads worse than
  // a generic line) gets the generic, retryable message.
  return { message: generic, kind: "other", retryable: true, signIn: false };
}

/** A vote that was refused: why, when the site gave a reason to read out. */
export const voteFailedMessage = (e: unknown): string =>
  e instanceof JanusError && e.code === "FORBIDDEN" && e.advice
    ? e.message
    : "Couldn't vote — try again";

/** Reddit's own reason, as an app API rejection (gql/errors.ts) carries it. */
function redditReason(e: unknown): string | undefined {
  const r =
    e && typeof e === "object" && "redditReason" in e
      ? (e as { redditReason?: unknown }).redditReason
      : undefined;
  return typeof r === "string" ? r : undefined;
}

export function writeErrorMessage(
  e: unknown,
  ctx: WriteErrorContext = {},
): string {
  return writeErrorInfo(e, ctx).message;
}

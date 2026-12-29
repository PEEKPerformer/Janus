/**
 * What Reddit says about a community it won't show: private, banned, for
 * Premium members, waiting on an age check, or behind a warning.
 *
 * Every route has its own spelling of it (JSON a `reason` beside a 403 or
 * 404, the app API a `forbiddenReason`), and it's the same answer on all of
 * them. So these are final answers: the runner doesn't try another host, and
 * nothing counts against the one that gave it. Each says so in words the
 * error screen can show, since "Reddit refused the request, try again in a
 * moment" is wrong for all of them.
 */

import {
  ForbiddenError,
  GatedContentError,
  NotFoundError,
  type JanusError,
} from "../../core/errors";
import { finalAnswer } from "./routeMarks";

export type Denial = "private" | "banned" | "premium" | "age" | "unavailable";

/** The error for a community `name` that Reddit won't show this account. */
export function communityDenied(why: Denial, name?: string): JanusError {
  const it = name ? `r/${name}` : "this community";
  switch (why) {
    case "banned":
      return finalAnswer(
        new NotFoundError("This community is banned.", {
          title: "Banned community",
          detail: `Reddit banned ${it}, so its posts are gone.`,
        }),
      );
    case "private":
      return finalAnswer(
        new ForbiddenError("This community is private.", {
          title: "Private community",
          detail: `Only its approved members can see ${it}.`,
        }),
      );
    case "premium":
      return finalAnswer(
        new ForbiddenError("This community is for Reddit Premium members.", {
          title: "Premium community",
          detail: `Only Reddit Premium members can see ${it}.`,
        }),
      );
    case "age":
      return finalAnswer(
        new ForbiddenError("Reddit hasn't verified this account's age.", {
          title: "Reddit wants to check your age",
          detail: `It shows ${it} only to accounts with a verified age. Verify yours on reddit.com, then try again.`,
          link: {
            label: "Open reddit.com",
            url: `https://www.reddit.com/${name ? `r/${name}/` : ""}`,
          },
        }),
      );
    default:
      return finalAnswer(
        new ForbiddenError("Reddit won't show this community.", {
          title: "Community unavailable",
          detail: `Reddit won't show ${it} to this account.`,
        }),
      );
  }
}

const JSON_REASON: Record<string, Denial> = {
  private: "private",
  banned: "banned",
  gold_only: "premium",
  gold_restricted: "premium",
};

/**
 * What a JSON body with no listing in it says about the community, or
 * undefined when it says nothing (a plain refusal, which is the host's).
 * Quarantined and gated ones carry their warning, for the opt-in screen.
 */
export function jsonAccessError(
  body: any,
  name?: string,
): JanusError | undefined {
  if (!body || typeof body !== "object" || body.data?.children)
    return undefined;
  const denial =
    typeof body.reason === "string" ? JSON_REASON[body.reason] : undefined;
  if (denial) return communityDenied(denial, name);
  const quarantined =
    body.reason === "quarantined" || !!body.quarantine_message;
  const warning = body.quarantine_message ?? body.interstitial_warning_message;
  if (!quarantined && !warning) return undefined;
  return finalAnswer(
    new GatedContentError({
      communityName: name,
      warning: typeof warning === "string" && warning ? warning : undefined,
      optInKind: quarantined ? "quarantine" : "gated",
    }),
  );
}

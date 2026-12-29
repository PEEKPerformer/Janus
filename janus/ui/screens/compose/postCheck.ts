import type { SubmitKind } from "../../../core/adapter";
import type { PostRequirements } from "../../../core/model";
import type { WriteLimits } from "../../../core/capabilities";
import { isHttpUrl } from "../../links";
import type { ComposeImage } from "./imageList";

/**
 * What still stands between a new post and Reddit or Lemmy, said before it's
 * sent. Pure, so every rule is a test.
 */

/** Something shaped like "example.com/page": a host with a dot, no spaces. */
const BARE_HOST = /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i;

/**
 * The web address someone typed, or undefined when it isn't one. "https://"
 * may be left out, as in any browser.
 */
export function webAddress(typed: string): string | undefined {
  const s = typed.trim();
  if (isHttpUrl(s)) return s;
  return BARE_HOST.test(s) ? `https://${s}` : undefined;
}

export interface PostFacts {
  /** "r/pics", or undefined while nothing's chosen. */
  community?: string;
  kind: SubmitKind;
  title: string;
  /** The text as it goes out (Lemmy: with the extra images at its end). */
  body: string;
  link: string;
  images: readonly ComposeImage[];
  /** The most images this post may have. */
  maxImages: number;
  /** An image is still going up into the text. */
  bodyBusy: boolean;
  limits?: WriteLimits;
  asks?: PostRequirements;
  flair: { id?: string; count: number };
}

export interface PostProblem {
  message: string;
  /** Where to fix it. */
  about: "community" | "title" | "link" | "images" | "body" | "flair";
  /**
   * The form isn't finished, so Post is off and the message sits beside it.
   * Otherwise Post is on, and pressing it says what the community wants.
   */
  unfinished: boolean;
}

const plural = (n: number, one: string) =>
  n === 1 ? `1 ${one}` : `${n} ${one}s`;

/** Said of an edit too: its text can be waiting for an image just the same. */
export const BODY_BUSY = "Waiting for the image in your text to upload.";

/** The first thing to fix, or null when the post can go out. */
export function postProblem(f: PostFacts): PostProblem | null {
  const unfinished = (
    about: PostProblem["about"],
    message: string,
  ): PostProblem => ({ about, message, unfinished: true });
  const asked = (
    about: PostProblem["about"],
    message: string,
  ): PostProblem => ({ about, message, unfinished: false });
  const where = f.community ?? "This community";

  if (!f.community)
    return unfinished("community", "Choose a community to post to.");
  if (!f.title.trim()) return unfinished("title", "Add a title to post.");
  const longTitle = f.title.length - (f.limits?.title ?? Infinity);
  if (longTitle > 0)
    return unfinished(
      "title",
      `The title is ${plural(longTitle, "character")} too long.`,
    );
  if (f.kind === "link" && !webAddress(f.link))
    return unfinished(
      "link",
      f.link.trim()
        ? "That link isn't a web address."
        : "Add the link to post.",
    );
  if (f.kind === "image") {
    if (!f.images.length)
      return unfinished("images", "Choose an image to post.");
    const failed = f.images.filter((i) => i.status === "failed").length;
    if (failed)
      return unfinished(
        "images",
        `${plural(failed, "image")} didn't upload. Try again, or remove ${failed === 1 ? "it" : "them"}.`,
      );
    const pending = f.images.filter((i) => i.status !== "done").length;
    if (pending)
      return unfinished(
        "images",
        `Waiting for ${plural(pending, "image")} to upload.`,
      );
  }
  if (f.bodyBusy) return unfinished("body", BODY_BUSY);
  const longBody = f.body.length - (f.limits?.postBody ?? Infinity);
  if (longBody > 0)
    return unfinished(
      "body",
      `The text is ${plural(longBody, "character")} too long.`,
    );

  if (f.kind === "image" && f.images.length > f.maxImages)
    return asked(
      "images",
      f.maxImages === 1
        ? `${where} takes one image per post. Remove the others.`
        : `${where} takes up to ${f.maxImages} images. Remove ${f.images.length - f.maxImages}.`,
    );
  const asks = f.asks;
  if (!asks) return null;
  // Only when there's one to pick: some communities want a flair that only
  // their moderators can set.
  if (asks.flairRequired && !f.flair.id && f.flair.count > 0)
    return asked("flair", `${where} needs a flair on every post. Choose one.`);
  if (asks.body === "not_allowed" && f.body.trim())
    return asked(
      "body",
      `${where} doesn't allow text in posts. Remove it to post.`,
    );
  if (asks.body === "required" && f.kind === "self" && !f.body.trim())
    return asked("body", `${where} wants some text in a text post.`);
  if (
    f.kind === "image" &&
    f.images.length > 1 &&
    f.images.length < asks.minGalleryImages
  )
    return asked(
      "images",
      `${where} wants at least ${asks.minGalleryImages} images in a gallery.`,
    );
  return null;
}

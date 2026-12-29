import { parseId, type JanusId, type SourceKind } from "../core/ids";
import type { Post } from "../core/model";

export type AddressKind = "community" | "user";

/**
 * Federation-stable address for a community/user ("lemmy:community:
 * asklemmy@lemmy.ml"), from its instance-local id + the handle the source
 * gave us. Lemmy ids are numeric per fetching instance, so the same community
 * read through lemmy.world and lemmy.ml has two ids — but one address. Local
 * Lemmy handles are bare ("asklemmy"); the id's instance qualifies them.
 *
 * Lives in the app layer so non-UI code (the AI Lens auto-mute ledger) can key
 * people the same way the mute filter does; ui/postFilters re-exports it.
 */
export function federatedAddress(
  id: string,
  handle: string | undefined,
  kind: AddressKind,
): string | null {
  if (!handle) return null;
  let source: SourceKind;
  let instance: string;
  try {
    ({ source, instance } = parseId(id as JanusId));
  } catch {
    return null;
  }
  let h = handle
    .trim()
    .toLowerCase()
    .replace(/^[!@]/, "")
    .replace(/^\/?(r|u|c)\//, "");
  if (!h) return null;
  if (source === "lemmy" && !h.includes("@")) h = `${h}@${instance}`;
  return `${source}:${kind}:${h}`;
}

/**
 * What names a post whichever instance it was read through: a Lemmy post's
 * address (each instance has its own id for it), any other post's id. Keep
 * this, not the id, for what's true of every copy.
 */
export function postAddress(
  post: Pick<Post, "id" | "source" | "dedupKey">,
): string {
  return (post.source === "lemmy" && post.dedupKey) || post.id;
}

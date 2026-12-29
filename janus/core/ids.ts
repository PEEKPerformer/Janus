/**
 * JanusId — the universal, namespaced identifier for every entity in Janus.
 *
 * Reddit ids (t3_abc) and Lemmy ids (numeric) collide with each other, and Lemmy
 * ids collide ACROSS federated instances. So every id is namespaced as
 * `${source}:${instance}:${kind}:${nativeId}`, e.g.
 *   "reddit:www.reddit.com:post:t3_abc123"
 *   "lemmy:lemmy.world:community:42"
 *   "hn:news.ycombinator.com:post:51086611"
 *
 * IMPORTANT (federation): the JanusId is the *canonical* id, keyed on the local
 * instance you fetched from — it is what routing/display use. It is NOT a safe
 * cross-instance dedup key, because the same federated Lemmy object is reachable
 * under many instance-qualified ids. For dedup/merge, entities also carry a
 * separate `dedupKey` (the federation ap_id for Lemmy; identical to the native
 * fullname for Reddit, which has no federation). See model.ts.
 */

export type SourceKind = "reddit" | "lemmy" | "hn";

/**
 * The sources you can sign in to, and so vote, reply and post on. Hacker
 * News is read as a guest and nothing more, so whatever hangs off an account
 * (the login sheet, the composer, a feed's scope) deals in these alone.
 */
export type AccountSource = Exclude<SourceKind, "hn">;

/**
 * For code that has an entity rather than its adapter. With the adapter in
 * hand, ask its capabilities (`supportsAccounts` and the ones after it).
 */
export function isAccountSource(source: SourceKind): source is AccountSource {
  return source !== "hn";
}

/** "Reddit", "Lemmy", "Hacker News". */
export function sourceName(source: SourceKind): string {
  return source === "reddit"
    ? "Reddit"
    : source === "hn"
      ? "Hacker News"
      : "Lemmy";
}

/**
 * Where something is from, by name: a Lemmy thing by its instance, since
 * "Lemmy" could be any of them; the others are one site each.
 */
export function originName(e: {
  source: SourceKind;
  instance: string;
}): string {
  return e.source === "lemmy" ? e.instance : sourceName(e.source);
}

export type EntityKind =
  | "post"
  | "comment"
  | "community"
  | "user"
  | "message"
  | "multireddit";

/** Opaque branded string. Build/parse only through this module. */
export type JanusId = string & { readonly __brand: "JanusId" };

/**
 * The federation-stable dedup key. For Lemmy this is the object's `ap_id`
 * (e.g. "https://lemmy.ml/c/asklemmy"); for Reddit it is just the native
 * fullname (which is already globally unique within Reddit).
 */
export type DedupKey = string & { readonly __brand: "DedupKey" };

export interface IdParts {
  source: SourceKind;
  instance: string;
  kind: EntityKind;
  nativeId: string;
}

const SEP = ":";

export function buildId(parts: IdParts): JanusId {
  const { source, instance, kind, nativeId } = parts;
  return `${source}${SEP}${instance}${SEP}${kind}${SEP}${nativeId}` as JanusId;
}

export function parseId(id: JanusId): IdParts {
  const segments = id.split(SEP);
  if (segments.length < 4) {
    throw new Error(`Malformed JanusId: ${id}`);
  }
  const [source, instance, kind, ...rest] = segments;
  return {
    source: source as SourceKind,
    instance,
    kind: kind as EntityKind,
    // nativeId may itself contain ':' in edge cases — rejoin the tail.
    nativeId: rest.join(SEP),
  };
}

/**
 * What two ids share when they name the same community. A typed "r/askreddit"
 * is r/AskReddit, and on Reddit the name is the id, so the two can differ in
 * case alone. (Lemmy's native ids are numbers.)
 */
export function communityKey(id: string): string {
  return id.toLowerCase();
}

export function dedupKey(value: string): DedupKey {
  return value as DedupKey;
}

/** Convenience accessors that avoid a full parse at call sites. */
export function sourceOf(id: JanusId): SourceKind {
  return parseId(id).source;
}

export function instanceOf(id: JanusId): string {
  return parseId(id).instance;
}

/**
 * r/all, which Reddit took out of its app and its site in 2026. Old Reddit
 * still lists it, for signed-in accounts (after Hydra's api/OldReddit.ts).
 * Its HTML is read rather than its JSON, which Reddit blocks for some sorts
 * (new, rising), and only for the post ids: the posts themselves come from
 * the app API, like every other feed's there. Pure.
 */

const OLD = "https://old.reddit.com";

/** An old Reddit listing's address: `path` as JSON has it ("/r/all/top"). */
export function oldListingUrl(
  path: string,
  opts: { timeWindow?: string; after?: string } = {},
): string {
  const query = [
    opts.timeWindow && `t=${encodeURIComponent(opts.timeWindow)}`,
    // Old Reddit numbers its rows from `count`; without one it takes a
    // page 2 for page 1, "next" button included.
    opts.after && `count=25&after=${encodeURIComponent(opts.after)}`,
  ].filter(Boolean);
  return `${OLD}${path}/${query.length ? `?${query.join("&")}` : ""}`;
}

/**
 * The post ids on a listing page, in order, without ads, and whether
 * there's a page after it. A login page has neither.
 */
export function parseOldListing(html: string): {
  ids: string[];
  more: boolean;
} {
  const ids = [...html.matchAll(/<div class=" thing[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => !tag.includes('data-promoted="true"'))
    .map((tag) => /data-fullname="(t3_\w+)"/.exec(tag)?.[1])
    .filter((id): id is string => !!id);
  return {
    ids: [...new Set(ids)],
    more: /<span class="next-button"/.test(html),
  };
}

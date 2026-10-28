import type {
  Community,
  CommunityRule,
  RichText,
} from "../../../../core/model";
import {
  communityRoute,
  REDDIT_INSTANCE,
  REDDIT_SOURCE,
  richText,
  rid,
  rkey,
} from "../../mappers/shared";
import { htmlToMarkdown } from "../../shredditPage";
import { asFullname, gqlCount, gqlIcon } from "./shared";

/**
 * Communities and their rules from Reddit's app GraphQL, as the same
 * Community the JSON route builds (mappers/community.ts).
 *
 * One mapper serves every node that is a Subreddit: SubredditInfoByName,
 * both community searches and the Explore feed's recommendations. Each
 * sends a different subset of fields (the community picker has no title
 * and no subscription state, Explore has no NSFW flag or type), and a
 * missing one maps to what the JSON route means by "unknown" (after
 * Hydra's api/gql/Search.ts and SubredditDetails.ts).
 */

/** A styles URL without its signing query, as the JSON route keeps them. */
const unsigned = (url: unknown) =>
  typeof url === "string" ? url.split("?")[0] || undefined : undefined;

/**
 * Whether the viewer moderates the community. gql-fed only says so through
 * `modPermissions`, which has been null for every community a guest asked
 * about. A signed-in non-moderator was never probed, so a permissions object
 * that allows nothing doesn't count.
 */
function isModerator(perms: unknown): boolean {
  return (
    !!perms &&
    typeof perms === "object" &&
    Object.values(perms).some((v) => v === true)
  );
}

export function mapGqlCommunity(node: any): Community {
  const name: string = node?.name ?? "";
  const styles = node?.styles;
  return {
    id: rid("community", name),
    // The t5_ fullname, the JSON route's key.
    dedupKey: rkey(asFullname("t5_", String(node?.id ?? name))),
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    name,
    handle: `r/${name}`,
    title: node?.title || undefined,
    // The sidebar's markdown (gql has no HTML for it), else the short blurb
    // search results carry. The UI reads the markdown first.
    description: richText(
      node?.description?.markdown || node?.publicDescriptionText,
    ),
    icon: gqlIcon(styles),
    banner: unsigned(
      styles?.bannerBackgroundImage ||
        styles?.mobileBannerImage ||
        styles?.legacyBannerBackgroundImage,
    ),
    subscriberCount: gqlCount(node?.subscribersCount),
    subscription: node?.isSubscribed ? "subscribed" : "none",
    isNSFW: !!node?.isNsfw,
    isModerator: isModerator(node?.modPermissions),
    // A restricted community, where only approved users post. Not
    // `isPostingRestricted`: that one is about the viewer, and true for every
    // community a guest asks about.
    postingRestrictedToMods: node?.type === "RESTRICTED",
    permalinkRoute: communityRoute(name),
    ext: { source: "reddit" },
  };
}

/**
 * A community's rules. GetRules sends each rule's markdown and HTML;
 * GetSubredditRules, its stand-in, sends the HTML alone, so the text the UI
 * shows is rebuilt from it.
 *
 * The HTML is kept exactly as sent. Unlike the JSON route's escaped
 * `description_html`, it's real HTML, and richText() would decode it a
 * second time (turning an escaped `&lt;` in the text into a tag).
 */
export function mapGqlRules(
  rules: any[],
  source: "GetRules" | "GetSubredditRules",
): CommunityRule[] {
  return (Array.isArray(rules) ? rules : []).filter(Boolean).map((rule) => {
    const markdown: string | undefined =
      source === "GetRules" ? rule.content?.markdown || undefined : undefined;
    const html: string | undefined = rule.content?.html || undefined;
    const text = markdown ?? (html ? htmlToText(html) : undefined);
    const description: RichText = {};
    if (markdown) description.markdown = markdown;
    if (html) description.html = html;
    if (text) description.text = text;
    return {
      name: String(rule.name || rule.violationReason || "Rule"),
      description,
    };
  });
}

/**
 * A rule's HTML as the text the UI shows. The UI renders `RichText.text` as
 * Markdown, and the JSON route fills it with the author's Markdown, so
 * links, emphasis and lists are rebuilt (shredditPage's htmlToMarkdown)
 * rather than flattened to bare words.
 */
export function htmlToText(html: string): string {
  return htmlToMarkdown(html);
}

import type { SourceCapabilities } from "../../core/capabilities";

/**
 * Signed in, you can upvote and reply; that goes through the site's own pages
 * (./site.ts), since its API only reads. An account keeps nothing here: there
 * are no follows, saves or inbox, and submitting is left to the site, as is
 * editing what you wrote.
 *
 * A section has one order, the site's own. Comments come ranked the same way;
 * the whole thread arrives at once, so newest and oldest first are only a
 * matter of sorting it.
 */
export const HN_CAPABILITIES: SourceCapabilities = {
  sorts: {
    feed: [{ id: "hot", label: "Hot" }],
    comment: [
      { id: "top", label: "Top" },
      { id: "new", label: "New" },
      { id: "old", label: "Old" },
    ],
    search: [
      { id: "relevance", label: "Relevance" },
      // Relevance already leans on points; with a time span it's "top of".
      { id: "top", label: "Top", needsTimeWindow: true },
      { id: "new", label: "New" },
    ],
  },
  listingTypes: [{ id: "front", label: "Front page" }],
  topRequiresTimeWindow: false,
  supportsMultireddits: false,
  supportsCrossposts: "none",
  supportsAwards: false,
  supportsUserFlair: false,
  supportsPolls: false,
  supportsFederationResolve: false,
  supportsModeration: false,
  supportsPrivateMessages: false,
  supportsImageUpload: false,
  supportsRules: false,
  supportsWiki: false,
  markdownInput: "markdown",
  supportsAccounts: false,
  supportsVoting: true,
  // Nobody can downvote a post, and few a comment: it takes 500 karma.
  supportsDownvoting: false,
  supportsCommenting: true,
  supportsPosting: false,
  supportsEditing: false,
  repliesCloseAfterMs: 14 * 86_400_000,
};

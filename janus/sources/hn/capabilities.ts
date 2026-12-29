import type { SourceCapabilities } from "../../core/capabilities";

/**
 * Hacker News is read-only here: its API has no accounts, so there is nothing
 * to vote, reply or post with, and the UI leaves those controls out.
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
  supportsVoting: false,
  supportsCommenting: false,
  supportsPosting: false,
};

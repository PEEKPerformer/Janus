/**
 * The variables Reddit's app sends with each persisted query, copied from
 * Hydra's api/gql/*.ts so they match what the probes sent.
 *
 * gql-fed silently ignores a variable a document doesn't declare, so a
 * misspelled one fails quietly (the op just ignores it). Every bundle here
 * and every builder in the areas is snapshot-tested for that reason.
 */

/** PostsByIds (after Hydra's Posts.ts). */
export const POSTS_BY_IDS_VARIABLES = {
  includeAwards: true,
  includeSubredditInPosts: true,
  includePcpV2InPosts: true,
  includePostStats: true,
  includeDeletedPosts: true,
  includeCurrentUserAwards: false,
  includeStillMediaAltText: true,
  includeExtraStillResolutions: true,
  includeExtendedVideoAsset: false,
  includePlaybackMp4s: true,
  includeMuxedMp4s: true,
  includeDevvitData: true,
  includeCommunityStatus: true,
  includeIsModRemovedContentReadAllowed: true,
  includeVideoPlaybackInComments: false,
  includeUnavailablePostReason: true,
  commentId: "",
  includeCommentId: false,
  includePredictedRemovalReasons: true,
  includeSubredditBackgroundColor: true,
  includeOverlayData: true,
  includeCtaEnrichedPageTitle: true,
  includePlaCards: true,
  includePlaCardThumbnail: false,
  includeWebviewPrefetchField: true,
  includeAdBrowserDestinationField: true,
  includeCollectionsHeroCard: true,
  includeGalleryAdUrl: true,
  includeCtaMediaColor: true,
  includeFollowedForNotificationsStatus: true,
  includeRedditHandleInfo: true,
  includeVerificationStatus: true,
  skipModerationInfo: false,
  includeIsReceivingPostReplies: false,
  includeIsActiveComments: true,
  includeMediaSynthesis: true,
  skipRedditPlayPlaybackMp4s: true,
  includeLinkPreviewTitle: false,
  includeInterestTags: false,
  includePostTombstone: true,
  includeAutomatedFeedback: false,
};

/**
 * PostsByIds' flags for the other queries that return full posts (search,
 * upvoted), so their posts come back in the same shape. Only the flags those
 * documents declare (after Hydra's Posts.ts).
 */
export const POST_FRAGMENT_VARIABLES = Object.fromEntries(
  (
    [
      "includeSubredditInPosts",
      "includeAwards",
      "includePostStats",
      "includeCurrentUserAwards",
      "includeStillMediaAltText",
      "includeExtraStillResolutions",
      "includeExtendedVideoAsset",
      "includePlaybackMp4s",
      "includeMuxedMp4s",
      "includeDevvitData",
      "includeCommunityStatus",
      "includeIsModRemovedContentReadAllowed",
      "includeVideoPlaybackInComments",
      "includeSubredditBackgroundColor",
      "includeOverlayData",
      "includeCtaEnrichedPageTitle",
      "includePlaCards",
      "includePlaCardThumbnail",
      "includeWebviewPrefetchField",
      "includeAdBrowserDestinationField",
      "includeCollectionsHeroCard",
      "includeGalleryAdUrl",
      "includeCtaMediaColor",
      "includeFollowedForNotificationsStatus",
      "includePredictedRemovalReasons",
      "includeRedditHandleInfo",
      "includeVerificationStatus",
      "skipModerationInfo",
      "includeIsReceivingPostReplies",
      "includeIsActiveComments",
      "includeMediaSynthesis",
      "skipRedditPlayPlaybackMp4s",
      "includeLinkPreviewTitle",
    ] as const
  ).map((name) => [name, POSTS_BY_IDS_VARIABLES[name]]),
) as Record<string, boolean>;

/**
 * commentFragment's switches, shared by every query that returns comments
 * so they all come back in one shape (after Hydra's PostDetail.ts).
 */
export const COMMENT_FRAGMENT_VARIABLES = {
  includeAwards: false,
  includeCommentsHtmlField: false,
  includeIsGildable: false,
  includeModerationInfo: false,
  subredditUserPostEditingAllowed: false,
  includeExtendedVideoAsset: true,
  includePlaybackMp4s: true,
  includeMuxedMp4s: true,
  includeVideoPlaybackInComments: false,
  includeCommentViewStats: false,
  includePremiumAvatarTreatment: false,
  includeCommentFollowedForNotificationsStatus: false,
  includeCommentEntityHighlights: false,
  includeRedditHandleInfo: false,
  includeVerificationStatus: false,
};

/** PostComments, minus the app's 8-comment truncation (after Hydra's PostDetail.ts). */
export const POST_COMMENTS_VARIABLES = {
  ...COMMENT_FRAGMENT_VARIABLES,
  maxDepth: 10,
  count: 200,
  includeAdEligibility: false,
  isUserMod: false,
  skipPostInfoFragment: true,
  includeConsistencyToken: false,
  callerContext: { referrer: "FEED" },
};

/**
 * SubredditInfoByName (after Hydra's SubredditAccess.ts), without the
 * welcome page and Devvit data Janus doesn't show. `filterGated` makes a
 * gated sub come back as UnavailableSubreddit, which is what the opt-in
 * prompt needs. Amqx's document takes a subset of these.
 */
export const SUBREDDIT_INFO_VARIABLES = {
  loggedOutIsOptedIn: false,
  filterGated: true,
  includeRecapFields: false,
  includeWelcomePage: false,
  includeDevvitData: false,
  includeFeatureVariants: false,
  includeManualFeatureVariants: false,
  includeCommunityGuidanceChecklist: false,
};

/** GetAccount (after Hydra's User.ts). */
export const GET_ACCOUNT_VARIABLES = {
  includePremiumAvatarTreatment: false,
  includeBrandToolsStatus: false,
  includePostFlairTemplates: false,
  includeRedditHandleInfo: false,
  includeVerificationStatus: false,
  includeHumanVerificationActionNeeded: false,
};

/**
 * UserSubreddits' first (and in practice only) page: every list at once,
 * 5000 each (after Hydra's Subreddits.ts).
 */
export const USER_SUBREDDITS_VARIABLES = {
  fetchSubscribed: true,
  subscribedAfter: null,
  fetchFollowed: true,
  followedAfter: null,
  fetchModerated: true,
  moderatedAfter: null,
  limit: 5000,
  includeRedditHandleInfo: false,
  includeVerificationStatus: false,
};

/** GetAccountPreferences (after Hydra's AccountSettings.ts). */
export const ACCOUNT_PREFS_VARIABLES = {
  includePremium: false,
  includePreferencesState: false,
  includeAdsOffReddit: false,
};

/** What the app says it is in search requests. */
export const PRODUCT_SURFACE = "android";

/** A feed sort as gql-fed's enum: upper case (HOT, NEW, TOP, …). */
export function feedSort(sort?: string, fallback = "HOT"): string {
  return (sort || fallback).toUpperCase();
}

/** The time window, sent only with the sorts that take one. */
export function feedTime(sort?: string, tw?: string): string | undefined {
  const s = sort?.toLowerCase();
  return tw && (s === "top" || s === "controversial")
    ? tw.toUpperCase()
    : undefined;
}

/** Janus comment sorts → PostComments' `sortType`. */
export const COMMENT_SORT: Record<string, string> = {
  confidence: "CONFIDENCE",
  best: "CONFIDENCE",
  top: "TOP",
  new: "NEW",
  controversial: "CONTROVERSIAL",
  old: "OLD",
  qa: "QA",
  live: "LIVE",
};

const SEARCH_SORTS = ["RELEVANCE", "HOT", "TOP", "NEW", "COMMENTS"];

/** A search sort as SearchPosts' enum; anything unknown is RELEVANCE. */
export function searchSort(s?: string): string {
  const up = s?.toUpperCase();
  return up && SEARCH_SORTS.includes(up) ? up : "RELEVANCE";
}

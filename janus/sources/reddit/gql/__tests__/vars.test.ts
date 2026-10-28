import {
  ACCOUNT_PREFS_VARIABLES,
  COMMENT_FRAGMENT_VARIABLES,
  COMMENT_SORT,
  GET_ACCOUNT_VARIABLES,
  POSTS_BY_IDS_VARIABLES,
  POST_COMMENTS_VARIABLES,
  POST_FRAGMENT_VARIABLES,
  PRODUCT_SURFACE,
  SUBREDDIT_INFO_VARIABLES,
  USER_SUBREDDITS_VARIABLES,
  feedSort,
  feedTime,
  searchSort,
} from "../vars";

// gql-fed ignores a variable its document doesn't declare, so a typo here
// would fail silently. The expected objects are Hydra's literals
// (api/gql/*.ts), which are what the live probes sent.

describe("variable bundles", () => {
  it("PostsByIds (Hydra Posts.ts)", () => {
    expect(POSTS_BY_IDS_VARIABLES).toEqual({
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
    });
  });

  it("postFragment's flags (Hydra Posts.ts)", () => {
    expect(POST_FRAGMENT_VARIABLES).toEqual({
      includeSubredditInPosts: true,
      includeAwards: true,
      includePostStats: true,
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
      includePredictedRemovalReasons: true,
      includeRedditHandleInfo: true,
      includeVerificationStatus: true,
      skipModerationInfo: false,
      includeIsReceivingPostReplies: false,
      includeIsActiveComments: true,
      includeMediaSynthesis: true,
      skipRedditPlayPlaybackMp4s: true,
      includeLinkPreviewTitle: false,
    });
  });

  it("commentFragment's flags (Hydra PostDetail.ts)", () => {
    expect(COMMENT_FRAGMENT_VARIABLES).toEqual({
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
    });
  });

  it("PostComments (Hydra PostDetail.ts)", () => {
    expect(POST_COMMENTS_VARIABLES).toEqual({
      ...COMMENT_FRAGMENT_VARIABLES,
      maxDepth: 10,
      count: 200,
      includeAdEligibility: false,
      isUserMod: false,
      skipPostInfoFragment: true,
      includeConsistencyToken: false,
      callerContext: { referrer: "FEED" },
    });
    // PostComments refuses a request without this one (a live 400).
    expect(POST_COMMENTS_VARIABLES).toHaveProperty(
      "includePremiumAvatarTreatment",
      false,
    );
  });

  it("SubredditInfoByName (Hydra SubredditAccess.ts, minus welcome page and Devvit)", () => {
    expect(SUBREDDIT_INFO_VARIABLES).toEqual({
      loggedOutIsOptedIn: false,
      filterGated: true,
      includeRecapFields: false,
      includeWelcomePage: false,
      includeDevvitData: false,
      includeFeatureVariants: false,
      includeManualFeatureVariants: false,
      includeCommunityGuidanceChecklist: false,
    });
    // Amqx's backup document declares a subset of these.
    for (const k of [
      "filterGated",
      "includeDevvitData",
      "includeRecapFields",
      "includeWelcomePage",
    ])
      expect(SUBREDDIT_INFO_VARIABLES).toHaveProperty(k);
  });

  it("GetAccount (Hydra User.ts)", () => {
    expect(GET_ACCOUNT_VARIABLES).toEqual({
      includePremiumAvatarTreatment: false,
      includeBrandToolsStatus: false,
      includePostFlairTemplates: false,
      includeRedditHandleInfo: false,
      includeVerificationStatus: false,
      includeHumanVerificationActionNeeded: false,
    });
  });

  it("UserSubreddits' first page (Hydra Subreddits.ts)", () => {
    expect(USER_SUBREDDITS_VARIABLES).toEqual({
      fetchSubscribed: true,
      subscribedAfter: null,
      fetchFollowed: true,
      followedAfter: null,
      fetchModerated: true,
      moderatedAfter: null,
      limit: 5000,
      includeRedditHandleInfo: false,
      includeVerificationStatus: false,
    });
  });

  it("GetAccountPreferences (Hydra AccountSettings.ts)", () => {
    expect(ACCOUNT_PREFS_VARIABLES).toEqual({
      includePremium: false,
      includePreferencesState: false,
      includeAdsOffReddit: false,
    });
  });
});

describe("enum helpers", () => {
  it("upper-cases feed sorts, HOT by default", () => {
    expect(feedSort("top")).toBe("TOP");
    expect(feedSort("best")).toBe("BEST");
    expect(feedSort(undefined)).toBe("HOT");
    expect(feedSort(undefined, "NEW")).toBe("NEW");
  });

  it("sends a time window only with top and controversial", () => {
    expect(feedTime("top", "week")).toBe("WEEK");
    expect(feedTime("CONTROVERSIAL", "all")).toBe("ALL");
    expect(feedTime("hot", "week")).toBeUndefined();
    expect(feedTime("top", undefined)).toBeUndefined();
  });

  it("maps Janus comment sorts to PostComments' sortType", () => {
    expect(COMMENT_SORT).toEqual({
      confidence: "CONFIDENCE",
      best: "CONFIDENCE",
      top: "TOP",
      new: "NEW",
      controversial: "CONTROVERSIAL",
      old: "OLD",
      qa: "QA",
      live: "LIVE",
    });
  });

  it("maps search sorts, RELEVANCE for anything else", () => {
    expect(searchSort("relevance")).toBe("RELEVANCE");
    expect(searchSort("hot")).toBe("HOT");
    expect(searchSort("top")).toBe("TOP");
    expect(searchSort("new")).toBe("NEW");
    expect(searchSort("comments")).toBe("COMMENTS");
    expect(searchSort("rising")).toBe("RELEVANCE");
    expect(searchSort(undefined)).toBe("RELEVANCE");
    expect(PRODUCT_SURFACE).toBe("android");
  });
});

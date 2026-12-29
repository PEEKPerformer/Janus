import type { Post, Community, Multireddit } from "../core/model";
import type { JanusId, SourceKind } from "../core/ids";
import type { SettingsPageId } from "./settingsIndex";

export type RootStackParamList = {
  /** First-run onboarding (initial route while first-run is pending). */
  Onboarding: undefined;
  Feed: undefined;
  /**
   * One community's feed, pushed on top of whatever you were reading (X2) —
   * the FeedScreen component with a back chevron instead of the drawer, so
   * native swipe-back returns to the post/profile/search you came from.
   */
  Community: { community: Community };
  /**
   * `focusCommentId` opens the thread scrolled to that comment (inbox taps).
   * `embedded`: rendered inside another screen (the iPad split-view detail
   * pane) — no Back button, delete doesn't pop. `companions`: the same content
   * posted elsewhere (a repost-collapsed feed card), for "Other discussions".
   */
  Post: {
    post: Post;
    focusCommentId?: string;
    embedded?: boolean;
    companions?: Post[];
  };
  Profile: { userId: JanusId; source: SourceKind; handle: string };
  /**
   * `editPost` opens the screen in edit mode for that post (W33). `shared`
   * prefills a new post from something shared into Janus (a link → Link
   * post, text → body; janus/app/shareInto.ts).
   */
  Compose:
    | {
        presetCommunity?: Community;
        editPost?: Post;
        shared?: { url?: string; title?: string; text?: string };
      }
    | undefined;
  /**
   * Optional `community` scopes a post search to that community (in-community
   * search), `multireddit` to its communities; `query` pre-fills the field
   * (the drawer's "Search posts for …").
   */
  Search:
    | { community?: Community; multireddit?: Multireddit; query?: string }
    | undefined;
  Inbox: undefined;
  Messages: undefined;
  MessageThread: {
    correspondentId: JanusId;
    source: SourceKind;
    instance: string;
    handle: string;
  };
  Settings: undefined;
  /** A Settings sub-page; `groupId` selects the group for page "group". */
  /** `highlight`: a Settings search hit's row label — scrolled to + tinted. */
  SettingsPage: { page: SettingsPageId; groupId?: string; highlight?: string };
  Stats: undefined;
  /** Browsing history — every thread you've opened, searchable. */
  History: undefined;
  /** Read Later — local, account-free bookmark queue (both networks). */
  ReadLater: undefined;
  /** Saved searches ("watches") — list with "N new" badges. */
  Watches: undefined;
  /** Briefing — per-series megathread digest ("what did I miss?"). */
  Briefing: undefined;
  /**
   * Plane Mode — pack threads, comments and images for offline reading.
   * `startPack`: run the one-tap pack on arrival ("Pack for a flight").
   * `highlight`: a Settings search hit's row, as on SettingsPage.
   */
  PlaneMode: { startPack?: boolean; highlight?: string } | undefined;
  /**
   * AI Lens — on-device AI-writing detection (Open Pangram) setup.
   * `highlight`: a Settings search hit's row, as on SettingsPage.
   */
  AiLens: { highlight?: string } | undefined;
  /** One watch's current results, newest first, NEW-badged. */
  WatchResults: { id: string };
  /** `placeholders[i]` = a cached low-res copy of `images[i]`, shown until it decodes. */
  ImageViewer: {
    images: string[];
    index?: number;
    placeholders?: string[];
    /** What the text it's in calls each image; default "Image i of n". */
    labels?: string[];
    /** Each image's description, behind the ALT chip ("" = none). */
    alts?: string[];
    /** The poster's caption and outbound link per image ("" = none). */
    captions?: string[];
    links?: string[];
  };
  /**
   * TikTok-style media reel opened at `postId` (and its `mediaIndex`th slide).
   * Live over a feed when `sessionId` matches the registered reel session
   * (ui/reelSession.ts); otherwise over the `posts` snapshot.
   */
  Reel: {
    posts?: Post[];
    postId: string;
    mediaIndex?: number;
    sessionId?: string;
  };
  /** Same content across communities/networks — every side's discussion in one view. */
  MergedDiscussion: { posts: Post[] };
  /**
   * Community sidebar/about (works for subreddits + Lemmy communities).
   * `offerPosts`: opened away from the community's own feed (the drawer), so
   * the page offers a way to it.
   */
  CommunityAbout: { community: Community; offerPosts?: boolean };
  /** Community wiki page (Reddit only). Defaults to the wiki index. */
  Wiki: { community: Community; page?: string };
};

/**
 * Demo mode — fixture adapters piped into the real app.
 *
 * Activated by EXPO_PUBLIC_DEMO=1 at bundle time (see janus/entry.tsx). The
 * whole UI runs unchanged against invented content, which is what makes demo
 * screenshots both REAL (the genuine app rendering, not a mock) and
 * publishable (no one's private feed, no real usernames).
 *
 * `seedDemoState()` stages the stateful features the feed shows:
 *  - AI Lens verdict chips: marks the model "ready" (demo revision) and writes
 *    verdicts into the same MMKV cache `cachedVerdict` reads.
 *  - "+N new comments": records past thread visits with lower comment counts.
 * Everything else (source badges, pins, repost collapse) is plain fixture data.
 */

import { createMMKV } from "react-native-mmkv";

import type {
  SourceAdapter,
  AccountRef,
  AccountRestriction,
  FeedQuery,
  LoginChallenge,
  LoginInput,
  SecretBundle,
  SubmitPostInput,
  JanusFile,
  SearchKind,
  UserContentKind,
  VoteResult,
  ResolvedRemote,
  EditPostInput,
  ReportOptions,
  InboxView,
  UnreadCounts,
  UploadedImage,
} from "../../core/adapter";
import type {
  Post,
  Comment,
  Community,
  User,
  Notification,
  Conversation,
  DirectMessage,
  RichText,
  Route,
  MediaItem,
  AuthorRef,
  CommunityRule,
  PostFlairChoice,
  PostRequirements,
} from "../../core/model";
import { buildId, dedupKey, parseId, type JanusId } from "../../core/ids";
import { NetworkError } from "../../core/errors";
import { Vote } from "../../core/vote";
import { emptyPage, type Page, type PageRequest } from "../../core/pagination";
import { DemoInbox } from "./inbox";
import { REDDIT_CAPABILITIES } from "../reddit/capabilities";
import { LEMMY_CAPABILITIES } from "../lemmy/capabilities";
import { addRedditExtras } from "./redditExtras";
import { textKey } from "../../app/aiLens";
import { setAiLensPolicy } from "../../app/aiLensPolicy";
import { setPangramState } from "../../app/pangramModel";
import { MANIFEST } from "../../app/pangramGraphAsset";
import { FEED_FRESH_MS, setFeedReturnMs } from "../../app/feedCache";
import {
  flushThreadSeries,
  followSeries,
  initThreadSeries,
} from "../../app/threadSeries";
import {
  initThreadVisits,
  recordVisit,
  flushThreadVisits,
} from "../../app/threadVisits";
import { addThreadExtras } from "./threadExtras";

export { createDemoHnAdapter } from "./hn";

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Deterministic, copyright-free thumbnails. */
const pic = (seed: string, w = 600, h = 450) =>
  `https://picsum.photos/seed/${seed}/${w}/${h}`;

function text(markdown: string): RichText {
  return { markdown, text: markdown };
}

function route(source: "reddit" | "lemmy", instance: string): Route {
  return { source, instance, kind: "post", params: {} };
}

interface Fix {
  source: "reddit" | "lemmy";
  instance: string;
  native: string;
  title: string;
  community: string;
  author: string;
  ageMs: number;
  score: number;
  comments: number;
  body?: string;
  thumbSeed?: string;
  externalLink?: string;
  stickied?: boolean;
  /** Explicit media (GIFs/videos) instead of a picsum still. */
  media?: MediaItem[];
}

function demoPost(f: Fix): Post {
  const id = buildId({
    source: f.source,
    instance: f.instance,
    kind: "post",
    nativeId: f.native,
  });
  const communityId = buildId({
    source: f.source,
    instance: f.instance,
    kind: "community",
    nativeId: f.community,
  });
  const isReddit = f.source === "reddit";
  const media: MediaItem[] = f.media
    ? f.media
    : f.thumbSeed
      ? [
          {
            kind: "image" as const,
            url: pic(f.thumbSeed, 1200, 900),
            thumbnailUrl: pic(f.thumbSeed),
            width: 1200,
            height: 900,
            aspectRatio: 4 / 3,
            isNSFW: false,
          },
        ]
      : [];
  return {
    id,
    dedupKey: dedupKey(
      isReddit ? `t3_${f.native}` : `https://${f.instance}/post/${f.native}`,
    ),
    source: f.source,
    instance: f.instance,
    title: f.title,
    author: {
      id: buildId({
        source: f.source,
        instance: f.instance,
        kind: "user",
        nativeId: f.author,
      }),
      username: f.author,
      handle: isReddit ? `u/${f.author}` : f.author,
    },
    community: {
      id: communityId,
      name: f.community,
      handle: isReddit ? `r/${f.community}` : f.community,
    },
    createdAt: NOW - f.ageMs,
    score: f.score,
    scoreHidden: false,
    upvoteRatio: 0.9 + (f.comments % 10) / 100,
    userVote: Vote.None,
    commentCount: f.comments,
    saved: false,
    isNSFW: false,
    isSpoiler: false,
    isStickied: !!f.stickied,
    canModerate: false,
    isRemoved: false,
    interactionStatus: null,
    body: f.body ? text(f.body) : {},
    media,
    externalLink: f.externalLink,
    thumbnail: media[0],
    permalinkRoute: route(f.source, f.instance),
    ext: isReddit
      ? { source: "reddit" }
      : {
          source: "lemmy",
          apId: `https://${f.instance}/post/${f.native}`,
          local: true,
          featuredCommunity: !!f.stickied,
        },
  };
}

// The megathread body — long enough to be judge-able, and the text the demo
// human verdict is cached against.
const MEGATHREAD_BODY = [
  "Welcome to this week's world news megathread. Drop links and discussion",
  "below; please keep sources reputable and add context when you post a",
  "headline. Yesterday's biggest thread was the summit coverage, which is",
  "still developing this morning, so check the stickied comment for the",
  "running timeline before posting duplicates. Be kind to each other.",
].join(" ");

const JANUS_WIKI = "https://en.wikipedia.org/wiki/Janus";

/**
 * Animated demo media — every file is public domain or an openly licensed
 * (CC BY) open movie, credited in its post title, so demo screenshots of the
 * gallery and the Reel stay publishable. Posters are picsum stills.
 *  - Big Buck Bunny / Sintel: Blender Foundation open movies, CC BY 3.0
 *    (HLS: Mux's public test stream; mp4 clips: test-videos.co.uk).
 *  - JWST segment alignment, Antarctic iceberg: NASA, public domain
 *    (Wikimedia Commons).
 */
const DEMO_MEDIA = {
  bunnyHls: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
  bunnyMp4:
    "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4",
  sintelMp4:
    "https://test-videos.co.uk/vids/sintel/mp4/h264/360/Sintel_360_10s_1MB.mp4",
  jwstGif:
    "https://upload.wikimedia.org/wikipedia/commons/8/86/JWST_Segment_Alignment.gif",
  jwstGifSmall:
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/86/JWST_Segment_Alignment.gif/330px-JWST_Segment_Alignment.gif",
  icebergGif:
    "https://upload.wikimedia.org/wikipedia/commons/d/d0/Animation_of_Antarctica_iceberg_crash.gif",
};

/** A still of any shape, with whatever the poster said about it. */
const demoPicture = (
  seed: string,
  width: number,
  height: number,
  more: Partial<MediaItem> = {},
): MediaItem => ({
  kind: "image",
  url: pic(seed, width, height),
  thumbnailUrl: pic(seed, Math.round((width / height) * 240), 240),
  width,
  height,
  aspectRatio: width / height,
  isNSFW: false,
  ...more,
});

const demoVideo = (
  url: string,
  poster: string,
  opts: { hls?: boolean; gif?: boolean } = {},
): MediaItem => ({
  kind: "video",
  url,
  hlsUrl: opts.hls ? url : undefined,
  thumbnailUrl: pic(poster, 640, 360),
  width: 640,
  height: 360,
  aspectRatio: 16 / 9,
  isGif: opts.gif || undefined,
  isNSFW: false,
});

export const DEMO_REDDIT_POSTS: Post[] = [
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo2",
    title:
      "git commit -m 'just unify two social networks real quick' — 1,400 files changed",
    community: "ProgrammerHumor",
    author: "git_blame_me",
    ageMs: 1 * HOUR,
    score: 8_800,
    comments: 540,
    thumbSeed: "gitdiff",
  }),
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo1",
    title:
      "TIL the Roman god Janus had two faces — one to read Reddit, one to read Lemmy at the same time",
    community: "todayilearned",
    author: "two_faced_fan",
    ageMs: 38 * MIN,
    score: 41_200,
    comments: 1_800,
    thumbSeed: "janusbust",
    externalLink: JANUS_WIKI,
  }),
  // A spoiler's text waits for you to open it (Blur spoilers).
  {
    ...demoPost({
      source: "reddit",
      instance: "www.reddit.com",
      native: "demo30",
      title: "I finally finished Sintel and I need to talk about the ending",
      community: "blender",
      author: "two_faced_fan",
      ageMs: 100 * MIN,
      score: 640,
      comments: 71,
      body: "The dragon at the end is Scales, all grown up, and she doesn't recognise him until it's too late.",
    }),
    isSpoiler: true,
  },
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo3",
    title: "Went outside today. Both Reddit AND Lemmy demanded photo proof.",
    community: "outside",
    author: "touched_grass_once",
    ageMs: 2 * HOUR,
    score: 32_000,
    comments: 89,
    thumbSeed: "meadow",
  }),
  // Animated media for the gallery grid and the Reel (see DEMO_MEDIA).
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo4",
    title:
      "Big Buck Bunny still holds up as a test reel (CC BY 3.0, Blender Foundation)",
    community: "blender",
    author: "night_owl_dev",
    ageMs: 3 * HOUR,
    score: 5_400,
    comments: 120,
    media: [demoVideo(DEMO_MEDIA.bunnyHls, "bunnyhill", { hls: true })],
  }),
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo5",
    title:
      "JWST lining up its 18 mirror segments, one at a time (NASA, public domain)",
    community: "space",
    author: "curious_penguin",
    ageMs: 4 * HOUR,
    score: 12_300,
    comments: 310,
    media: [
      {
        kind: "image",
        url: DEMO_MEDIA.jwstGif,
        thumbnailUrl: DEMO_MEDIA.jwstGifSmall,
        width: 690,
        height: 388,
        aspectRatio: 690 / 388,
        isGif: true,
        isNSFW: false,
      },
    ],
  }),
  // A gallery whose captions carry the story, in mixed shapes.
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo40",
    title: "Four days on the coast path, in order",
    community: "hiking",
    author: "touched_grass_once",
    ageMs: 2.5 * HOUR,
    score: 6_700,
    comments: 152,
    media: [
      demoPicture("coastone", 1200, 1600, {
        caption: "Day 1. Fog until noon, then this.",
      }),
      demoPicture("coasttwo", 1600, 1200, {
        caption:
          "Day 2. The tide table was right and I was wrong, so this is the long way round: nine extra miles, two farm dogs, one very good sandwich and a stile that has clearly been waiting years for somebody to trust it.",
      }),
      demoPicture("coastthree", 1600, 900, {
        caption: "Day 3. The route, if you want it.",
        linkUrl: "https://en.wikipedia.org/wiki/South_West_Coast_Path",
      }),
      demoPicture("coastfour", 1200, 1600),
    ].map((m) => ({ ...m, kind: "gallery" as const })),
  }),
  // A video that lives elsewhere: its still, with a play button.
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo42",
    title: "Big Buck Bunny in 4K, straight from the Blender Foundation",
    community: "videos",
    author: "night_owl_dev",
    ageMs: 3.2 * HOUR,
    score: 9_900,
    comments: 204,
    thumbSeed: "bunnymeadow",
    externalLink: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  }),
  // Much taller than a screen: the shape of a long screenshot.
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo41",
    title: "The whole cliff face in one stitched photo",
    community: "geology",
    author: "curious_penguin",
    ageMs: 3.5 * HOUR,
    score: 3_100,
    comments: 77,
    media: [demoPicture("cliffface", 900, 4500)],
  }),
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo6",
    title: "Me when the CI goes green on the first try (Big Buck Bunny, CC BY)",
    community: "gifs",
    author: "git_blame_me",
    ageMs: 5 * HOUR,
    score: 2_100,
    comments: 45,
    media: [demoVideo(DEMO_MEDIA.bunnyMp4, "greenbuild", { gif: true })],
  }),
  // An embed: a still that leads to the video.
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo20",
    title: "Big Buck Bunny, the whole film (CC BY 3.0, Blender Foundation)",
    community: "blender",
    author: "openweb_enjoyer",
    ageMs: 6 * HOUR,
    score: 3_900,
    comments: 77,
    thumbSeed: "bunnyfilm",
    externalLink: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  }),
  // A link to another thread, which opens in Janus.
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo21",
    title: "u/git_blame_me explains how to unify two social networks",
    community: "bestof",
    author: "thread_regular",
    ageMs: 7 * HOUR,
    score: 1_450,
    comments: 32,
    externalLink: "https://www.reddit.com/r/ProgrammerHumor/comments/demo2/",
    media: [
      {
        kind: "link",
        url: "https://www.reddit.com/r/ProgrammerHumor/comments/demo2/",
        isNSFW: false,
      },
    ],
  }),
  // A gallery whose captions carry the post.
  demoPost({
    source: "reddit",
    instance: "www.reddit.com",
    native: "demo22",
    title: "Refinished my grandfather's desk. Progress in the captions.",
    community: "woodworking",
    author: "curious_penguin",
    ageMs: 8 * HOUR,
    score: 9_600,
    comments: 204,
    media: [
      { seed: "desk1", caption: "Before: forty years of coffee rings." },
      {
        seed: "desk2",
        caption: "Sanded to 220 grit. The finish I used is linked.",
        linkUrl: "https://en.wikipedia.org/wiki/Shellac",
      },
      { seed: "desk3", caption: "After three coats." },
    ].map(({ seed, ...said }) => ({
      kind: "gallery" as const,
      url: pic(seed, 1200, 900),
      thumbnailUrl: pic(seed),
      width: 1200,
      height: 900,
      aspectRatio: 4 / 3,
      isNSFW: false,
      ...said,
    })),
  }),
];

export const DEMO_LEMMY_POSTS: Post[] = [
  demoPost({
    source: "lemmy",
    instance: "lemmy.world",
    native: "9001",
    title: "World News Megathread — June 8th to 14th · daily discussion",
    community: "news",
    author: "daily_lurker",
    ageMs: 3 * DAY,
    score: 142,
    comments: 823,
    body: MEGATHREAD_BODY,
    thumbSeed: "globe",
    stickied: true,
  }),
  // Cross-network twin of the TIL link — same URL, so the feed's repost
  // collapse folds them into one card ("Also in 2 communities").
  demoPost({
    source: "lemmy",
    instance: "lemmy.world",
    native: "9002",
    title: "TIL the Roman god Janus had two faces (Reddit and Lemmy, clearly)",
    community: "technology",
    author: "openweb_enjoyer",
    ageMs: 52 * MIN,
    score: 1_900,
    comments: 211,
    thumbSeed: "janusbust",
    externalLink: JANUS_WIKI,
  }),
  // Tagged NSFW so the blur and the tag show; the picture is a landscape.
  {
    ...demoPost({
      source: "lemmy",
      instance: "lemmy.world",
      native: "9030",
      title: "Marked NSFW to show what the blur looks like. It's a hillside.",
      community: "photography",
      author: "openweb_enjoyer",
      ageMs: 55 * MIN,
      score: 58,
      comments: 9,
      thumbSeed: "hillside",
    }),
    isNSFW: true,
  },
  demoPost({
    source: "lemmy",
    instance: "lemmy.world",
    native: "9003",
    title:
      "What's one app feature you'll never give up once you've had it? I'll start: cross-posts folding into one card",
    community: "asklemmy",
    author: "curious_penguin",
    ageMs: 1 * HOUR,
    score: 642,
    comments: 1_300,
  }),
  // A spoiler post with pictures in its text, which stay covered until tapped.
  {
    ...demoPost({
      source: "lemmy",
      instance: "lemmy.world",
      native: "9050",
      title: "The last shot of Sintel, and the one it answers",
      community: "movies",
      author: "curious_penguin",
      ageMs: 9 * HOUR,
      score: 76,
      comments: 12,
      body: [
        "It ends the way it began. The opening:",
        "",
        `![The first shot](${pic("snowpass", 900, 500)})`,
        "",
        "And the last:",
        "",
        `![The last shot](${pic("dragonsky", 900, 500)})`,
      ].join("\n"),
    }),
    isSpoiler: true,
  },
  demoPost({
    source: "lemmy",
    instance: "lemmy.world",
    native: "9004",
    title:
      "Sintel is fifteen years old and still gorgeous (CC BY 3.0 open movie, Blender Foundation)",
    community: "movies",
    author: "markdown_maven",
    ageMs: 6 * HOUR,
    score: 388,
    comments: 64,
    media: [demoVideo(DEMO_MEDIA.sintelMp4, "dragonsky")],
  }),
  // Covered until you tap it, with alt text behind the cover.
  {
    ...demoPost({
      source: "lemmy",
      instance: "lemmy.world",
      native: "9040",
      title:
        "The view from the last hut (spoiler if you're walking it this week)",
      community: "hiking",
      author: "openweb_enjoyer",
      ageMs: 6.5 * HOUR,
      score: 264,
      comments: 31,
      media: [
        demoPicture("lasthut", 1200, 1600, {
          alt: "A valley at dawn, seen from a doorway high above it",
        }),
      ],
    }),
    isSpoiler: true,
  },
  // Lemmy sends a link's still with the link, not as a picture of its own.
  demoPost({
    source: "lemmy",
    instance: "lemmy.world",
    native: "9041",
    title: "Tears of Steel: the robots-in-Amsterdam one (Blender Foundation)",
    community: "movies",
    author: "markdown_maven",
    ageMs: 6.8 * HOUR,
    score: 173,
    comments: 22,
    externalLink: "https://www.youtube.com/watch?v=R6MlUcmOul8",
    media: [
      {
        kind: "link",
        url: "https://www.youtube.com/watch?v=R6MlUcmOul8",
        thumbnailUrl: pic("oudekerk", 1280, 720),
        isNSFW: false,
      },
    ],
  }),
  // An article, with what its page says it is.
  {
    ...demoPost({
      source: "lemmy",
      instance: "lemmy.world",
      native: "9042",
      title: "There's a squid with elbows, and hardly anyone has met one",
      community: "science",
      author: "curious_penguin",
      ageMs: 6.9 * HOUR,
      score: 211,
      comments: 17,
      externalLink: "https://en.wikipedia.org/wiki/Bigfin_squid",
      media: [
        {
          kind: "link",
          url: "https://en.wikipedia.org/wiki/Bigfin_squid",
          thumbnailUrl: pic("bigfin", 640, 480),
          isNSFW: false,
        },
      ],
    }),
    openGraph: {
      title: "Bigfin squid",
      description:
        "Bigfin squids are a group of rarely seen deep-sea squid with very long arms held at a bend.",
    },
  },
  demoPost({
    source: "lemmy",
    instance: "lemmy.world",
    native: "9005",
    title:
      "Two Antarctic icebergs colliding, seen from orbit (NASA, public domain)",
    community: "science",
    author: "daily_lurker",
    ageMs: 7 * HOUR,
    score: 917,
    comments: 88,
    media: [
      {
        kind: "image",
        url: DEMO_MEDIA.icebergGif,
        thumbnailUrl: DEMO_MEDIA.icebergGif,
        width: 300,
        height: 203,
        aspectRatio: 300 / 203,
        isGif: true,
        isNSFW: false,
      },
    ],
  }),
];

/**
 * What people type, one kind of markup per comment, to check the renderer
 * and its links by eye. Everything a link points at is a demo post or
 * community, a public-domain picture (DEMO_MEDIA), or Wikipedia.
 */
const FORMAT_COMMENTS: Record<string, { author: string; body: string }[]> = {
  // "git commit -m …" in r/ProgrammerHumor
  demo2: [
    {
      author: "two_faced_fan",
      body: ">!He force-pushed to **main**.!< That's how it ends.",
    },
    {
      author: "curious_penguin",
      body: `![gif](${DEMO_MEDIA.jwstGifSmall})`,
    },
    {
      author: "night_owl_dev",
      body: [
        "**[Janus](https://en.wikipedia.org/wiki/Janus_(moon))** is also a moon. In short:",
        "",
        "1. Branch first",
        "",
        "2. Commit _often_",
        "   - small ones",
        "   - with ~~vague~~ clear messages",
        "",
        "3. `git push --force-with-lease`, never `--force`",
        "",
        "> 1,400 files?",
        ">",
        "> > In one commit?",
        "",
        "    $ git diff --stat",
        "    1400 files changed",
      ].join("\n"),
    },
    {
      author: "daily_lurker",
      body: [
        "As asked in [this comment](/r/ProgrammerHumor/comments/demo2/_/demo2c4/), see also",
        "r/todayilearned, u/night_owl_dev and [the rules](/r/ProgrammerHumor/about/rules).",
        "",
        "[The diff, printed](https://picsum.photos/seed/printout/600/450.jpg) or in full:",
        "",
        "https://picsum.photos/seed/printout/600/900.jpg",
        "",
        "^(I am a demo, and this action was performed by hand.)",
      ].join("\n"),
    },
  ],
  // "What's one app feature…" in !asklemmy
  "9003": [
    {
      author: "markdown_maven",
      body: [
        "Spoiler blocks that stay shut:",
        "",
        "::: spoiler How Sintel ends",
        "She finds the dragon.",
        "",
        "::: spoiler No, really",
        "It's **her** dragon.",
        ":::",
        ":::",
        "",
        "More in !movies@lemmy.world, or [the thread](https://lemmy.world/post/9004).",
      ].join("\n"),
    },
    {
      author: "openweb_enjoyer",
      body: `![blob](${pic("blob", 96, 96)} "emoji blob") ![blob](${pic("blob2", 96, 96)} "emoji blob2")`,
    },
    {
      author: "daily_lurker",
      body: `Emoji in a line ![blob](${pic("blob", 96, 96)} "emoji blob") and a picture that isn't there:\n\n![Missing](https://example.com/missing.png)`,
    },
  ],
  // The icebergs, in !science: two comments that are gone, with who took them.
  "9005": [
    { author: "two_faced_fan", body: "[removed]" },
    { author: "touched_grass_once", body: "[deleted]" },
  ],
};

function demoComments(post: Post): Comment[] {
  const native = parseId(post.id).nativeId;
  const mk = (n: number, author: string, body: string, score: number) => ({
    id: buildId({
      source: post.source,
      instance: post.instance,
      kind: "comment" as const,
      // Shaped like the source's own, so a comment link can name one.
      nativeId:
        post.source === "reddit" ? `t1_${native}c${n}` : `${native}0${n}`,
    }),
    dedupKey: dedupKey(`${post.dedupKey}-c${n}`),
    source: post.source,
    instance: post.instance,
    postId: post.id,
    author: {
      id: buildId({
        source: post.source,
        instance: post.instance,
        kind: "user" as const,
        nativeId: author,
      }),
      username: author,
      handle: post.source === "reddit" ? `u/${author}` : author,
    },
    body: text(body),
    createdAt: NOW - 20 * MIN * n,
    score,
    scoreHidden: false,
    userVote: Vote.None,
    saved: false,
    isOP: author === post.author.username,
    isStickied: false,
    distinguished: null,
    depth: 0,
    childCount: 0,
    permalinkRoute: post.permalinkRoute,
    ext: post.ext,
  });
  const base = [
    mk(
      1,
      post.author.username,
      "Obligatory OP comment with the backstory.",
      312,
    ),
    mk(2, "thread_regular", "Came here to say exactly this.", 87),
  ];
  if (post.id !== DEMO_LEMMY_POSTS[0].id)
    return [
      ...base,
      ...(FORMAT_COMMENTS[native] ?? []).map((c, i) =>
        mk(3 + i, c.author, c.body, 40 - i),
      ),
    ];
  // The megathread carries longer comments with seeded AI Lens verdicts, so
  // a demo thread shows the chips (see seedDemoState).
  return [
    ...base,
    ...MEGATHREAD_COMMENTS.map((c, i) => mk(3 + i, c.author, c.body, c.score)),
  ];
}

/** Long enough to judge (48+ tokens); `level` is the seeded verdict. */
const MEGATHREAD_COMMENTS: {
  author: string;
  body: string;
  score: number;
  level: number;
  confidence: number;
}[] = [
  {
    author: "night_owl_dev",
    body: "Timeline update from the overnight thread: the summit session ran three hours over, the joint statement got pushed to this afternoon, and the press pool was told to expect questions only after lunch. If you're posting a headline about the statement before then, it's speculation, so please flair it that way.",
    score: 204,
    level: 0,
    confidence: 0.92,
  },
  {
    author: "markdown_maven",
    body: "In today's rapidly evolving geopolitical landscape, it is important to remember that summits like this one represent a multifaceted opportunity for dialogue. Ultimately, the path forward will depend on a delicate balance of cooperation, compromise, and mutual understanding among all stakeholders involved in these crucial discussions.",
    score: 12,
    level: 3,
    confidence: 0.97,
  },
  {
    author: "openweb_enjoyer",
    body: "Reminder that the stickied comment has the running timeline, and the mods asked everyone to add a one-line summary when they drop a link. It makes the thread so much easier to skim on a phone, and it means people on the other network can follow along without opening twenty tabs.",
    score: 58,
    level: 1,
    confidence: 0.71,
  },
];

// ---------------------------------------------------------------------------
// Writes (composer QA): replies, edits, posts, uploads, DMs, reports.
// ---------------------------------------------------------------------------

/** How long a demo write "takes" (the composer's sending state is visible). */
export const DEMO_WRITE_MS = 600;
/** How long until the person you messaged writes back. */
export const DEMO_ANSWER_MS = 8_000;
/** How long a demo image upload "takes" (long enough to see its progress). */
export const DEMO_UPLOAD_MS = 1500;

/** Kinds that can be made to fail on purpose (Retry / error UI QA). */
export type DemoFailKind =
  | "submit"
  | "edit"
  | "upload"
  | "message"
  | "report"
  | "feed";
/** The writes ("all"); a feed page isn't one. */
const FAIL_KINDS: DemoFailKind[] = [
  "submit",
  "edit",
  "upload",
  "message",
  "report",
];
const armed = new Map<DemoFailKind, number>();
/** The armed failures get no answer at all, instead of a refusal. */
let unanswered = false;

/**
 * Make the next `times` writes of `kind` (or of every kind) fail with a
 * network error, then succeed again — so an error row's Retry works. Shared
 * by every demo adapter.
 */
export function armDemoFailure(kind: DemoFailKind | "all", times = 1): void {
  unanswered = false;
  for (const k of kind === "all" ? FAIL_KINDS : [kind]) armed.set(k, times);
}

/**
 * The same, but no answer comes back: a post, reply or message that may have
 * gone through all the same (the "may have been sent" copy).
 */
export function armDemoNoAnswer(): void {
  armDemoFailure("all");
  unanswered = true;
}

/** Disarm every pending demo failure (and put the feed back as it was). */
export function resetDemoFailures(): void {
  armed.clear();
  demoFeed.late = false;
  demoFeed.pages = 1;
  setFeedReturnMs(FEED_FRESH_MS);
}

/** What the feed commands below switch on, for every demo adapter. */
const demoFeed = { late: false, pages: 1 };

/** "demo:new-posts": what was posted while you were away. */
const demoLatePosts = (source: "reddit" | "lemmy", instance: string): Post[] =>
  [
    ["Just posted: this one arrived while you were away", 4],
    ["Also new since you last looked", 11],
  ].map(([title, mins], i) =>
    demoPost({
      source,
      instance,
      native: source === "reddit" ? `demolate${i}` : `920${i}`,
      title: `${title} (${source === "reddit" ? "Reddit" : "Lemmy"})`,
      community: source === "reddit" ? "todayilearned" : "technology",
      author: "daily_lurker",
      ageMs: (mins as number) * MIN,
      score: 12,
      comments: 0,
    }),
  );

/** "demo:long-feed": page `n` is page 1 again as text posts (the repost
 * collapse would fold copies of the same picture into the first). */
const demoPage = (posts: Post[], n: number): Post[] =>
  n === 1
    ? posts
    : posts.map((p) => ({
        ...p,
        id: `${p.id}-p${n}` as JanusId,
        dedupKey: dedupKey(`${p.dedupKey}-p${n}`),
        title: `Page ${n}: ${p.title}`,
        media: [],
        externalLink: undefined,
      }));

/** Writes of `kind` still armed to fail. */
export function pendingDemoFailures(kind: DemoFailKind): number {
  return armed.get(kind) ?? 0;
}

function maybeFail(kind: DemoFailKind): void {
  const n = armed.get(kind) ?? 0;
  if (n <= 0) return;
  armed.set(kind, n - 1);
  throw unanswered
    ? new NetworkError("Demo: the request timed out")
    : new NetworkError("Demo: simulated refusal", 400);
}

/**
 * In-app control channel (a demo build has no debug menu): typing one of
 * these into any community or post search — e.g. the drawer's "Jump to
 * community" field — arms a failure. Exact matches only, so the prefixes
 * typed on the way there never fire. Returns a confirmation line.
 */
export const DEMO_COMMANDS: Record<string, () => string> = {
  "demo:fail-all": () => (
    armDemoFailure("all"),
    "Next write of each kind fails"
  ),
  "demo:fail-submit": () => (armDemoFailure("submit"), "Next post/reply fails"),
  "demo:fail-edit": () => (armDemoFailure("edit"), "Next edit fails"),
  "demo:fail-upload": () => (armDemoFailure("upload"), "Next upload fails"),
  "demo:fail-message": () => (armDemoFailure("message"), "Next message fails"),
  "demo:fail-report": () => (armDemoFailure("report"), "Next report fails"),
  // Twice: the home feed asks Reddit and Lemmy.
  "demo:fail-feed": () => (
    armDemoFailure("feed", 2),
    "Next feed refresh fails"
  ),
  // Then leave the app (or open a post) and come back to a feed.
  "demo:new-posts": () => (
    (demoFeed.late = true),
    setFeedReturnMs(0),
    "New posts are waiting for your next return to a feed"
  ),
  "demo:long-feed": () => (
    (demoFeed.pages = 8),
    "Feeds go on for 8 pages after a refresh"
  ),
  "demo:no-answer": () => (
    armDemoNoAnswer(),
    "Next write of each kind gets no answer"
  ),
  "demo:reset": () => (resetDemoFailures(), "Demo failures cleared"),
};

export function runDemoCommand(q: string): string | null {
  const cmd = DEMO_COMMANDS[q.trim().toLowerCase()];
  return cmd ? cmd() : null;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });
}

/** Invented people for @mention autocomplete, profiles and DMs. */
export const DEMO_USERS = [
  "demo_reader",
  "thread_regular",
  "night_owl_dev",
  "markdown_maven",
  "curious_penguin",
  "daily_lurker",
  "openweb_enjoyer",
  "git_blame_me",
  "two_faced_fan",
  "touched_grass_once",
] as const;

/** Extra communities for search / !mention autocomplete (beyond the feed's). */
const EXTRA_COMMUNITIES = [
  "linux",
  "selfhosted",
  "photography",
  "programming",
  "privacy",
  "mechanicalkeyboards",
];

/** The DM correspondent and the sample back-and-forth. */
export const DEMO_DM_CORRESPONDENT = "night_owl_dev";
const DM_SAMPLE: { fromMe: boolean; ageMs: number; body: string }[] = [
  {
    fromMe: false,
    ageMs: 2 * DAY,
    body: "Hey! Saw your comment about **folding cross-posts** into one card. Is that a setting or always on?",
  },
  {
    fromMe: true,
    ageMs: 2 * DAY - 40 * MIN,
    body: "Always on, but you can tap *Also in N communities* to see every copy.",
  },
  {
    fromMe: false,
    ageMs: 3 * HOUR,
    body: "Nice. Last question: does it keep `inline code` and\n\n> quotes\n\nintact when you reply?",
  },
];

/** Rules every demo community shares (the Report sheet and Compose show them). */
export const DEMO_RULES: CommunityRule[] = [
  {
    name: "Be civil",
    description: text("No personal attacks, harassment or slurs."),
  },
  {
    name: "Stay on topic",
    description: text("Posts must relate to the community's subject."),
  },
  {
    name: "No spam or self-promotion",
    description: text("Limit links to your own content to one in ten posts."),
  },
  { name: "Tag spoilers and NSFW content" },
];

const DEMO_FLAIRS: PostFlairChoice[] = [
  { id: "discussion", text: "Discussion", backgroundColor: "#0079D3" },
  { id: "question", text: "Question", backgroundColor: "#46D160" },
  { id: "meta", text: "Meta" },
];
/** Enough of them for the flair sheet to show its search. */
const DEMO_TOPICS: PostFlairChoice[] = [
  "Ancient history",
  "Animals",
  "Architecture",
  "Astronomy",
  "Biology",
  "Chemistry",
  "Computing",
  "Engineering",
  "Food & drink",
  "Geography",
  "Language",
  "Mythology",
  "Music",
  "Sport",
].map((topic, i) => ({
  id: `topic-${i}`,
  text: topic,
  backgroundColor: ["#FF66AC", "#0079D3", "#2EE619", "#FFB000"][i % 4],
}));
/**
 * What the demo's Reddit communities ask of a new post. The rest ask
 * nothing. r/todayilearned wants a flair, r/hiking takes four images at
 * most, and r/news takes no text and no galleries.
 */
const DEMO_REQUIREMENTS: Record<string, Partial<PostRequirements>> = {
  todayilearned: { flairRequired: true },
  hiking: { maxImages: 4 },
  news: { body: "not_allowed", maxImages: 1 },
};

let uploadSeq = 0;
let writeSeq = 0;

/** Minimal but honest SourceAdapter over the fixtures. */
class DemoAdapter implements SourceAdapter {
  readonly source: "reddit" | "lemmy";
  readonly instance: string;
  /** Mutable: the demo Reddit adapter switches between the seeded accounts. */
  account: AccountRef;
  readonly capabilities;
  private posts: Post[];
  /** Posts written by demo_reader (seeded + composed); profile only. */
  private ownPosts: Post[];
  /** Replies written this session, by post id. */
  private extraComments = new Map<string, Comment[]>();
  /** Body edits to fixture comments, by comment id. */
  private editedComments = new Map<string, RichText & { editedAt: number }>();
  /** Messages sent this session, by correspondent id. */
  private sent = new Map<JanusId, DirectMessage[]>();
  /** Received messages opened this session. */
  private readDms = new Set<JanusId>();
  private inbox: DemoInbox;

  constructor(source: "reddit" | "lemmy", instance: string, posts: Post[]) {
    this.source = source;
    this.instance = instance;
    this.posts = posts;
    this.capabilities =
      source === "reddit" ? REDDIT_CAPABILITIES : LEMMY_CAPABILITIES;
    this.account = {
      id: this.userId("demo_reader"),
      source,
      instance,
      username: "demo_reader",
      isGuest: false, // signed-in so the Subscribed feed pools this adapter
    };
    this.inbox = new DemoInbox(
      source,
      instance,
      posts,
      (name) => this.authorRef(name),
      NOW,
    );
    // One post of your own per source, so Edit post is reachable from your
    // profile without composing first. Not in the feed.
    this.ownPosts = [
      demoPost({
        source,
        instance,
        native: source === "reddit" ? "demoown1" : "9101",
        title:
          source === "reddit"
            ? "First post from Janus: reading two networks in one feed"
            : "Trying Janus: one feed for Reddit and Lemmy",
        community: source === "reddit" ? "outside" : "technology",
        author: "demo_reader",
        ageMs: 5 * HOUR,
        score: 12,
        comments: 0,
        body: "Typed in the **Janus** composer. Edit me to try the edit flow.",
      }),
    ];
  }

  private userId(name: string): JanusId {
    return buildId({
      source: this.source,
      instance: this.instance,
      kind: "user",
      nativeId: name,
    });
  }

  private authorRef(name: string): AuthorRef {
    return {
      id: this.userId(name),
      username: name,
      handle: this.source === "reddit" ? `u/${name}` : name,
    };
  }

  private allPosts(): Post[] {
    return [...this.ownPosts, ...this.posts];
  }

  async beginLogin(): Promise<LoginChallenge> {
    throw new Error("Demo mode has no login");
  }
  async completeLogin(_input: LoginInput): Promise<{
    account: AccountRef;
    secret: SecretBundle;
  }> {
    throw new Error("Demo mode has no login");
  }
  /**
   * Demo Reddit secrets carry the username (see demoRedditAccounts): an
   * account switch "restores" as that user, after a beat.
   */
  async restore(secret: SecretBundle): Promise<AccountRef> {
    if (secret.source === "reddit" && secret.sessionCookie) {
      await new Promise((r) => setTimeout(r, 250));
      this.account = {
        id: this.userId(secret.sessionCookie),
        source: this.source,
        instance: this.instance,
        username: secret.sessionCookie,
        isGuest: false,
        restriction: DEMO_RESTRICTIONS[secret.sessionCookie],
      };
    }
    return this.account;
  }
  restoreOffline(_secret: SecretBundle, account: AccountRef): AccountRef {
    this.account = account;
    return account;
  }
  async logout(): Promise<void> {
    this.account = {
      id: this.userId("__guest__"),
      source: this.source,
      instance: this.instance,
      username: "guest",
      isGuest: true,
    };
  }

  async getFeed(_query: FeedQuery, page: PageRequest): Promise<Page<Post>> {
    // Behave like a network. Instantly-resolved fixtures land in the same
    // breath as the feed list's first layout pass and race FlashList into a
    // phantom row gap real (latent) feeds never hit. ~150ms lets the list
    // mount empty first, exactly like production timing.
    await new Promise((r) => setTimeout(r, 150));
    maybeFail("feed");
    const n = page.cursor ? Number(page.cursor) : 1;
    const late =
      demoFeed.late && n === 1 && this.posts.length > 0
        ? demoLatePosts(this.source, this.instance)
        : [];
    return {
      items: [...late, ...demoPage(this.posts, n)],
      nextCursor: n < demoFeed.pages ? String(n + 1) : undefined,
    };
  }
  async getPost(id: JanusId): Promise<Post> {
    const hit = this.allPosts().find((p) => p.id === id);
    if (!hit) throw new Error("Demo post not found");
    return hit;
  }
  async getComments(postId: JanusId): Promise<Page<Comment>> {
    const post = this.allPosts().find((p) => p.id === postId);
    const base = post && post.commentCount > 0 ? demoComments(post) : [];
    const edited = base.map((c) => {
      const e = this.editedComments.get(c.id);
      return e
        ? {
            ...c,
            body: { markdown: e.markdown, text: e.text },
            editedAt: e.editedAt,
          }
        : c;
    });
    return { items: [...edited, ...(this.extraComments.get(postId) ?? [])] };
  }
  async loadMoreComments(): Promise<Comment[]> {
    return [];
  }

  private community(name: string): Community {
    const id = buildId({
      source: this.source,
      instance: this.instance,
      kind: "community",
      nativeId: name,
    });
    return {
      id,
      dedupKey: dedupKey(String(id)),
      source: this.source,
      instance: this.instance,
      name,
      handle: this.source === "reddit" ? `r/${name}` : name,
      subscriberCount: 12_400,
      subscription: "subscribed",
      isNSFW: false,
      isModerator: false,
      postingRestrictedToMods: false,
      permalinkRoute: {
        ...route(this.source, this.instance),
        kind: "community",
      },
      ext:
        this.source === "reddit"
          ? { source: "reddit" }
          : {
              source: "lemmy",
              apId: `https://${this.instance}/c/${name}`,
              local: true,
            },
    };
  }

  async getCommunity(id: JanusId): Promise<Community> {
    const post = this.allPosts().find((p) => p.community.id === id);
    const name = post?.community.name ?? parseId(id).nativeId;
    if (!post && !EXTRA_COMMUNITIES.includes(name))
      throw new Error("Demo community not found");
    return this.community(name);
  }
  async getSubscriptions(): Promise<Community[]> {
    const seen = new Set<string>();
    const out: Community[] = [];
    for (const p of this.posts) {
      if (seen.has(p.community.id)) continue;
      seen.add(p.community.id);
      out.push(await this.getCommunity(p.community.id));
    }
    return out;
  }
  async setSubscription(id: JanusId): Promise<Community> {
    return this.getCommunity(id);
  }
  async searchCommunities(
    q: string,
    page?: PageRequest,
  ): Promise<Page<Community>> {
    const confirmation = runDemoCommand(q);
    if (confirmation)
      return { items: [{ ...this.community("demo"), title: confirmation }] };
    await wait(200, page?.signal);
    const needle = q
      .trim()
      .toLowerCase()
      .replace(/^(\/?[rc]\/|!)/, "");
    if (!needle) return emptyPage();
    const names = [
      ...new Set([
        ...this.posts.map((p) => p.community.name),
        ...EXTRA_COMMUNITIES,
      ]),
    ];
    return {
      items: names
        .filter((n) => n.toLowerCase().includes(needle))
        .map((n) => this.community(n)),
    };
  }
  async getTrendingCommunities(): Promise<Community[]> {
    await wait(300);
    return EXTRA_COMMUNITIES.map((n) => this.community(n));
  }
  async getCommunityRules(): Promise<CommunityRule[]> {
    await wait(150);
    return DEMO_RULES;
  }
  async getPostFlairs(id: JanusId): Promise<PostFlairChoice[]> {
    if (this.source !== "reddit") return [];
    return parseId(id).nativeId === "todayilearned" ? DEMO_TOPICS : DEMO_FLAIRS;
  }
  async getPostRequirements(id: JanusId): Promise<PostRequirements | null> {
    if (this.source !== "reddit") return null;
    return {
      flairRequired: false,
      body: "optional",
      maxImages: 20,
      minGalleryImages: 2,
      ...DEMO_REQUIREMENTS[parseId(id).nativeId],
    };
  }

  async vote(target: JanusId, vote: Vote): Promise<VoteResult> {
    // Reddit's answer has no score, as in the real adapter.
    const post =
      this.source === "lemmy"
        ? this.allPosts().find((p) => p.id === target)
        : undefined;
    return {
      score: post && post.score - post.userVote + vote,
      userVote: vote,
    };
  }
  async save(): Promise<void> {}
  async reportContent(
    _target: JanusId,
    _reason: string,
    _opts?: ReportOptions,
  ): Promise<void> {
    await wait(DEMO_WRITE_MS);
    maybeFail("report");
  }

  async submitPost(input: SubmitPostInput): Promise<Post> {
    await wait(DEMO_WRITE_MS);
    maybeFail("submit");
    const community = await this.getCommunity(input.communityId);
    const native = `${this.source === "reddit" ? "demonew" : "92"}${++writeSeq}`;
    const post = demoPost({
      source: this.source,
      instance: this.instance,
      native,
      title: input.title,
      community: community.name,
      author: "demo_reader",
      ageMs: 0,
      score: 1,
      comments: 0,
      body: input.markdown,
      externalLink: input.kind === "link" ? input.url : undefined,
    });
    const pictures =
      input.kind !== "image"
        ? []
        : (input.gallery ?? [{ url: input.url ?? input.imageRef ?? "" }]);
    const media: MediaItem[] = pictures.map(({ url, caption }) => ({
      kind: pictures.length > 1 ? ("gallery" as const) : ("image" as const),
      url,
      thumbnailUrl: url,
      width: 1200,
      height: 900,
      aspectRatio: 4 / 3,
      isNSFW: !!input.nsfw,
      caption,
      alt: input.altText,
    }));
    const flair = (await this.getPostFlairs(input.communityId)).find(
      (f) => f.id === input.flairId,
    );
    const created: Post = {
      ...post,
      createdAt: Date.now(), // fixtures age from module load; this is new
      isNSFW: !!input.nsfw,
      isSpoiler: !!input.spoiler,
      media,
      thumbnail: media[0],
      flair: flair && {
        text: flair.text,
        backgroundColor: flair.backgroundColor,
      },
      userVote: Vote.Up,
    };
    this.ownPosts.unshift(created);
    return created;
  }

  async submitComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment> {
    await wait(DEMO_WRITE_MS);
    maybeFail("submit");
    const post = this.allPosts().find((p) => p.id === input.postId);
    const all = (await this.getComments(input.postId)).items;
    const parent = all.find((c) => c.id === input.parentId);
    const n = ++writeSeq;
    const comment: Comment = {
      id: buildId({
        source: this.source,
        instance: this.instance,
        kind: "comment",
        nativeId: `demo-reply-${n}`,
      }),
      dedupKey: dedupKey(`demo-reply-${this.instance}-${n}`),
      source: this.source,
      instance: this.instance,
      postId: input.postId,
      parentId: parent ? parent.id : undefined,
      author: this.authorRef("demo_reader"),
      body: text(input.markdown),
      createdAt: Date.now(),
      score: 1,
      scoreHidden: false,
      userVote: Vote.Up,
      saved: false,
      isOP: post?.author.username === "demo_reader",
      isStickied: false,
      distinguished: null,
      depth: parent ? parent.depth + 1 : 0,
      childCount: 0,
      permalinkRoute: post?.permalinkRoute ?? route(this.source, this.instance),
      ext:
        this.source === "reddit"
          ? { source: "reddit" }
          : {
              source: "lemmy",
              apId: `https://${this.instance}/comment/demo-${n}`,
              local: true,
            },
    };
    const list = this.extraComments.get(input.postId) ?? [];
    this.extraComments.set(input.postId, [...list, comment]);
    return comment;
  }

  async editContent(id: JanusId, markdown: string): Promise<Post | Comment> {
    await wait(DEMO_WRITE_MS);
    maybeFail("edit");
    const now = Date.now();
    const pi = this.ownPosts.findIndex((p) => p.id === id);
    if (pi >= 0) {
      const next = {
        ...this.ownPosts[pi],
        body: text(markdown),
        editedAt: now,
      };
      this.ownPosts[pi] = next;
      return next;
    }
    for (const [postId, list] of this.extraComments) {
      const ci = list.findIndex((c) => c.id === id);
      if (ci < 0) continue;
      const next = { ...list[ci], body: text(markdown), editedAt: now };
      this.extraComments.set(
        postId,
        list.map((c, i) => (i === ci ? next : c)),
      );
      return next;
    }
    for (const p of this.allPosts()) {
      const hit = demoComments(p).find((c) => c.id === id);
      if (!hit) continue;
      this.editedComments.set(id, { ...text(markdown), editedAt: now });
      return { ...hit, body: text(markdown), editedAt: now };
    }
    throw new Error("Demo: nothing to edit");
  }

  async editPost(input: EditPostInput): Promise<Post> {
    await wait(DEMO_WRITE_MS);
    maybeFail("edit");
    const pi = this.ownPosts.findIndex((p) => p.id === input.id);
    if (pi < 0) throw new Error("Demo: you can only edit your own posts");
    const prev = this.ownPosts[pi];
    const titleEditable = this.capabilities.postEdit?.title !== false;
    const urlEditable = this.capabilities.postEdit?.url !== false;
    const next: Post = {
      ...prev,
      title:
        titleEditable && input.title !== undefined ? input.title : prev.title,
      body: input.markdown !== undefined ? text(input.markdown) : prev.body,
      externalLink:
        urlEditable && input.url !== undefined
          ? input.url || undefined
          : prev.externalLink,
      isNSFW: input.nsfw ?? prev.isNSFW,
      isSpoiler: input.spoiler ?? prev.isSpoiler,
      editedAt: Date.now(),
    };
    this.ownPosts[pi] = next;
    return next;
  }

  async deleteContent(id: JanusId): Promise<void> {
    this.ownPosts = this.ownPosts.filter((p) => p.id !== id);
    for (const [postId, list] of this.extraComments)
      this.extraComments.set(
        postId,
        list.filter((c) => c.id !== id),
      );
  }

  async uploadImage(_file: JanusFile): Promise<UploadedImage> {
    await wait(DEMO_UPLOAD_MS);
    maybeFail("upload");
    const n = ++uploadSeq;
    return {
      url: pic(`janus-upload-${n}`, 1200, 900),
      // Lemmy (pict-rs) uploads can be deleted again before posting.
      deleteToken: this.source === "lemmy" ? `demo-delete-${n}` : undefined,
      mediaId: this.source === "reddit" ? `demo-media-${n}` : undefined,
    };
  }
  async deleteImage(): Promise<void> {}

  async getUser(id: JanusId): Promise<User> {
    const name = parseId(id).nativeId;
    if (!(DEMO_USERS as readonly string[]).includes(name))
      throw new Error(`Demo mode has no profile for ${name}`);
    return this.user(name);
  }
  private user(name: string): User {
    return {
      id: this.userId(name),
      dedupKey: dedupKey(`${this.source}:${this.instance}:u:${name}`),
      source: this.source,
      instance: this.instance,
      username: name,
      handle: this.source === "reddit" ? `u/${name}` : name,
      createdAt: NOW - 400 * DAY,
      isBot: false,
      isAdmin: false,
      postScore: 1_234,
      commentScore: 5_678,
      ext:
        this.source === "reddit"
          ? { source: "reddit" }
          : {
              source: "lemmy",
              apId: `https://${this.instance}/u/${name}`,
              local: true,
            },
    };
  }
  async getUserContent(
    id: JanusId,
    kind: UserContentKind,
  ): Promise<Page<Post | Comment>> {
    if (parseId(id).nativeId !== "demo_reader" || kind === "saved")
      return emptyPage();
    const posts = kind === "comments" ? [] : this.ownPosts;
    const comments =
      kind === "posts" ? [] : [...this.extraComments.values()].flat();
    return { items: [...posts, ...comments] };
  }
  async blockUser(): Promise<void> {}

  async getUnreadCount(): Promise<number> {
    const { inbox, messages } = await this.getUnreadCounts();
    return inbox + messages;
  }
  async getUnreadCounts(): Promise<UnreadCounts> {
    const { items } = await this.getConversations();
    return {
      inbox: this.inbox.unread(),
      messages: items.reduce((n, c) => n + c.unreadCount, 0),
    };
  }
  async getInbox(filter: InboxView): Promise<Page<Notification>> {
    await wait(150);
    return this.inbox.list(filter);
  }
  async markRead(id: JanusId, read: boolean): Promise<void> {
    this.inbox.markRead(id, read);
    if (read) this.readDms.add(id);
  }
  async markAllRead(): Promise<void> {
    this.inbox.markAllRead();
  }

  private dmThread(correspondent: string): DirectMessage[] {
    const me = this.authorRef("demo_reader");
    const them = this.authorRef(correspondent);
    const base =
      correspondent === DEMO_DM_CORRESPONDENT
        ? DM_SAMPLE.map((m, i) => ({
            id: buildId({
              source: this.source,
              instance: this.instance,
              kind: "message",
              nativeId: `demo-dm-${i}`,
            }),
            dedupKey: dedupKey(`demo-dm-${this.instance}-${i}`),
            source: this.source,
            instance: this.instance,
            // On Lemmy the last one hasn't been opened yet.
            read: this.source === "reddit" || i < DM_SAMPLE.length - 1,
            createdAt: NOW - m.ageMs,
            from: m.fromMe ? me : them,
            to: m.fromMe ? them : me,
            body: text(m.body),
            fromMe: m.fromMe,
          }))
        : [];
    return [...base, ...(this.sent.get(them.id) ?? [])].map((m) =>
      this.readDms.has(m.id) ? { ...m, read: true } : m,
    );
  }

  /** They write back a little later, so an open conversation has news. */
  private answer(name: string): void {
    const key = this.userId(name);
    const n = ++writeSeq;
    const reply: DirectMessage = {
      id: buildId({
        source: this.source,
        instance: this.instance,
        kind: "message",
        nativeId: `demo-answer-${n}`,
      }),
      dedupKey: dedupKey(`demo-answer-${this.instance}-${n}`),
      source: this.source,
      instance: this.instance,
      read: false,
      createdAt: Date.now(),
      from: this.authorRef(name),
      to: this.authorRef("demo_reader"),
      body: text("Got it, thanks! I'll try that tonight."),
      fromMe: false,
    };
    this.sent.set(key, [...(this.sent.get(key) ?? []), reply]);
  }

  async sendMessage(input: {
    to: JanusId;
    markdown: string;
    subject?: string;
  }): Promise<void> {
    await wait(DEMO_WRITE_MS);
    maybeFail("message");
    const name = parseId(input.to).nativeId;
    const n = ++writeSeq;
    const msg: DirectMessage = {
      id: buildId({
        source: this.source,
        instance: this.instance,
        kind: "message",
        nativeId: `demo-sent-${n}`,
      }),
      dedupKey: dedupKey(`demo-sent-${this.instance}-${n}`),
      source: this.source,
      instance: this.instance,
      read: true,
      createdAt: Date.now(),
      from: this.authorRef("demo_reader"),
      to: this.authorRef(name),
      body: text(input.markdown),
      fromMe: true,
    };
    const key = this.userId(name);
    this.sent.set(key, [...(this.sent.get(key) ?? []), msg]);
    setTimeout(() => this.answer(name), DEMO_ANSWER_MS);
  }
  async getConversations(): Promise<Page<Conversation>> {
    const names = new Set<string>([DEMO_DM_CORRESPONDENT]);
    for (const id of this.sent.keys()) names.add(parseId(id).nativeId);
    const items: Conversation[] = [];
    for (const name of names) {
      const thread = this.dmThread(name);
      if (!thread.length) continue;
      items.push({
        id: this.userId(name),
        source: this.source,
        instance: this.instance,
        correspondent: this.authorRef(name),
        lastMessage: thread[thread.length - 1],
        unreadCount: thread.filter((m) => !m.read && !m.fromMe).length,
      });
    }
    return { items };
  }
  async getMessageThread(
    correspondentId: JanusId,
  ): Promise<Page<DirectMessage>> {
    await wait(150);
    return { items: this.dmThread(parseId(correspondentId).nativeId) };
  }

  async search(
    q: string,
    kind: SearchKind,
    opts?: PageRequest,
  ): Promise<Page<Post | Comment | Community | User>> {
    if (runDemoCommand(q)) return emptyPage();
    const needle = q
      .trim()
      .toLowerCase()
      .replace(/^(\/?u\/|@)/, "");
    if (!needle) return emptyPage();
    if (kind === "users") {
      await wait(150, opts?.signal);
      return {
        items: DEMO_USERS.filter((u) => u.includes(needle)).map((u) =>
          this.user(u),
        ),
      };
    }
    if (kind === "communities") return this.searchCommunities(q, opts);
    if (kind === "posts" || kind === "all")
      return {
        items: this.allPosts().filter((p) =>
          p.title.toLowerCase().includes(needle),
        ),
      };
    if (kind === "comments")
      return {
        items: this.posts
          .filter((p) => p.commentCount > 0)
          .flatMap((p) =>
            demoComments(p).map((c) => ({
              ...c,
              context: {
                community: p.community,
                postTitle: p.title,
                postNSFW: p.isNSFW,
              },
            })),
          )
          .filter((c) => c.body.text?.toLowerCase().includes(needle)),
      };
    return emptyPage();
  }
  /** Its own posts, comments, communities and people; nothing federates. */
  async resolveRemoteUrl(url: string): Promise<ResolvedRemote> {
    const m = /^https?:\/\/([^/]+)\/(post|comment|c|u)\/([^/?#]+)/.exec(url);
    const kind = {
      post: "post",
      comment: "comment",
      c: "community",
      u: "user",
    }[m?.[2] ?? ""] as ResolvedRemote["kind"] | undefined;
    if (!m || !kind || m[1] !== this.instance)
      throw new Error("Demo mode only resolves its own links");
    const id = (k: ResolvedRemote["kind"], nativeId: string) =>
      buildId({
        source: this.source,
        instance: this.instance,
        kind: k,
        nativeId,
      });
    return {
      kind,
      id: id(kind, m[3]),
      // Comment ids are their post's plus two digits (demoComments).
      ...(kind === "comment"
        ? { postId: id("post", m[3].slice(0, -2)) }
        : null),
    };
  }
}

/**
 * Demo mode's Reddit accounts for the switcher (held in memory): the one the
 * fixtures are written as, a second healthy one, and one whose session the
 * demo jar "lost" — switching to it exercises the expired-session fallback.
 */
const DEMO_REDDIT_USERNAMES = [
  "demo_reader",
  "night_owl_dev",
  "old_throwaway",
  "locked_out",
];
/** Reddit has limited this one: switching to it shows what the app says then. */
const DEMO_RESTRICTIONS: Record<string, AccountRestriction> = {
  locked_out: { kind: "locked" },
};
const DEMO_EXPIRED_REDDIT = new Set(["old_throwaway"]);

export function demoRedditAccounts(): {
  ref: AccountRef;
  secret: SecretBundle;
  addedAt: number;
}[] {
  return DEMO_REDDIT_USERNAMES.map((username, i) => ({
    ref: {
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "user",
        nativeId: username,
      }),
      source: "reddit" as const,
      instance: "www.reddit.com",
      username,
      isGuest: false,
    },
    secret: { source: "reddit" as const, sessionCookie: username },
    addedAt: i,
  }));
}

/** A cookie jar for demo mode: nothing to swap, one session "expired". */
export const demoRedditJar = {
  save: async (username: string): Promise<string | null> => username,
  clear: async (): Promise<void> => {},
  install: async (username: string): Promise<boolean> =>
    !DEMO_EXPIRED_REDDIT.has(username),
  forget: async (_username: string): Promise<void> => {},
};

export function createDemoRedditAdapter(): SourceAdapter {
  return addRedditExtras(
    new DemoAdapter("reddit", "www.reddit.com", DEMO_REDDIT_POSTS),
  );
}

/** The one Lemmy instance the fixtures live on (demo mode's home instance). */
export const DEMO_LEMMY_INSTANCE = "lemmy.world";

export function createDemoLemmyAdapter(instance: string): SourceAdapter {
  // The fixtures are lemmy.world posts. An adapter for any other instance
  // serves none of them — otherwise every community shows up twice (once
  // per instance) and posts carry an instance their adapter isn't on.
  if (instance !== DEMO_LEMMY_INSTANCE)
    return new DemoAdapter("lemmy", instance, []);
  return addThreadExtras(
    new DemoAdapter("lemmy", instance, DEMO_LEMMY_POSTS),
    DEMO_COMMANDS,
  );
}

const DEMO_SHA = "demo0000rev";
const DEMO_LABELS = [
  "Human-written",
  "Lightly AI-edited",
  "Moderately AI-edited",
  "Fully AI-generated",
];

/**
 * Stage the stateful feed features. Idempotent; runs before the tree mounts.
 */
export async function seedDemoState(): Promise<void> {
  // AI Lens: pretend a model install exists so feed chips read the cache,
  // and cache a "human" verdict for the megathread body.
  setPangramState({
    phase: "ready",
    sha: DEMO_SHA,
    numLabels: 4,
    labels: DEMO_LABELS,
    dataBytes: MANIFEST?.dataTotalBytes,
  });
  // The opt-in human chip is the visible half of the verdict — show it.
  setAiLensPolicy({ showHuman: true });
  const cache = createMMKV({ id: "janus.aiLens.v1" });
  cache.set(
    textKey(MEGATHREAD_BODY, DEMO_SHA),
    // Must be a complete AiVerdict: the post screen's chip summary reads
    // `label` (a partial verdict crashed opening the megathread).
    JSON.stringify({
      index: 0,
      label: "Human-written",
      confidence: 0.94,
      probs: [0.94, 0.04, 0.01, 0.01],
      peakIndex: 0,
      windows: 1,
      tokens: 72,
      truncated: false,
    }),
  );

  for (const c of MEGATHREAD_COMMENTS) {
    const probs = [0, 1, 2, 3].map((i) =>
      i === c.level ? c.confidence : (1 - c.confidence) / 3,
    );
    cache.set(
      textKey(c.body, DEMO_SHA),
      JSON.stringify({
        index: c.level,
        label: DEMO_LABELS[c.level],
        confidence: c.confidence,
        probs,
        peakIndex: c.level,
        windows: 1,
        tokens: 64,
        truncated: false,
      }),
    );
  }

  // "+N new comments": record past visits with lower counts than the fixtures
  // carry now (+11 on the megathread, +164 on ProgrammerHumor, +54 on asklemmy).
  await initThreadVisits();
  const seedVisit = (post: Post, seenCount: number) =>
    recordVisit(
      {
        id: post.id,
        commentCount: seenCount,
        title: post.title,
        community: { handle: post.community.handle, id: post.community.id },
        source: post.source,
      },
      NOW - 1 * DAY,
    );
  seedVisit(DEMO_LEMMY_POSTS[0], DEMO_LEMMY_POSTS[0].commentCount - 11);
  seedVisit(DEMO_REDDIT_POSTS[1], DEMO_REDDIT_POSTS[1].commentCount - 164);
  seedVisit(DEMO_LEMMY_POSTS[2], DEMO_LEMMY_POSTS[2].commentCount - 54);
  await flushThreadVisits();

  // The Briefing: a followed megathread with news, and one whose editions
  // have stopped (a card with nothing to open, only to unfollow).
  await initThreadSeries();
  followSeries(DEMO_LEMMY_POSTS[0], NOW - 1 * DAY);
  followSeries(
    { ...DEMO_LEMMY_POSTS[0], title: "Weekly Good News Thread" },
    NOW - 2 * DAY,
  );
  await flushThreadSeries();
}

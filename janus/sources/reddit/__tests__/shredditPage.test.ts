import { readFileSync } from "fs";
import { join } from "path";

import type { JanusId } from "../../../core/ids";
import type {
  Comment,
  LoadMoreRef,
  Post,
  RedditExt,
} from "../../../core/model";
import {
  communityListingUrl,
  htmlToMarkdown,
  moreCommentsRequest,
  parseCommentsPartial,
  parseListingPartial,
  parseMoreCommentsPage,
  parseMoreCommentsResponse,
  parseProfileListing,
  postCommentsUrl,
} from "../shredditPage";

// Trimmed slices of real shreddit partials (Oct 2026); each file's leading
// comment says where it came from.
const fixture = (name: string) =>
  readFileSync(join(__dirname, "../__fixtures__", name), "utf8");
const listing = fixture("shredditListing.html");
const tifuComments = fixture("shredditComments.html");
const picsComments = fixture("shredditCommentsPics.html");
const moreComments = fixture("shredditMoreComments.html");
const moreNested = fixture("shredditMoreNested.html");
const moreTopLevel = fixture("shredditMoreTopLevel.html");
const profileOverview = fixture("shredditProfileOverview.html");
const profileComments = fixture("shredditProfileComments.html");

const POST_ID = "reddit:www.reddit.com:post:t3_1xguawq" as JanusId;
const postId = (fullname: string) => `reddit:www.reddit.com:post:${fullname}`;
const commentId = (fullname: string) =>
  `reddit:www.reddit.com:comment:${fullname}`;
const ext = (p: Post) => p.ext as RedditExt;

describe("parseListingPartial (community feed page)", () => {
  const { items, after } = parseListingPartial(listing);
  const post = (fullname: string) => {
    const p = items.find((i) => i.id === postId(fullname));
    if (!p) throw new Error(`no ${fullname}`);
    return p;
  };

  it("reads every post in order and skips the promoted one", () => {
    expect(items.map((p) => p.id.split(":").pop())).toEqual([
      "t3_1xgurg8",
      "t3_1xgrn38",
      "t3_1xh54nv",
      "t3_1xcng2q",
      "t3_1xgu3g6",
      "t3_1xh5htn",
      "t3_1xgqkk9",
      "t3_1xh686n",
      "t3_1xh4nka",
    ]);
    expect(items.some((p) => p.author.username === "Peacock")).toBe(false);
  });

  it("fills a text post's header and full body", () => {
    const p = post("t3_1xh54nv");
    expect(p).toMatchObject({
      source: "reddit",
      title:
        "TIFU by bidding on something I was desperately trying to get rid of",
      author: { username: "Level-Butterfly3466" },
      community: { handle: "r/tifu" },
      score: 571,
      commentCount: 32,
      createdAt: Date.parse("2026-10-27T21:18:37.638Z"),
      permalinkRoute: {
        params: {
          permalink:
            "/r/tifu/comments/1xh54nv/tifu_by_bidding_on_something_i_was_desperately/",
        },
      },
      flair: { text: "S", backgroundColor: "#2B87F3", textColor: "#ffffff" },
      media: [],
    });
    expect(p.externalLink).toBeUndefined();
    expect(p.body.text).toMatch(/^My girlfriend has hated this ugly ceramic/);
    expect(p.body.text).toContain("\n\nNobody did.\n\n");
    expect(p.body.text).toContain("I'm apparently not allowed");
    expect(p.body.html).toMatch(/^<p>/);
    expect(p.body.html).toContain("I&#39;m apparently");
    expect(ext(p).partial).toBeUndefined();
  });

  it("an image post gets the original plus width-tagged renditions", () => {
    const p = post("t3_1xgrn38");
    expect(p.media).toHaveLength(1);
    const img = p.media[0];
    expect(img).toMatchObject({
      kind: "image",
      url: "https://i.redd.it/35qukfbza0yh1.jpeg",
      width: 1080,
      height: 810,
    });
    expect(img.aspectRatio).toBeCloseTo(4 / 3);
    expect(img.variants?.map((v) => [v.width, v.height])).toEqual([
      [320, 240],
      [640, 480],
      [1080, 810],
    ]);
    expect(img.variants?.[0].uri).toMatch(
      /^https:\/\/preview\.redd\.it\/.*\?width=320&crop=smart&auto=webp&s=/,
    );
    expect(p.thumbnail).toBe(img);
    expect(p.flair).toEqual({ text: "Politics" });
    expect(ext(p).partial).toBeUndefined();
  });

  it("a gallery lists each slide at its true size", () => {
    const p = post("t3_1xgurg8");
    expect(p.media.map((m) => [m.kind, m.url, m.width, m.height])).toEqual([
      ["gallery", "https://i.redd.it/x6xcglvex0yh1.png", 1920, 1280],
      ["gallery", "https://i.redd.it/wz1h3mvex0yh1.png", 1920, 1280],
    ]);
    // The second slide is lazy (data-lazy-srcset) and still has renditions.
    expect(p.media[1].variants?.map((v) => v.width)).toEqual([320, 640, 1080]);
    expect(p.media[1].variants?.[2].height).toBe(720);
    expect(p.externalLink).toBeUndefined();
  });

  it("a video plays from its HLS playlist", () => {
    const p = post("t3_1xcng2q");
    expect(p.media).toHaveLength(1);
    const v = p.media[0];
    expect(v.kind).toBe("video");
    expect(v.hlsUrl).toBe("https://v.redd.it/f0897ynip1xh1/HLSPlaylist%2Em3u8");
    // The biggest MP4 rendition is the fallback, and gives the size.
    expect(v.url).toMatch(
      /^https:\/\/packaged-media\.redd\.it\/f0897ynip1xh1\/pb\/m2-res_480p\.mp4\?/,
    );
    expect([v.width, v.height]).toEqual([554, 480]);
    expect(v.thumbnailUrl).toMatch(/^https:\/\/external-preview\.redd\.it\//);
    expect(v.aspectRatio).toBeCloseTo(554 / 480);
    expect(p.interactionStatus).toBe("locked");
  });

  it("a link post points at its link", () => {
    const yt = post("t3_1xgu3g6");
    expect(yt.externalLink).toBe(
      "https://youtu.be/UGnGTBBszJI?si=x7b_yZGEXTDDU7kJ",
    );
    expect(yt.media).toEqual([
      { kind: "link", url: yt.externalLink, isNSFW: false },
    ]);
    expect(ext(yt).partial).toBeUndefined();

    // A news link carries Reddit's small preview thumbnail as well.
    const news = post("t3_1xh5htn");
    expect(news.externalLink).toMatch(
      /^https:\/\/www\.washingtonpost\.com\/national-security\//,
    );
    expect(news.media[0]).toMatchObject({
      kind: "image",
      width: 140,
      height: 140,
    });
    expect(news.media[0].url).toMatch(/^https:\/\/external-preview\.redd\.it/);
  });

  it("a crosspost shows the parent's media and links the parent", () => {
    const p = post("t3_1xgqkk9");
    expect(p.media[0]).toMatchObject({
      kind: "image",
      url: "https://i.redd.it/dv1y1i2v10yh1.jpeg",
    });
    expect(p.externalLink).toBeUndefined();
    const parent = ext(p).crossPost!;
    expect(parent).toMatchObject({
      id: postId("t3_1xgqk95"),
      community: { handle: "r/CityPorn" },
      score: 494,
      commentCount: 11,
      createdAt: Date.parse("2026-10-27T11:59:01.944Z"),
      ext: { partial: true },
    });
  });

  it("reads stickied / spoiler / locked and leaves the rest off", () => {
    expect(post("t3_1xh686n").isStickied).toBe(true);
    const spoiler = post("t3_1xh4nka");
    expect(spoiler.isSpoiler).toBe(true);
    // Spoiler bodies sit inside a blurred container; still read.
    expect(spoiler.body.text).toMatch(/^Hello everyone! I am Holofan4life\./);
    expect(spoiler.body.text).toContain("have a lot of fun <3");
    expect(post("t3_1xh54nv")).toMatchObject({
      isStickied: false,
      isSpoiler: false,
      isNSFW: false,
      interactionStatus: null,
    });
  });

  it("rebuilds the body's Markdown (links, headings)", () => {
    const text = post("t3_1xh686n").body.text ?? "";
    expect(text).toMatch(/^# Greetings All!~\n\n\[\]\(#mug1\)\n\n## The Final/);
    expect(text).toContain(
      "With [Reddit's recent announcement](https://www.reddit.com/r/modnews/comments/1wubgvt/continuing_our_infrastructure_updates_whats/) we have",
    );
  });

  it("returns the next page's cursor from the load-after partial", () => {
    expect(after).toBe("dDNfMXhmeTJ3eQ==");
  });

  it("falls back to the last post's more-posts-cursor", () => {
    const noPartial = listing.replace(
      /<faceplate-partial slot="load-after"[\s\S]*?<\/faceplate-partial>/,
      "",
    );
    expect(parseListingPartial(noPartial).after).toBe("dDNfMXhoNG5rYQ==");
  });

  it("flags a post partial only when its body/media is missing", () => {
    const bodiless = listing.replace(
      /<shreddit-post-text-body slot="text-body" post-id="t3_1xh54nv"[\s\S]*?<\/shreddit-post-text-body>/,
      "",
    );
    const p = parseListingPartial(bodiless).items.find(
      (i) => i.id === postId("t3_1xh54nv"),
    )!;
    expect(ext(p).partial).toBe(true);
    expect(items.filter((i) => ext(i).partial)).toEqual([]);
  });

  it("unrecognised or broken markup is fewer posts, not a crash", () => {
    expect(parseListingPartial("<html>nothing here</html>")).toEqual({
      items: [],
      after: undefined,
    });
    expect(parseListingPartial("")).toEqual({ items: [], after: undefined });
    expect(() =>
      parseListingPartial('<shreddit-post id="t3_x" post-title="<>'),
    ).not.toThrow();
    // Cut mid-post: the posts before the cut survive.
    const cut = parseListingPartial(listing.slice(0, listing.length / 2));
    expect(cut.items.length).toBeGreaterThan(2);
    expect(cut.items.length).toBeLessThan(items.length + 1);
  });
});

describe("communityListingUrl / postCommentsUrl", () => {
  it("builds a feed page URL the way Reddit's own pages do", () => {
    expect(communityListingUrl({ subreddit: "pics", sort: "hot" })).toBe(
      "https://www.reddit.com/svc/shreddit/community-more-posts/hot/?name=pics",
    );
    expect(
      communityListingUrl({
        subreddit: "pics",
        sort: "top",
        timeWindow: "week",
        after: "dDNfMXhmeTJ3eQ==",
      }),
    ).toBe(
      "https://www.reddit.com/svc/shreddit/community-more-posts/top/?name=pics&t=WEEK&after=dDNfMXhmeTJ3eQ%3D%3D",
    );
    expect(communityListingUrl({ subreddit: "tifu", sort: "best" })).toBe(
      "https://www.reddit.com/svc/shreddit/community-more-posts/best/?name=tifu",
    );
    expect(
      communityListingUrl({ subreddit: "pics", sort: "bogus" as "hot" }),
    ).toMatch(/\/community-more-posts\/hot\/\?/);
  });

  it("builds a comment tree URL, mapping our sort ids to Reddit's", () => {
    const base =
      "https://www.reddit.com/svc/shreddit/comments/r/pics/t3_1xgrn38";
    const url = (sort?: string, postFullname = "t3_1xgrn38") =>
      postCommentsUrl({ subreddit: "pics", postFullname, sort });
    expect(url()).toBe(base);
    expect(url("confidence")).toBe(`${base}?sort=CONFIDENCE`);
    expect(url("top")).toBe(`${base}?sort=TOP`);
    expect(url("new", "1xgrn38")).toBe(`${base}?sort=NEW`);
    expect(url("controversial")).toBe(`${base}?sort=CONTROVERSIAL`);
    expect(url("old")).toBe(`${base}?sort=OLD`);
    expect(url("qa")).toBe(`${base}?sort=QA`);
    expect(url("constructor")).toBe(base);
  });
});

describe("parseCommentsPartial (comment tree page)", () => {
  it("flattens the tree in display order with parents and depths", () => {
    const { items, more, topLevelMore } = parseCommentsPartial(
      tifuComments,
      POST_ID,
    );
    const short = (id?: string) => id?.split(":").pop();
    expect(
      items.map((c) => [short(c.id), short(c.parentId), c.depth, c.childCount]),
    ).toEqual([
      ["t1_19rqi8q02hkdd", undefined, 0, 2],
      ["t1_19rqitz5hs674", "t1_19rqi8q02hkdd", 1, 2],
      ["t1_19rqlqw8kh46a", "t1_19rqitz5hs674", 2, 0],
      ["t1_19rqj2vt9j9et", "t1_19rqitz5hs674", 2, 0],
      ["t1_19rqicjmtkvvn", "t1_19rqi8q02hkdd", 1, 0],
      // From the deferred-comments template.
      ["t1_19rqpajyo6s0w", undefined, 0, 1],
      ["t1_19rqphqebzzvk", "t1_19rqpajyo6s0w", 1, 1],
    ]);
    // The page never says which ones you saved.
    expect(items.map((c) => c.ext)).toEqual(
      items.map(() => expect.objectContaining({ savedUnknown: true })),
    );
    expect(items[0]).toMatchObject({
      id: commentId("t1_19rqi8q02hkdd"),
      dedupKey: "t1_19rqi8q02hkdd",
      source: "reddit",
      postId: POST_ID,
      author: {
        username: "baconmashwbrownsugar",
        handle: "u/baconmashwbrownsugar",
      },
      body: { text: "Who did you text?", markdown: "Who did you text?" },
      score: 49,
      scoreHidden: false,
      isOP: false,
      isStickied: false,
      distinguished: null,
      createdAt: Date.parse("2026-10-27T14:42:34.963Z"),
      permalinkRoute: {
        params: {
          permalink: "/r/tifu/comments/1xguawq/comment/19rqi8q02hkdd/",
        },
      },
    });
    expect(items[0].body.html).toBe("<p>\nWho did you text?\n</p>");
    expect(items[2].body.text).toBe(
      "Sigh....\n\n***unzips***.....the mattress cover.",
    );
    expect(items.filter((c) => c.isOP).map((c) => c.author.username)).toEqual([
      "Leftover_Stickers",
      "Leftover_Stickers",
    ]);
    // "1 more reply" under the last comment: the form to POST for it.
    expect(items[6].loadMore).toEqual({
      kind: "reddit-page",
      src: "/svc/shreddit/more-comments/tifu/t3_1xguawq?sort=CONFIDENCE&startingDepth=2&commentParentPositions=5,0",
      cursor: "Y29tbWVudHRyZWU6YWJjZDUxOGYsOjoyOmQxOnQxXzE5cnFwaHFlYnp6dms=",
      missingCount: 1,
      depth: 2,
    });
    expect(items.slice(0, 6).every((c) => !c.loadMore)).toBe(true);
    expect(more).toBe(1);
    expect(topLevelMore).toBe(true);
  });

  it("returns the top-level 'more comments' stub as a ref", () => {
    const { topLevel } = parseCommentsPartial(tifuComments, POST_ID);
    expect(topLevel).toMatchObject({
      kind: "reddit-page",
      src: "/svc/shreddit/more-comments/tifu/t3_1xguawq?top-level=1&comments-remaining=75&commentPositionOffset=11",
      missingCount: 75,
      depth: 0,
      topLevel: true,
    });
    expect((topLevel as { cursor: string }).cursor).toMatch(/^Y29tbWVudHRy/);
  });

  it("a stub without its cursor stays count-only", () => {
    const bare = tifuComments.replace(
      /<input type="hidden" name="cursor"[^>]*>/g,
      "",
    );
    const { items, topLevel, topLevelMore } = parseCommentsPartial(
      bare,
      POST_ID,
    );
    expect(items[6].loadMore).toEqual({
      kind: "count-only",
      missingCount: 1,
      depth: 2,
    });
    expect(topLevel).toEqual({
      kind: "count-only",
      missingCount: 75,
      depth: 0,
    });
    expect(topLevelMore).toBe(true);
  });

  it("reads moderator, stickied and hidden scores; sums the stubs", () => {
    const { items, more } = parseCommentsPartial(picsComments, POST_ID);
    expect(items).toHaveLength(8);
    expect(items[0]).toMatchObject({
      author: { username: "AutoModerator" },
      distinguished: "moderator",
      isStickied: true,
      scoreHidden: true,
      depth: 0,
      ext: { source: "reddit", distinguished: "moderator" },
    });
    expect(items.every((c) => c.scoreHidden)).toBe(true);
    expect(items.slice(1).every((c) => c.distinguished === null)).toBe(true);
    expect(items.map((c) => c.depth)).toEqual([0, 0, 1, 2, 1, 2, 0, 1]);
    expect(items[5].parentId).toBe(items[4].id);
    expect(items[5].loadMore).toMatchObject({
      kind: "reddit-page",
      missingCount: 35,
      depth: 3,
    });
    expect(items[5].childCount).toBe(35);
    expect(items[7].loadMore).toMatchObject({ missingCount: 2, depth: 2 });
    expect(more).toBe(37);
  });

  it("keeps an off-page parent and reads deleted comments", () => {
    const { items, more, topLevelMore } = parseCommentsPartial(
      moreComments,
      POST_ID,
    );
    expect(items[0]).toMatchObject({
      id: commentId("t1_19rr48uq5y85c"),
      parentId: commentId("t1_19rr3cs4pb8w3"),
      depth: 3,
      body: { text: "Example? Source?" },
    });
    expect(items[1]).toMatchObject({
      author: { username: "[deleted]" },
      body: { text: "[deleted]", markdown: "[deleted]" },
      depth: 0,
      parentId: undefined,
    });
    // Every deleted comment says t1_deleted; ids must still be unique.
    expect(items[1].id).not.toBe(commentId("t1_deleted"));
    expect(more).toBe(0);
    expect(topLevelMore).toBe(false);
  });

  it("garbage is empty, not a crash", () => {
    const empty = {
      items: [],
      more: 0,
      topLevelMore: false,
      topLevel: undefined,
    };
    expect(parseCommentsPartial("<html>nothing</html>", POST_ID)).toEqual(
      empty,
    );
    expect(parseCommentsPartial("", POST_ID)).toEqual(empty);
    expect(
      parseCommentsPartial('<shreddit-comment thingId="<', POST_ID).items,
    ).toHaveLength(0);
    const cut = parseCommentsPartial(
      picsComments.slice(0, picsComments.length / 2),
      POST_ID,
    );
    expect(cut.items.length).toBeGreaterThan(0);
  });
});

type PageRef = Extract<LoadMoreRef, { kind: "reddit-page" }>;
const pageRef = (ref?: LoadMoreRef): PageRef => {
  if (ref?.kind !== "reddit-page") throw new Error("not a reddit-page ref");
  return ref;
};
const ASK_ID = "reddit:www.reddit.com:post:t3_1xh2sk9" as JanusId;
const short = (id?: string) => id?.split(":").pop();
const shape = (items: Comment[]) =>
  items.map((c) => [short(c.id), short(c.parentId), c.depth, c.loadMore?.kind]);

describe("moreCommentsRequest", () => {
  const ref = pageRef(
    parseCommentsPartial(tifuComments, POST_ID).items[6].loadMore,
  );

  it("builds the form POST Reddit's page sends", () => {
    const req = moreCommentsRequest(ref, "f164d7a230540731b4dcb084fbcb5e03");
    expect(req.url).toBe(
      "https://www.reddit.com/svc/shreddit/more-comments/tifu/t3_1xguawq?sort=CONFIDENCE&startingDepth=2&commentParentPositions=5,0",
    );
    expect(req.body).toBe(
      "cursor=Y29tbWVudHRyZWU6YWJjZDUxOGYsOjoyOmQxOnQxXzE5cnFwaHFlYnp6dms%3D&csrf_token=f164d7a230540731b4dcb084fbcb5e03",
    );
    expect(req.headers).toEqual({
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://www.reddit.com",
      Referer: "https://www.reddit.com/r/tifu/comments/1xguawq/",
    });
    // The body round-trips: base64's + / = survive the encoding.
    const odd = moreCommentsRequest({ ...ref, cursor: "a+b/c==" }, "t");
    expect(new URLSearchParams(odd.body).get("cursor")).toBe("a+b/c==");
  });

  it("leaves out a missing token; falls back to the site root as Referer", () => {
    const req = moreCommentsRequest({ ...ref, src: "/svc/shreddit/x?y=1" });
    expect(req.body).toMatch(/^cursor=[^&]+$/);
    expect(req.url).toBe("https://www.reddit.com/svc/shreddit/x?y=1");
    expect(req.headers.Referer).toBe("https://www.reddit.com/");
  });
});

describe("parseMoreCommentsPage (more-comments POST answer)", () => {
  // The "21 more replies" stub under root comment t1_19rr8v1w6b49w.
  const nestedRef: PageRef = {
    kind: "reddit-page",
    src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&startingDepth=1&commentParentPositions=5",
    cursor: "x",
    missingCount: 21,
    depth: 1,
  };
  const topRef: PageRef = {
    kind: "reddit-page",
    src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&top-level=1&comments-remaining=90&commentPositionOffset=10",
    cursor: "x",
    missingCount: 90,
    depth: 0,
    topLevel: true,
  };

  it("links the replies to the comment that was expanded", () => {
    const { items, rest } = parseMoreCommentsPage(
      moreNested,
      ASK_ID,
      nestedRef,
    );
    const root = "t1_19rr8v1w6b49w";
    expect(shape(items)).toEqual([
      ["t1_19rr94k6ievdt", root, 1, "reddit-page"],
      ["t1_19rrait9o15yd", "t1_19rr94k6ievdt", 2, "reddit-page"],
      ["t1_19rrcrgu9r7mq", "t1_19rr94k6ievdt", 2, "reddit-page"],
      ["t1_19rr95mrfgcwx", "t1_19rr94k6ievdt", 2, "reddit-page"],
      ["t1_19rs4mjouwep1", "t1_19rr94k6ievdt", 2, undefined],
      ["t1_19rra5257l3l0", root, 1, "reddit-page"],
      ["t1_19rrgz64qtg0x", "t1_19rra5257l3l0", 2, "reddit-page"],
      ["t1_19rrb56nz6i5h", "t1_19rra5257l3l0", 2, undefined],
      ["t1_19rr9nplls4tc", root, 1, undefined],
      ["t1_19rrayywcmxr6", root, 1, undefined],
    ]);
    expect(items[0]).toMatchObject({
      postId: ASK_ID,
      author: { username: "Hirk97" },
      score: 257,
      createdAt: Date.parse("2026-10-28T00:45:20.125Z"),
      permalinkRoute: {
        params: {
          permalink: "/r/AskReddit/comments/1xh2sk9/comment/19rr94k6ievdt/",
        },
      },
    });
    expect(items[0].body.text).toMatch(/^T1D stuff is hard to get too excited/);
    // Four replies sent, the rest behind a continuation stub; replies to
    // those replies behind stubs of their own, one level down.
    expect(items[0].childCount).toBe(5);
    expect(items[0].loadMore).toMatchObject({
      src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&startingDepth=2&commentPositionOffset=4&commentParentPositions=5,0",
      missingCount: 1,
      depth: 2,
    });
    expect(pageRef(items[1].loadMore)).toMatchObject({
      src: expect.stringContaining(
        "startingDepth=3&commentParentPositions=5,0,0",
      ),
      missingCount: 4,
      depth: 3,
    });
    expect(pageRef(items[1].loadMore).cursor).toMatch(/^Y29tbWVudHRy/);
    expect(rest).toBeUndefined();
    expect(parseMoreCommentsResponse(moreNested, ASK_ID, nestedRef)).toEqual(
      items,
    );
  });

  it("falls back to parent-permalink and the stub's depth", () => {
    const bare = moreNested
      .replace(/ parentId="[^"]*"/g, "")
      .replace(/ depth="\d+"/g, "");
    const items = parseMoreCommentsResponse(bare, ASK_ID, nestedRef);
    expect(shape(items).slice(0, 2)).toEqual([
      ["t1_19rr94k6ievdt", "t1_19rr8v1w6b49w", 1, "reddit-page"],
      ["t1_19rrait9o15yd", "t1_19rr94k6ievdt", 2, "reddit-page"],
    ]);
    expect(items.map((c) => c.depth)).toEqual([1, 2, 2, 2, 2, 1, 2, 2, 1, 1]);
  });

  it("returns a stub outside every comment as the rest of the level", () => {
    const stub =
      '<faceplate-partial loading="action" src="/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&amp;startingDepth=1&amp;commentPositionOffset=4&amp;commentParentPositions=5" method="post" slot="children"><input type="hidden" name="cursor" value="Y3Vyc29y"><faceplate-number number="6"></faceplate-number> more replies</faceplate-partial>';
    const { items, rest } = parseMoreCommentsPage(
      moreNested + stub,
      ASK_ID,
      nestedRef,
    );
    expect(items).toHaveLength(10);
    expect(rest).toEqual({
      kind: "reddit-page",
      src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&startingDepth=1&commentPositionOffset=4&commentParentPositions=5",
      cursor: "Y3Vyc29y",
      missingCount: 6,
      depth: 1,
    });
  });

  it("a top-level page: root comments and the next top-level stub", () => {
    const { items, rest } = parseMoreCommentsPage(moreTopLevel, ASK_ID, topRef);
    expect(shape(items)).toEqual([
      ["t1_19rrb5fay1ftx", undefined, 0, "reddit-page"],
      ["t1_19rr1awglnxwh", undefined, 0, "reddit-page"],
      ["t1_19rr1xh722qg1", "t1_19rr1awglnxwh", 1, "reddit-page"],
      ["t1_19rrbru9uvy3o", undefined, 0, "reddit-page"],
      ["t1_19rrd3b5wmt0l", "t1_19rrbru9uvy3o", 1, "reddit-page"],
      ["t1_19rqy5otp457m", undefined, 0, "reddit-page"],
      ["t1_19rr6nvruv42q", "t1_19rqy5otp457m", 1, "reddit-page"],
    ]);
    expect(items[1].loadMore).toMatchObject({ missingCount: 110, depth: 1 });
    expect(items[1].childCount).toBe(111);
    // Later pages send an offset rather than a count.
    expect(rest).toMatchObject({
      kind: "reddit-page",
      src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&top-level=1&rootCommentOffset=8&commentPositionOffset=17",
      missingCount: 0,
      depth: 0,
      topLevel: true,
    });
    // A nested ref doesn't treat the top-level stub as its own rest.
    expect(parseMoreCommentsPage(moreTopLevel, ASK_ID, nestedRef).rest).toBe(
      undefined,
    );
  });

  it("garbage is empty, not a crash", () => {
    expect(parseMoreCommentsPage("", ASK_ID, topRef)).toEqual({
      items: [],
      rest: undefined,
    });
    expect(
      parseMoreCommentsResponse("<html>nothing</html>", ASK_ID, nestedRef),
    ).toEqual([]);
    expect(() =>
      parseMoreCommentsPage(
        '<faceplate-partial src="/more-comments/x" method="post"><input name="cursor" value="',
        ASK_ID,
        nestedRef,
      ),
    ).not.toThrow();
    const cut = parseMoreCommentsResponse(
      moreNested.slice(0, moreNested.length / 2),
      ASK_ID,
      nestedRef,
    );
    expect(cut.length).toBeGreaterThan(0);
    // A src on another host is never kept as something to POST to.
    const evil = parseCommentsPartial(
      tifuComments.replace(
        'src="/svc/shreddit/more-comments/tifu/t3_1xguawq?sort',
        'src="//evil.example/svc/shreddit/more-comments/tifu/t3_1xguawq?sort',
      ),
      POST_ID,
    );
    expect(evil.items[6].loadMore?.kind).toBe("count-only");
  });
});

describe("parseProfileListing (profile page / load-after partial)", () => {
  it("reads posts and comments in page order", () => {
    const { items, next } = parseProfileListing(profileOverview);
    expect(
      items.map((i) => ["title" in i ? "post" : "comment", short(i.id)]),
    ).toEqual([
      ["comment", "t1_p1wosm9"],
      ["comment", "t1_p1w9sot"],
      ["post", "t3_1vgbkge"],
      ["comment", "t1_p0rih9t"],
      ["post", "t3_1u7hraf"],
      ["comment", "t1_orucdtm"],
      ["comment", "t1_opmb76u"],
    ]);
    expect(next).toBe(
      "/svc/shreddit/profiles/profile_overview-more-posts/new/?name=spez&after=dDFfb3BtYjc2dQ%3D%3D&distance=25&navigationSessionId=a1262623-0b36-4f6d-8b4b-6d18e961edc4&feedLength=25",
    );
    const post = items[2] as Post;
    expect(post).toMatchObject({
      title: "Modernizing Reddit’s infrastructure with you",
      community: { handle: "r/u_spez" },
      author: { username: "spez" },
    });
  });

  it("gives a comment its post and community, like the JSON listing", () => {
    const items = parseProfileListing(profileOverview).items as Comment[];
    const c = items.find((i) => i.id === commentId("t1_p0rih9t"))!;
    expect(c).toMatchObject({
      id: commentId("t1_p0rih9t"),
      dedupKey: "t1_p0rih9t",
      source: "reddit",
      postId: postId("t3_1vb4oe8"),
      parentId: undefined,
      author: { username: "spez", handle: "u/spez" },
      score: 18,
      scoreHidden: false,
      distinguished: "admin",
      isOP: false,
      depth: 0,
      childCount: 0,
      createdAt: Date.parse("2026-07-30T22:39:07.795Z"),
      permalinkRoute: {
        params: { permalink: "/r/RDDT/comments/1vb4oe8/comment/p0rih9t/" },
      },
      context: {
        community: {
          id: "reddit:www.reddit.com:community:RDDT",
          name: "RDDT",
          handle: "r/RDDT",
          icon: "https://styles.redditmedia.com/t5_akdezc/styles/communityIcon_63eati2uewmc1.png",
        },
        postTitle: "Reddit Announces Q2’26 Earnings (plus AMA!)",
      },
    });
    expect(c.body.text).toMatch(/^Reddit is for people talking to people/);
    expect(c.body.html).toMatch(/^<p>/);
    // On his own profile post: the u_ community, and OP.
    expect(items[0]).toMatchObject({
      isOP: true,
      context: {
        community: { name: "u_spez", handle: "r/u_spez" },
        postTitle: "Modernizing Reddit’s infrastructure with you",
      },
      body: {
        text: "That was the thinking. Otherwise it would be easier to just replicate the UI.",
      },
    });
    expect(items[0].context?.community.icon).toBeUndefined();
  });

  it("reads a full profile page's comments and its next partial", () => {
    const { items, next } = parseProfileListing(profileComments);
    expect(items.map((i) => short(i.id))).toEqual([
      "t1_19rr94k6ievdt",
      "t1_19rqy7i4b2jxh",
    ]);
    expect(items[0]).toMatchObject({
      author: { username: "Hirk97" },
      score: 257,
      postId: postId("t3_1xh2sk9"),
      context: { community: { handle: "r/AskReddit" } },
    });
    expect(next).toMatch(
      /^\/svc\/shreddit\/profiles\/profile_comments-more-posts\/new\/\?after=dDFfbjJ6NHFjOA%3D%3D&name=Hirk97&/,
    );
  });

  it("falls back to the credit line for the author, and skips id-less rows", () => {
    const bare = profileComments
      .replace(/ author-name="[^"]*"/g, "")
      .replace(/comment-id="t1_19rqy7i4b2jxh"/g, 'comment-id="bogus"')
      .replace(/data-feed-element-id="t1_19rqy7i4b2jxh"/g, "");
    const { items } = parseProfileListing(bare);
    expect(items.map((i) => short(i.id))).toEqual(["t1_19rr94k6ievdt"]);
    expect(items[0]).toMatchObject({ author: { username: "Hirk97" } });
  });

  it("garbage is empty, not a crash", () => {
    expect(parseProfileListing("")).toEqual({ items: [], next: undefined });
    expect(parseProfileListing("<html>nothing</html>").items).toEqual([]);
    expect(() =>
      parseProfileListing('<shreddit-profile-comment comment-id="<'),
    ).not.toThrow();
    const cut = parseProfileListing(
      profileOverview.slice(0, profileOverview.length / 2),
    );
    expect(cut.items.length).toBeGreaterThan(1);
    expect(cut.items.length).toBeLessThan(8);
  });
});

describe("htmlToMarkdown", () => {
  it("rebuilds the common Reddit Markdown", () => {
    expect(
      htmlToMarkdown(
        `<p>Hi <strong>bold</strong> <em>it</em> <del>gone</del> <code>x()</code>
         <a href="https://example.com/a?b=1&amp;c=2">a link</a> &amp; more</p>
         <blockquote><p>quoted</p><blockquote><p>deeper</p></blockquote></blockquote>
         <ul><li><p>one</p></li><li><p>two</p></li></ul>
         <ol><li>first</li></ol>
         <p>a<br>b <span class="md-spoiler-text">secret</span></p>
         <pre><code>line 1
  indented</code></pre>`,
      ),
    ).toBe(
      [
        "Hi **bold** *it* ~~gone~~ `x()` [a link](https://example.com/a?b=1&c=2) & more",
        "> quoted\n>\n> > deeper",
        "- one\n- two",
        "1. first",
        "a\nb >!secret!<",
        "```\nline 1\n  indented\n```",
      ].join("\n\n"),
    );
  });
});

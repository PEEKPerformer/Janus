import {
  mapLemmyPost,
  mapLemmyComment,
  mapLemmyCommunity,
  isThreadiverseCommunity,
  parsePath,
  handle,
  hostOf,
  lemmyTime,
  subscribedState,
  lid,
} from "../mappers";
import {
  lemmyListFixture,
  lemmyCommentsFixture,
} from "../__fixtures__/lemmySamples";
import { Vote } from "../../../core/vote";
import { missingReason } from "../../../ui/components/CommentItem";

const INSTANCE = "lemmy.world";
const [localPost, remotePost] = lemmyListFixture.posts;

describe("lemmy helpers", () => {
  it("hostOf extracts the actor host", () => {
    expect(hostOf("https://beehaw.org/c/news")).toBe("beehaw.org");
    expect(hostOf("garbage")).toBe("");
  });

  it("handle is bare when local, instance-qualified when remote", () => {
    expect(handle("news", true, "https://lemmy.world/c/news")).toBe("news");
    expect(handle("news", false, "https://beehaw.org/c/news")).toBe(
      "news@beehaw.org",
    );
  });

  it("lemmyTime treats a Z-less timestamp as UTC", () => {
    expect(lemmyTime("2024-05-01T12:00:00")).toBe(
      Date.parse("2024-05-01T12:00:00Z"),
    );
    expect(lemmyTime(null)).toBe(0);
  });

  it("subscribedState maps the tri-state", () => {
    expect(subscribedState("Subscribed")).toBe("subscribed");
    expect(subscribedState("Pending")).toBe("pending");
    expect(subscribedState("NotSubscribed")).toBe("none");
  });

  it("parsePath derives depth + parent from the dotted path", () => {
    expect(parsePath("0.10")).toEqual({ depth: 0, parentNativeId: undefined });
    expect(parsePath("0.10.11")).toEqual({ depth: 1, parentNativeId: "10" });
    expect(parsePath("0.10.11.12")).toEqual({ depth: 2, parentNativeId: "11" });
  });
});

describe("mapLemmyPost", () => {
  it("maps a local image post with federation-stable dedupKey", () => {
    const post = mapLemmyPost(localPost, INSTANCE);
    expect(post.id).toBe("lemmy:lemmy.world:post:1001");
    expect(post.dedupKey).toBe("https://lemmy.world/post/1001"); // ap_id
    expect(post.title).toBe("A local image post");
    expect(post.community.handle).toBe("technology"); // local
    expect(post.author.handle).toBe("alice"); // local
    expect(post.score).toBe(321);
    expect(post.userVote).toBe(Vote.Up);
    expect(post.commentCount).toBe(12);
    expect(post.isStickied).toBe(true); // featured_community
    expect(post.media[0]).toMatchObject({
      kind: "image",
      url: localPost.post.url,
      width: 1000,
      height: 500,
    });
    expect(post.createdAt).toBe(Date.parse("2024-05-01T12:00:00Z"));
  });

  it("maps a remote link post with instance-qualified handles", () => {
    const post = mapLemmyPost(remotePost, INSTANCE);
    expect(post.community.handle).toBe("news@beehaw.org"); // remote community
    expect(post.author.handle).toBe("bob@sh.itjust.works"); // remote author
    expect(post.dedupKey).toBe("https://beehaw.org/post/55");
    expect(post.interactionStatus).toBe("locked");
    expect(post.saved).toBe(true);
    expect(post.media[0]).toMatchObject({
      kind: "link",
      url: "https://example.com/story",
    });
    expect(post.externalLink).toBe("https://example.com/story");
  });

  it("takes an image's shape from the view's image_details", () => {
    const [m] = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world").media;
    expect(m).toMatchObject({ width: 1000, height: 500, aspectRatio: 2 });
  });

  it("details of a separate thumbnail give the shape, never the size", () => {
    const pv = lemmyListFixture.posts[0];
    const [m] = mapLemmyPost(
      {
        ...pv,
        image_details: {
          link: "https://lemmy.world/pictrs/image/abc-thumb.jpeg",
          width: 256,
          height: 512,
        },
      },
      "lemmy.world",
    ).media;
    expect(m.aspectRatio).toBe(0.5);
    expect(m.width).toBeUndefined();
    expect(m.height).toBeUndefined();
  });

  it("a phone-shot video is laid out from its poster's shape", () => {
    const pv = lemmyListFixture.posts[0];
    const [m] = mapLemmyPost(
      {
        ...pv,
        post: {
          ...pv.post,
          url: "https://lemmy.world/pictrs/image/clip.mp4",
          url_content_type: "video/mp4",
        },
        image_details: { link: "x", width: 720, height: 1280 },
      },
      "lemmy.world",
    ).media;
    expect(m).toMatchObject({ kind: "video", aspectRatio: 720 / 1280 });
  });

  it("carries alt text (blank means none)", () => {
    const pv = lemmyListFixture.posts[0];
    const withAlt = (alt_text: string) =>
      mapLemmyPost({ ...pv, post: { ...pv.post, alt_text } }, "lemmy.world")
        .media[0].alt;
    expect(withAlt("A cat asleep on a keyboard")).toBe(
      "A cat asleep on a keyboard",
    );
    expect(withAlt("")).toBeUndefined();
  });

  it("maps direct video links to playable video media, not a dead link", () => {
    const post = mapLemmyPost(
      {
        ...localPost,
        post: {
          ...localPost.post,
          url: "https://files.lemmy.world/clip.mp4",
          url_content_type: "video/mp4",
        },
      },
      INSTANCE,
    );
    expect(post.media[0]).toMatchObject({
      kind: "video",
      url: "https://files.lemmy.world/clip.mp4",
    });
    expect(post.externalLink).toBeUndefined();
  });

  it("rewrites .gifv to mp4 and keeps webm as a click-through link", () => {
    const gifv = mapLemmyPost(
      {
        ...localPost,
        post: { ...localPost.post, url: "https://i.imgur.com/x.gifv" },
      },
      INSTANCE,
    );
    expect(gifv.media[0]).toMatchObject({
      kind: "video",
      url: "https://i.imgur.com/x.mp4",
      isGif: true,
    });
    const webm = mapLemmyPost(
      {
        ...localPost,
        post: {
          ...localPost.post,
          url: "https://files.lemmy.world/clip.webm",
          url_content_type: "video/webm",
        },
      },
      INSTANCE,
    );
    expect(webm.media[0]).toMatchObject({ kind: "link" });
  });
});

describe("mapLemmyComment", () => {
  const postId = lid(INSTANCE, "post", 1001);
  const [c10, c11, c12] = lemmyCommentsFixture.comments.map((cv: unknown) =>
    mapLemmyComment(cv, postId, INSTANCE),
  );

  it("derives parentId/depth from path and flags OP", () => {
    expect(c10.depth).toBe(0);
    expect(c10.parentId).toBeUndefined();
    expect(c10.isOP).toBe(true); // creator_id 7 === post.creator_id 7
    expect(c11.depth).toBe(1);
    expect(c11.parentId).toBe(c10.id);
    expect(c11.isOP).toBe(false);
  });

  it("instance-qualifies a remote commenter's handle", () => {
    expect(c12.author.handle).toBe("dave@beehaw.org");
    expect(c12.dedupKey).toBe("https://beehaw.org/comment/12");
  });
});

describe("a comment that's gone", () => {
  const gone = (flags: object) => {
    const cv = lemmyCommentsFixture.comments[1];
    return mapLemmyComment(
      { ...cv, comment: { ...cv.comment, content: "", ...flags } },
      lid(INSTANCE, "post", 1001),
      INSTANCE,
    );
  };

  it("says who took it away, as a Reddit one does", () => {
    // Lemmy sends "" and a flag; the row is told by its text.
    const removed = gone({ removed: true });
    expect(removed.body.text).toBe("[removed]");
    expect(missingReason(removed)).toBe("moderator");
    const deleted = gone({ deleted: true });
    expect(deleted.body.text).toBe("[deleted]");
    expect(missingReason(deleted)).toBe("author");
  });

  it("an admin, who is still sent the words, reads them", () => {
    const seen = gone({ removed: true, content: "spam" });
    expect(seen.body.text).toBe("spam");
  });
});

describe("isThreadiverseCommunity", () => {
  it("keeps /c/ communities and /m/ magazines, drops other fediverse groups", () => {
    const ok = (a?: string) =>
      isThreadiverseCommunity({ community: { actor_id: a } });
    expect(ok("https://lemmy.ml/c/linux")).toBe(true);
    expect(ok("https://piefed.social/c/linux/")).toBe(true);
    expect(ok("https://fedia.io/m/linux")).toBe(true);
    expect(ok("https://tux-edu.tv/video-channels/lxr")).toBe(false);
    expect(ok("https://poliverso.org/profile/eventilinux")).toBe(false);
    expect(ok("https://lemmy.ml/c/linux/extra")).toBe(false);
    expect(ok(undefined)).toBe(true); // nothing to judge by
  });
});

describe("mapLemmyCommunity", () => {
  it("maps a community view", () => {
    const c = mapLemmyCommunity(localPost, INSTANCE); // localPost has .community
    // mapLemmyCommunity expects { community, counts, subscribed } or a bare community
    const community = mapLemmyCommunity(
      {
        community: localPost.community,
        counts: { subscribers: 999 },
        subscribed: "Subscribed",
      },
      INSTANCE,
    );
    expect(community.name).toBe("technology");
    expect(community.subscriberCount).toBe(999);
    expect(community.subscription).toBe("subscribed");
    expect(c.source).toBe("lemmy");
  });
});

describe("community NSFW flag on post refs", () => {
  it("carries Lemmy's community.nsfw onto the post's community ref", () => {
    expect(mapLemmyPost(localPost, INSTANCE).community.nsfw).toBe(false);
    const nsfw = {
      ...localPost,
      community: { ...localPost.community, nsfw: true },
    };
    expect(mapLemmyPost(nsfw, INSTANCE).community.nsfw).toBe(true);
  });

  it("leaves it unknown when the view omits the flag", () => {
    const { nsfw: _omit, ...community } = localPost.community;
    const post = mapLemmyPost({ ...localPost, community }, INSTANCE);
    expect(post.community.nsfw).toBeUndefined();
    expect("nsfw" in post.community).toBe(false);
  });
});

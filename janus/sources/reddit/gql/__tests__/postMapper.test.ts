import { Vote } from "../../../../core/vote";
import { mapPost } from "../../mappers/post";
import { rawPlaylist } from "../../mappers/shared";
import {
  gqlPostToRaw,
  isShownGqlPost,
  mapGqlPost,
  mapGqlPostNodes,
} from "../mappers/post";
import { loadGqlFixture } from "../testing/fixtures";

/**
 * The app API's posts must come out exactly as the JSON route's. Each case
 * below writes out by hand the `t3` data Reddit's JSON (raw_json=1) gives
 * for the same post, runs it through the real mapPost, and compares. Long
 * media URLs are taken from the fixture node; the shape around them is
 * JSON's.
 */

const nodesOf = (file: string): any[] =>
  JSON.parse(loadGqlFixture(file)).data.postsInfoByIds;
const variety = nodesOf("PostsByIds-variety");
const sequential = nodesOf("PostsByIds-sequential");
const node = (id: string) =>
  [...variety, ...sequential].find((n) => n?.id === id);

/**
 * A `t3` with the upvote ratio both routes give, taken from the fixture (the
 * crossposted post's sits in its own node).
 */
const withRatio = (data: any): object => ({
  upvote_ratio:
    node(data.name)?.upvoteRatio ??
    [...variety, ...sequential].find(
      (n) => n?.crosspostRoot?.post?.id === data.name,
    )?.crosspostRoot.post.upvoteRatio,
  ...data,
  ...(data.crosspost_parent_list && {
    crosspost_parent_list: data.crosspost_parent_list.map(withRatio),
  }),
});

/** What the JSON route makes of a `t3`'s data. */
const json = (data: object) => mapPost({ kind: "t3", data: withRatio(data) });

/** A gql MediaSource as a JSON preview size. */
const px = (m: any) => ({
  url: m.url,
  width: m.dimensions.width,
  height: m.dimensions.height,
});
/** JSON's preview resolutions: 108, 216, 320, 640, 960, 1080 wide. */
const SIZES = ["small", "medium", "large", "xlarge", "xxlarge", "xxxlarge"];
const resolutions = (still: any) =>
  SIZES.map((k) => still[k])
    .filter(Boolean)
    .map(px);
const jsonPreview = (still: any, extra: object = {}) => ({
  enabled: true,
  images: [
    { source: px(still.source), resolutions: resolutions(still), ...extra },
  ],
});

/**
 * JSON's gallery fields. JSON's `s.u` is a preview.redd.it copy of each
 * image; gql only has the i.redd.it original, which takes its place.
 */
const jsonGallery = (items: any[]) => ({
  is_gallery: true,
  gallery_data: {
    items: items.map((it) => ({ media_id: it.media.id, id: Number(it.id) })),
  },
  media_metadata: Object.fromEntries(
    items.map((it) => [
      it.media.id,
      {
        id: it.media.id,
        status: "valid",
        e: "Image",
        m: it.media.mimetype,
        s: { u: it.media.url, x: it.media.width, y: it.media.height },
        p: SIZES.map((k) => it.media[k])
          .filter(Boolean)
          .map((m) => ({
            u: m.url,
            x: m.dimensions.width,
            y: m.dimensions.height,
          })),
      },
    ]),
  ),
});

const PICS_ICON =
  "https://b.thumbs.redditmedia.com/VZX_KQLnI1DPhlEZ07bIcLzwR1Win808RIt7zm49VIQ.png";
const PICS = { community_icon: PICS_ICON, icon_img: PICS_ICON, over18: false };

describe("mapGqlPost matches the JSON route", () => {
  it("a self post with a body, pinned and distinguished by a mod", () => {
    const n = node("t3_1x65iks");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1x65iks",
        title: "Enter the Pics Halloween Photo Contest!",
        subreddit: "pics",
        sr_detail: PICS,
        author: "tragopanic",
        created: 1792018110.525,
        ups: 24,
        num_comments: 34,
        stickied: true,
        distinguished: "moderator",
        is_self: true,
        selftext: n.content.markdown,
        permalink:
          "/r/pics/comments/1x65iks/enter_the_pics_halloween_photo_contest/",
        url: "https://www.reddit.com/r/pics/comments/1x65iks/enter_the_pics_halloween_photo_contest/",
        link_flair_text: "Contest",
        link_flair_text_color: "dark",
      }),
    );
    expect(post.id).toBe("reddit:www.reddit.com:post:t3_1x65iks");
    expect(post.media).toEqual([]);
    expect(post.body.markdown).toMatch(/^\*\*It's a Halloween Photo Contest!/);
    // gql's content.html is plain text; the UI renders the markdown.
    expect(post.body.html).toBeUndefined();
  });

  it("an image, with JSON's six preview widths", () => {
    const n = node("t3_1xhfx4e");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhfx4e",
        title: "President Chapo of Mozambique meets President Putin of Russia",
        subreddit: "pics",
        sr_detail: PICS,
        author: "Top_Lime1820",
        created: 1793166384.861,
        ups: 13517,
        num_comments: 799,
        permalink:
          "/r/pics/comments/1xhfx4e/president_chapo_of_mozambique_meets_president/",
        url: "https://i.redd.it/yco4mtlac5yh1.jpeg",
        post_hint: "image",
        preview: jsonPreview(n.media.still),
        link_flair_text: "Politics",
      }),
    );
    expect(post.createdAt).toBe(1793166384861);
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({
      kind: "image",
      url: n.media.still.source.url,
      width: 1472,
      height: 2048,
      thumbnailUrl: n.media.still.small.url,
    });
    expect(post.media[0].variants).toHaveLength(6);
    expect(post.thumbnail).toEqual(post.media[0]);
    expect(post.externalLink).toBeUndefined();
  });

  it("a gallery, in order", () => {
    const n = node("t3_1xhsecz");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhsecz",
        title:
          "[OC] I Transformed my Victorian home into Monster House for Halloween!",
        subreddit: "pics",
        sr_detail: PICS,
        author: "ChristineHMcConnell",
        created: 1793203848.87,
        ups: 1914,
        num_comments: 71,
        permalink:
          "/r/pics/comments/1xhsecz/oc_i_transformed_my_victorian_home_into_monster/",
        url: "https://www.reddit.com/gallery/1xhsecz",
        ...jsonGallery(n.gallery.items),
        link_flair_text: "Halloween",
      }),
    );
    expect(post.media.map((m) => [m.kind, m.url])).toEqual([
      ["gallery", "https://i.redd.it/z6d5drnjf8yh1.jpeg"],
      ["gallery", "https://i.redd.it/vtnptvikf8yh1.jpeg"],
    ]);
    expect(post.thumbnail?.kind).toBe("gallery");
  });

  it("a gallery's captions and links, and a picture's alt text", () => {
    const n = structuredClone(node("t3_1xhsecz"));
    n.gallery.items[0].caption = "Before &para; after";
    n.gallery.items[0].outboundUrl = "https://shop.example/a?b=1&para=2";
    const [first, second] = mapGqlPost(n).media;
    expect(first).toMatchObject({
      caption: "Before &para; after",
      linkUrl: "https://shop.example/a?b=1&para=2",
    });
    expect(second).not.toHaveProperty("caption");
    const image = structuredClone(node("t3_1xhfx4e"));
    image.media.still.altText = "A carved pumpkin";
    expect(mapGqlPost(image).media[0].alt).toBe("A carved pumpkin");
  });

  it("a gallery with a body", () => {
    const n = node("t3_1xhty02");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhty02",
        title: "Soundtrack cd for sale",
        subreddit: "signalis",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: "",
          over18: false,
        },
        author: "andrez1812",
        created: 1793207166.633,
        ups: 9,
        num_comments: 1,
        selftext: n.content.markdown,
        permalink: "/r/signalis/comments/1xhty02/soundtrack_cd_for_sale/",
        url: "https://www.reddit.com/gallery/1xhty02",
        ...jsonGallery(n.gallery.items),
        link_flair_text: "Merch Talk",
        link_flair_background_color: "#DB2483",
        link_flair_text_color: "light",
      }),
    );
    expect(post.media).toHaveLength(4);
    expect(post.body.markdown).toMatch(/^Hey everyone!/);
    expect(post.flair).toEqual({
      text: "Merch Talk",
      backgroundColor: "#DB2483",
      textColor: "#ffffff",
    });
  });

  it("a crosspost of a gallery, which shows its parent's images", () => {
    const n = node("t3_1xgw6np");
    const parent = n.crosspostRoot.post;
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xgw6np",
        title:
          "Massive cold front and fog that drifted through Denver, CO last night into the morning.",
        subreddit: "pics",
        sr_detail: PICS,
        author: "StaySharpp",
        created: 1793116198.458,
        ups: 417,
        num_comments: 5,
        permalink:
          "/r/pics/comments/1xgw6np/massive_cold_front_and_fog_that_drifted_through/",
        url: "https://www.reddit.com/gallery/1xgtgp5",
        crosspost_parent_list: [
          {
            name: "t3_1xgtgp5",
            title: "View from downtown Denver this morning..",
            subreddit: "Colorado",
            // JSON leaves sr_detail off a crosspost's parent; gql has it.
            sr_detail: {
              community_icon: parent.subreddit.styles.icon,
              icon_img: "",
              over18: false,
            },
            author: "Smooth-Feature-2545",
            created: 1793109933.264,
            ups: 2084,
            num_comments: 31,
            permalink:
              "/r/Colorado/comments/1xgtgp5/view_from_downtown_denver_this_morning/",
            url: "https://www.reddit.com/gallery/1xgtgp5",
            ...jsonGallery(parent.gallery.items),
            link_flair_text: "Photo",
            link_flair_background_color: "#4EB34D",
          },
        ],
      }),
    );
    expect(post.media.map((m) => m.kind)).toEqual([
      "gallery",
      "gallery",
      "gallery",
    ]);
    expect(post.ext).toMatchObject({
      crossPost: { id: "reddit:www.reddit.com:post:t3_1xgtgp5" },
    });
    expect(post.externalLink).toBeUndefined();
  });

  it("a crosspost with its own image", () => {
    const n = node("t3_1xhsu7s");
    const parent = n.crosspostRoot.post;
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhsu7s",
        title: "ITAP of a puppy in Vietnam",
        subreddit: "pics",
        sr_detail: PICS,
        author: "nysbestbananabread",
        created: 1793204789.587,
        ups: 38,
        num_comments: 3,
        permalink: "/r/pics/comments/1xhsu7s/itap_of_a_puppy_in_vietnam/",
        url: "https://i.redd.it/pdz0tx9gi8yh1.jpeg",
        post_hint: "image",
        preview: jsonPreview(n.media.still),
        crosspost_parent_list: [
          {
            name: "t3_1xhstzs",
            title: "ITAP of a puppy in Vietnam",
            subreddit: "itookapicture",
            sr_detail: {
              community_icon: parent.subreddit.styles.icon,
              icon_img: parent.subreddit.styles.legacyIcon.url,
              over18: false,
            },
            author: "nysbestbananabread",
            created: 1793204775.287,
            ups: 12,
            num_comments: 1,
            permalink:
              "/r/itookapicture/comments/1xhstzs/itap_of_a_puppy_in_vietnam/",
            url: "https://i.redd.it/pdz0tx9gi8yh1.jpeg",
            post_hint: "image",
            preview: jsonPreview(parent.media.still),
          },
        ],
      }),
    );
    expect(post.media.map((m) => m.kind)).toEqual(["image"]);
    expect(post.ext).toMatchObject({
      crossPost: { community: { name: "itookapicture" } },
    });
  });

  it("a hosted video: HLS plus the largest MP4", () => {
    const n = node("t3_1xhjjva");
    const largest = n.media.packagedMedia.playbackMp4s.permutations.find(
      (p: any) => p.source.dimensions.height === 1280,
    ).source.url;
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhjjva",
        title:
          "Florida mother is charged with child neglect, after deputies say she left her 4 kids home alone for five days while she went on a work trip to Las Vegas.",
        subreddit: "interestingasfuck",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: n.subreddit.styles.legacyIcon.url,
          over18: false,
        },
        author: "New_Libran",
        created: 1793180349.191,
        ups: 12432,
        num_comments: 3190,
        permalink:
          "/r/interestingasfuck/comments/1xhjjva/florida_mother_is_charged_with_child_neglect/",
        url: "https://v.redd.it/ogwxcneth6yh1",
        post_hint: "hosted:video",
        is_video: true,
        // JSON's fallback_url is a CMAF file; gql's is a packaged MP4.
        media: {
          reddit_video: {
            hls_url: n.media.streaming.hlsUrl,
            fallback_url: largest,
            width: 720,
            height: 1280,
            is_gif: false,
          },
        },
        preview: jsonPreview(n.media.still),
      }),
    );
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({
      kind: "video",
      url: largest,
      hlsUrl: rawPlaylist(n.media.streaming.hlsUrl),
      width: 720,
      height: 1280,
      thumbnailUrl: n.media.still.small.url,
    });
    expect(post.community.icon).toBe(
      "https://styles.redditmedia.com/t5_2qhsa/styles/communityIcon_zp89zqe7cdlb1.png",
    );
  });

  it("a profile post crossposting a video with no MP4s: the download", () => {
    const n = node("t3_1xhty0g");
    const parent = n.crosspostRoot.post;
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhty0g",
        title: "Nomes curiosos registrados no Brasil",
        subreddit: "u_Angelique_sa_sa",
        sr_detail: {
          community_icon: n.profile.styles.icon,
          icon_img: n.profile.styles.legacyIcon.url,
          over18: false,
        },
        author: "Angelique_sa_sa",
        created: 1793207167.267,
        ups: 1,
        num_comments: 0,
        permalink:
          "/user/Angelique_sa_sa/comments/1xhty0g/nomes_curiosos_registrados_no_brasil/",
        url: "https://v.redd.it/ua8mbx68dexh1",
        crosspost_parent_list: [
          {
            name: "t3_1xe5su4",
            title: "Nomes curiosos registrados no Brasil",
            subreddit: "interessantepacaralho",
            sr_detail: {
              community_icon: parent.subreddit.styles.icon,
              icon_img: "",
              over18: false,
            },
            author: "Infamous_Bit_02",
            created: 1792839817.164,
            ups: 256,
            num_comments: 37,
            permalink:
              "/r/interessantepacaralho/comments/1xe5su4/nomes_curiosos_registrados_no_brasil/",
            url: "https://v.redd.it/ua8mbx68dexh1",
            post_hint: "hosted:video",
            is_video: true,
            media: {
              reddit_video: {
                hls_url: parent.media.streaming.hlsUrl,
                fallback_url: parent.media.download.url,
                width: 720,
                height: 1280,
                is_gif: false,
              },
            },
            preview: jsonPreview(parent.media.still),
          },
        ],
      }),
    );
    expect(post.community).toMatchObject({
      name: "u_Angelique_sa_sa",
      handle: "r/u_Angelique_sa_sa",
    });
    expect(post.permalinkRoute.params.permalink).toBe(
      "/user/Angelique_sa_sa/comments/1xhty0g/nomes_curiosos_registrados_no_brasil/",
    );
    expect(post.media[0]).toMatchObject({
      kind: "video",
      url: parent.media.download.url,
    });
  });

  it("a gif: a silent looping video of its MP4", () => {
    const n = node("t3_1xhcmnl");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhcmnl",
        title:
          "Just pulled this from a Republican commercial, I feel it has so many good applications.",
        subreddit: "gifs",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: n.subreddit.styles.legacyIcon.url,
          over18: false,
        },
        author: "ImMonkeyFoodIfIDontL",
        created: 1793155536.946,
        ups: 4594,
        num_comments: 383,
        permalink:
          "/r/gifs/comments/1xhcmnl/just_pulled_this_from_a_republican_commercial_i/",
        url: "https://i.redd.it/n706foh1g4yh1.gif",
        post_hint: "image",
        preview: jsonPreview(n.media.still, {
          variants: { mp4: { source: px(n.media.animated.mp4_source) } },
        }),
      }),
    );
    expect(post.media[0]).toMatchObject({
      kind: "video",
      url: n.media.animated.mp4_source.url,
      isGif: true,
      width: 800,
      height: 450,
    });
  });

  it("a redgifs embed Reddit transcoded, as JSON's reddit_video_preview", () => {
    const n = node("t3_1xhty0f");
    // A GIF clip plays its 720p MP4 (of 220p to 1080p), not the largest.
    const largest = n.media.packagedMedia.playbackMp4s.permutations.find(
      (p: any) => p.source.dimensions.height === 720,
    ).source.url;
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhty0f",
        title: "NSFW sample post 2",
        subreddit: "nsfw_sample_sub2",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: "",
          over18: true,
        },
        author: "nsfw_sample_user2",
        created: 1793207167.253,
        ups: 2,
        num_comments: 1,
        over_18: true,
        permalink: "/r/nsfw_sample_sub2/comments/1xhty0f/nsfw_sample_post_2/",
        url: "https://www.redgifs.com/watch/halfanyjanenschia",
        post_hint: "rich:video",
        // JSON puts Reddit's transcode here, not in media.reddit_video.
        preview: {
          ...jsonPreview(n.media.still),
          reddit_video_preview: {
            hls_url: n.media.streaming.hlsUrl,
            fallback_url: largest,
            width: 1920,
            height: 1080,
            is_gif: true,
          },
        },
      }),
    );
    expect(post.media[0]).toMatchObject({
      kind: "video",
      hlsUrl: rawPlaylist(n.media.streaming.hlsUrl),
      isGif: true,
      isNSFW: true,
    });
    expect(post.externalLink).toBeUndefined();
  });

  it("a GIF clip takes the largest MP4 at or below 720p, by its short side", () => {
    const n = node("t3_1xhty0f");
    const perms = n.media.packagedMedia.playbackMp4s.permutations;
    const at = (h: number) =>
      perms.find((p: any) => p.source.dimensions.height === h).source.url;
    const clip = (permutations: any[], isGif = true) =>
      mapGqlPost({
        ...n,
        media: {
          ...n.media,
          streaming: { ...n.media.streaming, isGif },
          packagedMedia: { playbackMp4s: { permutations } },
        },
      }).media[0];
    expect(clip(perms)).toMatchObject({
      url: at(720),
      hlsUrl: rawPlaylist(n.media.streaming.hlsUrl),
      isGif: true,
    });
    // Order doesn't matter.
    expect(clip([...perms].reverse()).url).toBe(at(720));
    // A portrait clip is 720 wide at "1280p".
    const portrait = perms.map((p: any) => ({
      source: {
        ...p.source,
        dimensions: {
          width: p.source.dimensions.height,
          height: p.source.dimensions.width,
        },
      },
    }));
    expect(clip(portrait).url).toBe(at(720));
    // Nothing that small: the smallest there is.
    const big = perms.filter((p: any) => p.source.dimensions.height > 720);
    expect(clip(big).url).toBe(at(1080));
    expect(
      clip([
        ...big,
        {
          source: {
            ...big[0].source,
            url: "https://x/2k.mp4",
            dimensions: { width: 2560, height: 1440 },
          },
        },
      ]).url,
    ).toBe(at(1080));
    // A full video keeps the largest.
    expect(clip(perms, false).url).toBe(at(1080));
  });

  it("a YouTube embed: the link, and its still (as on JSON)", () => {
    const n = node("t3_1xhp6f9");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhp6f9",
        title:
          "Trump Jr. spent time with Kremlin-linked oligarch, among other scandals in new report",
        subreddit: "videos",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: n.subreddit.styles.legacyIcon.url,
          over18: false,
        },
        author: "AdSpecialist6598",
        created: 1793196723.831,
        ups: 756,
        num_comments: 11,
        permalink:
          "/r/videos/comments/1xhp6f9/trump_jr_spent_time_with_kremlinlinked_oligarch/",
        url: "https://www.youtube.com/watch?v=bc-eWoigu4A",
        post_hint: "rich:video",
        preview: jsonPreview(n.media.still),
      }),
    );
    expect(post.media.map((m) => m.kind)).toEqual(["image"]);
    expect(post.externalLink).toBe(
      "https://www.youtube.com/watch?v=bc-eWoigu4A",
    );
  });

  it("a link with a preview: the link, and its image", () => {
    const n = node("t3_1xhcsn9");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhcsn9",
        title: n.postTitle,
        subreddit: "todayilearned",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: n.subreddit.styles.legacyIcon.url,
          over18: false,
        },
        author: "haddock420",
        created: 1793156042.373,
        ups: 43216,
        num_comments: 592,
        permalink:
          "/r/todayilearned/comments/1xhcsn9/til_adam_devine_was_hit_by_a_cement_truck_at_age/",
        url: "https://en.wikipedia.org/wiki/Adam_DeVine#Early_life",
        post_hint: "link",
        preview: jsonPreview(n.media.still),
      }),
    );
    expect(post.externalLink).toBe(
      "https://en.wikipedia.org/wiki/Adam_DeVine#Early_life",
    );
    expect(post.media.map((m) => m.kind)).toEqual(["image"]);
  });

  it("an image hosted elsewhere is the image, not a link", () => {
    const n = node("t3_1xhty0y");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhty0y",
        title: n.postTitle,
        subreddit: "StiatiCa",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: "",
          over18: false,
        },
        author: "epovesti",
        created: 1793207168.135,
        ups: 1,
        num_comments: 0,
        permalink: n.permalink,
        url: "https://stiati.ro/wp-content/uploads/stiati/2026/10/fact_6ae21862ebb51.png",
        post_hint: "image",
        preview: jsonPreview(n.media.still),
      }),
    );
    expect(post.externalLink).toBeUndefined();
    expect(post.media[0].kind).toBe("image");
  });

  it("a poll, with no total while it's open", () => {
    const n = node("t3_1xhtl0t");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhtl0t",
        title: "Who would you rather sit next to on a subway?",
        subreddit: "polls",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: "",
          over18: false,
        },
        author: "Zoloft2026",
        created: 1793206419.396,
        ups: 0,
        num_comments: 11,
        is_self: true,
        permalink:
          "/r/polls/comments/1xhtl0t/who_would_you_rather_sit_next_to_on_a_subway/",
        url: "https://www.reddit.com/r/polls/comments/1xhtl0t/who_would_you_rather_sit_next_to_on_a_subway/",
        link_flair_text: "📊 Demographics",
        link_flair_background_color: "#0079D3",
        link_flair_text_color: "light",
        // JSON would show the running total; gql has none, and no counts
        // until the poll closes or you vote.
        poll_data: {
          options: n.poll.options.map((o: any) => ({ id: o.id, text: o.text })),
          voting_end_timestamp: 1793465619437,
          user_selection: null,
        },
      }),
    );
    // Hidden tallies are an unknown total, not "0 votes".
    expect(post.poll?.totalVotes).toBeUndefined();
    expect(post.poll).toMatchObject({
      endsAt: 1793465619437,
      userSelection: undefined,
    });
    expect(post.poll?.options[0]).toEqual({
      id: "33661494",
      text: "Chinese Man 👨",
      voteCount: undefined,
    });
  });

  it("a poll with its tallies shown totals them", () => {
    const n = node("t3_1xhtl0t");
    const counts = [7, 0, 3];
    const post = mapGqlPost({
      ...n,
      poll: {
        ...n.poll,
        selectedOptionId: n.poll.options[0].id,
        options: n.poll.options.map((o: any, i: number) => ({
          ...o,
          voteCount: counts[i] ?? 1,
        })),
      },
    });
    const total = n.poll.options.reduce(
      (t: number, _o: unknown, i: number) => t + (counts[i] ?? 1),
      0,
    );
    expect(post.poll?.totalVotes).toBe(total);
    expect(post.poll?.options[1].voteCount).toBe(0);
  });

  it("a post its author deleted", () => {
    const n = node("t3_1xhty0t");
    const post = mapGqlPost(n);
    expect(post).toEqual(
      json({
        name: "t3_1xhty0t",
        title: "what uni course are you doing/ thinking of and why",
        subreddit: "6thForm",
        sr_detail: {
          community_icon: n.subreddit.styles.icon,
          icon_img: "",
          over18: false,
        },
        author: "[deleted]",
        created: 1793207167.783,
        num_comments: 0,
        removed_by_category: "deleted",
        is_self: true,
        selftext: "[deleted]",
        // No permalink on gql, so no slug.
        permalink: "/r/6thForm/comments/1xhty0t/",
        url: "https://www.reddit.com/r/6thForm/comments/1xhty0t/",
      }),
    );
    expect(post.author.username).toBe("[deleted]");
    expect(post.isRemoved).toBe(true);
    expect(post.body.markdown).toBe("[deleted]");
  });

  it("removed posts: by a mod, by Reddit, and taken down", () => {
    const mod = node("t3_1xhty06");
    expect(mapGqlPost(mod)).toEqual(
      json({
        name: "t3_1xhty06",
        title: "Great tech gifts under $50 (U.S.) for Christmas",
        subreddit: "pcmasterrace",
        sr_detail: {
          community_icon: mod.subreddit.styles.icon,
          icon_img: mod.subreddit.styles.legacyIcon.url,
          over18: false,
        },
        author: "Forsaken-Driver8868",
        created: 1793207166.841,
        ups: 1,
        num_comments: 0,
        removed_by_category: "moderator",
        is_self: true,
        // gql sends "", JSON "[removed]".
        selftext: "[removed]",
        permalink: mod.permalink,
        url: mod.url,
        link_flair_text: "Discussion",
        link_flair_background_color: "#0000FF",
        link_flair_text_color: "light",
      }),
    );

    // An image Reddit removed has no media left, only its i.redd.it URL.
    const image = node("t3_1xhty0q");
    const removed = mapGqlPost(image);
    expect(removed).toEqual(
      json({
        name: "t3_1xhty0q",
        title: "[WTS] MONTAGNE DISCOVERY SETS 🛒📦(DECANT)",
        subreddit: "MontagneParfums",
        sr_detail: {
          community_icon: image.subreddit.styles.icon,
          icon_img: "",
          over18: false,
        },
        author: "Eelums86",
        created: 1793207167.672,
        ups: 1,
        num_comments: 1,
        removed_by_category: "reddit",
        permalink: image.permalink,
        url: "https://i.redd.it/4chc7c7kp8yh1.jpeg",
        link_flair_text: "WTS",
        link_flair_background_color: "#DADADA",
      }),
    );
    expect(removed.media).toEqual([
      {
        kind: "image",
        url: "https://i.redd.it/4chc7c7kp8yh1.jpeg",
        isNSFW: false,
      },
    ]);
    expect(removed.isRemoved).toBe(true);

    const takedown = mapGqlPost(node("t3_1xhty0l"));
    expect(takedown).toMatchObject({
      isRemoved: true,
      interactionStatus: "locked",
      body: {
        markdown: expect.stringMatching(/^\[ Removed by Reddit on account of/),
      },
    });
  });

  it("an ad is left out, every other profile post kept", () => {
    const ad = node("t3_1xh1xls");
    expect(ad.callToAction).toBe("Shop Now");
    expect(isShownGqlPost(ad)).toBe(false);
    // Every profile post has the field; only an ad sets it.
    const profilePost = node("t3_1xhty0g");
    expect(profilePost.callToAction).toBeNull();
    expect(isShownGqlPost(profilePost)).toBe(true);

    const ids = (nodes: any[]) => mapGqlPostNodes(nodes).map((p) => p.dedupKey);
    expect(ids(variety)).toEqual([
      "t3_1x65iks",
      "t3_1xhfx4e",
      "t3_1xhsecz",
      "t3_1xgw6np",
      "t3_1xhsu7s",
      "t3_1xhjjva",
      "t3_1xhcsn9",
      "t3_1xhcmnl",
      "t3_1xhp6f9",
      "t3_1xhtl0t",
      "t3_3dautm",
      "t3_1xhdwz4",
      "t3_1xhcpvv",
    ]);
    // Nulls (unavailable ids) are left out; the deleted post stays.
    expect(ids(sequential)).toHaveLength(12);
    expect(ids(sequential)).toContain("t3_1xhty0t");
    expect(ids(sequential)).toContain("t3_1xhty0g");
  });
});

describe("mapGqlPost details", () => {
  it("an admin's archived post, a locked edited one, an NSFW post in an SFW sub", () => {
    expect(mapGqlPost(node("t3_3dautm"))).toMatchObject({
      interactionStatus: "archived",
      ext: { distinguished: "admin" },
      author: { username: "spez" },
    });
    expect(mapGqlPost(node("t3_1xhdwz4"))).toMatchObject({
      interactionStatus: "locked",
      createdAt: 1793159538525,
      editedAt: 1793160500342,
      flair: { text: "New, what is it?", backgroundColor: "#D2D02D" },
    });
    expect(mapGqlPost(node("t3_1xhcpvv"))).toMatchObject({
      isNSFW: true,
      community: { name: "AskReddit", nsfw: false },
      media: [],
    });
  });

  it("keeps a suspended author's name, and an emoji flair's words", () => {
    const post = mapGqlPost(node("t3_1xhty0o"));
    expect(node("t3_1xhty0o").authorInfo.__typename).toBe(
      "UnavailableRedditor",
    );
    expect(post.author.username).toBe("nsfw_sample_user4");
    expect(post.community.icon).toBeUndefined();
    expect(mapGqlPost(node("t3_1xhty0s")).flair?.text).toBe("My Room");
  });

  it("reads the vote and save state a signed-in account would see", () => {
    const base = node("t3_1xhfx4e");
    expect(
      mapGqlPost({ ...base, voteState: "UP", isSaved: true }),
    ).toMatchObject({ userVote: Vote.Up, saved: true });
    expect(mapGqlPost({ ...base, voteState: "DOWN" }).userVote).toBe(Vote.Down);
    expect(mapGqlPost(base)).toMatchObject({
      userVote: Vote.None,
      saved: false,
    });
  });

  it("offers mod tools from the subreddit's modPermissions only", () => {
    const base = node("t3_1xhfx4e");
    const mod = (patch: object) =>
      mapGqlPost({ ...base, ...patch }).canModerate;
    // moderationInfo may be filled in for any signed-in viewer.
    expect(mod({ moderationInfo: { verdict: null, reports: [] } })).toBe(false);
    expect(
      mod({
        subreddit: {
          ...base.subreddit,
          modPermissions: { isAllAllowed: true },
        },
      }),
    ).toBe(true);
    // A permissions object that grants nothing is not a moderator.
    expect(
      mod({
        subreddit: {
          ...base.subreddit,
          modPermissions: { isAllAllowed: false, isPostsAllowed: false },
        },
      }),
    ).toBe(false);
    expect(
      mod({ subreddit: { ...base.subreddit, modPermissions: null } }),
    ).toBe(false);
  });

  it("gives back raw text and URLs unchanged, though mapPost decodes them", () => {
    // gql strings are raw. Decoded as they are, "&para=" would turn into "¶=".
    const base = node("t3_1xhfx4e");
    const url = "https://preview.redd.it/x.jpeg?width=640&para=1&not=2&amp;s=3";
    const media = (u: string) => ({
      url: u,
      dimensions: { width: 1, height: 1 },
    });
    const post = mapGqlPost({
      ...base,
      postTitle: "Tom &amp; Jerry <3 &para;",
      flair: { text: "R&amp;D", textColor: "DARK", template: {} },
      media: {
        typeHint: "IMAGE",
        still: { source: media(url), small: media(url) },
      },
    });
    expect(post.title).toBe("Tom &amp; Jerry <3 &para;");
    expect(post.flair?.text).toBe("R&amp;D");
    expect(post.media[0].url).toBe(url);
    expect(post.media[0].thumbnailUrl).toBe(url);
  });

  it("rebuilds JSON's t3 data", () => {
    const raw = gqlPostToRaw(node("t3_1xhfx4e"));
    expect(raw).toMatchObject({
      name: "t3_1xhfx4e",
      id: "1xhfx4e",
      created: 1793166384.861,
      edited: false,
      likes: null,
      subreddit_id: "t5_2qh0u",
      subreddit_name_prefixed: "r/pics",
      domain: "i.redd.it",
      upvote_ratio: expect.any(Number),
    });
    expect(gqlPostToRaw(node("t3_1xhty0g")).crosspost_parent).toBe(
      "t3_1xe5su4",
    );
  });

  it("doesn't nest a post that names itself as its crosspost root", () => {
    const base = node("t3_1xhfx4e");
    const post = mapGqlPost({ ...base, crosspostRoot: { post: base } });
    expect(post.ext).toMatchObject({ crossPost: undefined });
  });
});

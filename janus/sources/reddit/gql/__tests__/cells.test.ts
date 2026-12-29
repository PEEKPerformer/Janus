import { Vote } from "../../../../core/vote";
import { rawPlaylist } from "../../mappers/shared";
import { partialPostFromCellGroup } from "../mappers/cells";
import { loadGqlFixture } from "../testing/fixtures";

const ROOTS: Record<string, string> = {
  SubredditFeedSdui: "subredditV3",
  PopularFeedSdui: "popularV3",
  AllFeedSdui: "allV3",
  HomeFeedSdui: "homeV3",
  CustomFeedSdui: "customFeedV3",
};
const groupsOf = (file: string): any[] =>
  JSON.parse(loadGqlFixture(file)).data[
    ROOTS[file.split("-")[0]]
  ].elements.edges.map((e: any) => e.node);
const group = (file: string, id: string) =>
  groupsOf(file).find((g) => g.groupId === id);

describe("partialPostFromCellGroup", () => {
  it("builds every post group of every feed, marked partial", () => {
    const feeds: [string, string | undefined][] = [
      ["SubredditFeedSdui-pics-hot", "pics"],
      ["SubredditFeedSdui-pics-hot-page2", "pics"],
      ["SubredditFeedSdui-polls-new", "polls"],
      ["SubredditFeedSdui-gifs-top-week", "gifs"],
      ["SubredditFeedSdui-videos-rising", "videos"],
      ["SubredditFeedSdui-announcements-controversial-all", "announcements"],
      ["SubredditFeedSdui-AskReddit-best", "AskReddit"],
      ["PopularFeedSdui-hot", undefined],
      ["AllFeedSdui-top-day", undefined],
      ["HomeFeedSdui-best-guest", undefined],
      ["CustomFeedSdui-new", undefined],
    ];
    for (const [file, sub] of feeds)
      for (const g of groupsOf(file)) {
        const post = partialPostFromCellGroup(g, sub);
        const isPost =
          g.__typename === "CellGroup" &&
          !g.adPayload &&
          /^t3_/.test(g.groupId ?? "");
        expect([file, g.groupId ?? g.id, !!post]).toEqual([
          file,
          g.groupId ?? g.id,
          isPost,
        ]);
        if (!post) continue;
        expect(post.dedupKey).toBe(g.groupId);
        expect(post.ext).toMatchObject({ source: "reddit", partial: true });
        expect(post.title).not.toBe("");
        expect(post.permalinkRoute.params.permalink).toBe(
          `/r/${post.community.name}/comments/${g.groupId.slice(3)}/`,
        );
        if (sub) expect(post.community.name).toBe(sub);
      }
  });

  it("a pinned mod post on a subreddit feed: its preview text, not markdown", () => {
    const post = partialPostFromCellGroup(
      group("SubredditFeedSdui-pics-hot", "t3_1x65iks"),
      "pics",
    )!;
    expect(post).toMatchObject({
      id: "reddit:www.reddit.com:post:t3_1x65iks",
      title: "Enter the Pics Halloween Photo Contest!",
      author: { username: "tragopanic" },
      // On a subreddit feed the metadata icon is the author's avatar.
      community: { name: "pics", icon: undefined },
      createdAt: 1792018110525,
      score: 24,
      commentCount: 34,
      userVote: Vote.None,
      isStickied: true,
      ext: { distinguished: "moderator", partial: true },
      flair: { text: "Contest" },
      media: [],
    });
    expect(post.body.markdown).toBeUndefined();
    expect(post.body.text).toMatch(/^It's a Halloween Photo Contest!/);
  });

  it("an image, a gallery's pages in order, a crosspost with no parent", () => {
    const image = partialPostFromCellGroup(
      group("SubredditFeedSdui-pics-hot", "t3_1xhfx4e"),
      "pics",
    )!;
    const path =
      "https://preview.redd.it/yco4mtlac5yh1.jpeg?width=1080&auto=webp&s=aa7d9a4078153db15615e0d92f2493c1f6c4b68a";
    expect(image.media).toEqual([
      {
        kind: "image",
        url: path,
        width: 1080,
        height: 1502,
        aspectRatio: 1080 / 1502,
        thumbnailUrl: path,
        variants: [{ uri: path, width: 1080, height: 1502 }],
        isNSFW: false,
      },
    ]);
    expect(image.externalLink).toBeUndefined();

    const gallery = partialPostFromCellGroup(
      group("SubredditFeedSdui-pics-hot-page2", "t3_1xgurg8"),
      "pics",
    )!;
    expect(gallery.media.map((m) => m.kind)).toEqual(Array(6).fill("gallery"));
    expect(gallery.media[0].url).toMatch(
      /^https:\/\/preview\.redd\.it\/x6xcglvex0yh1\.png/,
    );
    expect(gallery.media[5].url).toMatch(/8fwmxkvex0yh1\.jpeg/);

    const crosspost = partialPostFromCellGroup(
      group("SubredditFeedSdui-pics-hot-page2", "t3_1xhsu7s"),
      "pics",
    )!;
    expect(crosspost.media).toEqual([]);
    expect(crosspost.ext).toMatchObject({
      partial: true,
      crossPost: undefined,
    });
  });

  it("a v.redd.it video plays its HLS playlist under its poster", () => {
    const g = group("PopularFeedSdui-hot", "t3_1xhjjva");
    const video = g.cells.find((c: any) => c.__typename === "LegacyVideoCell");
    const post = partialPostFromCellGroup(g)!;
    expect(post.media).toHaveLength(1);
    expect(post.media[0]).toMatchObject({
      kind: "video",
      url: rawPlaylist(video.media.path),
      hlsUrl: rawPlaylist(video.media.path),
      width: 720,
      height: 1280,
      thumbnailUrl: video.preview.path,
    });
    expect(post.media[0].isGif).toBeUndefined();
  });

  it("a gif plays its MP4, silent and looping", () => {
    const g = group("SubredditFeedSdui-gifs-top-week", "t3_1xhcmnl");
    const video = g.cells.find((c: any) => c.__typename === "LegacyVideoCell");
    const post = partialPostFromCellGroup(g, "gifs")!;
    expect(post.media).toEqual([
      expect.objectContaining({
        kind: "video",
        url: video.media.path,
        isGif: true,
        width: 720,
        height: 405,
        thumbnailUrl: video.preview.path,
      }),
    ]);
  });

  it("a YouTube video links to it under its still, as the full post does", () => {
    const post = partialPostFromCellGroup(
      group("SubredditFeedSdui-videos-rising", "t3_1xhrbli"),
      "videos",
    )!;
    expect(post.media.map((m) => m.kind)).toEqual(["image"]);
    expect(post.media[0].url).toMatch(/^https:\/\/external-preview\.redd\.it/);
    expect(post.externalLink).toBe(
      "https://www.youtube.com/watch?v=yJyQXGynwsg",
    );
  });

  it("a link: its address and thumbnail; a self post's thumbnail is left out", () => {
    const link = partialPostFromCellGroup(
      group("AllFeedSdui-top-day", "t3_1xhcsn9"),
    )!;
    expect(link.externalLink).toBe(
      "https://en.wikipedia.org/wiki/Adam_DeVine#Early_life",
    );
    expect(link.media.map((m) => [m.kind, m.width])).toEqual([["image", 140]]);
    expect(link.title).toMatch(/^TIL Adam DeVine/);

    // A self post with an inline image gets a 140 px CellMedia thumbnail.
    const self = partialPostFromCellGroup(
      group("SubredditFeedSdui-announcements-controversial-all", "t3_pbmy5y"),
      "announcements",
    )!;
    expect(self).toMatchObject({
      title: "Debate, dissent, and protest on Reddit",
      media: [],
      externalLink: undefined,
      interactionStatus: "locked",
      ext: { distinguished: "admin" },
    });
    expect(self.body.text).toMatch(/^Hey everyone/);
  });

  it("a title-only post has no body", () => {
    const post = partialPostFromCellGroup(
      group("SubredditFeedSdui-AskReddit-best", "t3_1xa1fgb"),
      "AskReddit",
    )!;
    expect(post.body).toEqual({});
    expect(post.media).toEqual([]);
  });

  it("names the community from the row on mixed feeds, with its icon", () => {
    const post = partialPostFromCellGroup(
      group("HomeFeedSdui-best-guest", "t3_1xgxl5y"),
    )!;
    expect(post.community).toMatchObject({
      name: "marvelcirclejerk",
      handle: "r/marvelcirclejerk",
    });
    expect(post.community.icon).toMatch(
      /^https:\/\/styles\.redditmedia\.com\/t5_31ptj\/[^?]+$/,
    );
    expect(post.author.username).toBe("Gabrielhrd");

    // A profile post on a mixed feed is in the profile's community.
    const g = group("PopularFeedSdui-hot", "t3_1xhr4jr");
    const profileRow = {
      ...g,
      cells: g.cells.map((c: any) =>
        c.__typename === "MetadataCell"
          ? { ...c, detailsString: "u/someone", detailsLink: "someone" }
          : c,
      ),
    };
    expect(partialPostFromCellGroup(profileRow)!.community).toMatchObject({
      name: "u_someone",
      icon: undefined,
    });
  });

  it("reads the NSFW and spoiler marks and the vote", () => {
    const g = group("SubredditFeedSdui-AskReddit-best", "t3_1xhbf0p");
    const marked = {
      ...g,
      cells: [
        ...g.cells.map((c: any) =>
          c.__typename === "ActionCell" ? { ...c, voteState: "UP" } : c,
        ),
        { __typename: "IndicatorsCell", indicators: ["NSFW", "SPOILER"] },
      ],
    };
    expect(partialPostFromCellGroup(marked, "AskReddit")).toMatchObject({
      isNSFW: true,
      isSpoiler: true,
      userVote: Vote.Up,
    });
  });

  it("is undefined for anything that isn't a post's row", () => {
    const all = groupsOf("AllFeedSdui-top-day");
    expect(all[0].groupId).toBe("sortcell");
    expect(partialPostFromCellGroup(all[0])).toBeUndefined();
    // The ad: adPayload set, AdMetadataCell.
    expect(partialPostFromCellGroup(all[2])).toBeUndefined();
    const carousel = groupsOf("SubredditFeedSdui-AskReddit-best")[1];
    expect(carousel.__typename).toBe(
      "CarouselCommunityRecommendationsFeedUnit",
    );
    expect(partialPostFromCellGroup(carousel, "AskReddit")).toBeUndefined();
    expect(partialPostFromCellGroup(undefined)).toBeUndefined();
    // No metadata row and no feed subreddit: nowhere to put it.
    const row = group("SubredditFeedSdui-pics-hot", "t3_1xhfx4e");
    expect(partialPostFromCellGroup({ ...row, cells: [] })).toBeUndefined();
  });
});

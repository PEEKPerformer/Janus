import React from "react";
import { Dimensions, StyleSheet } from "react-native";
import {
  act,
  render,
  fireEvent,
  screen,
  within,
} from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import * as Reanimated from "react-native-reanimated";
import { PostCard } from "../components/PostCard";
import { SPRING } from "../motion";
import type { Post } from "../../core/model";
import { Vote } from "../../core/vote";
import * as links from "../links";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { __resetOffline, __setOffline } from "../../app/offline";
import { isSeen, markSeen, markUnseen } from "../../app/seenPosts";
import { beginPack, clearPack, upsertPackedItem } from "../../app/offlinePack";

const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const linkPost = mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world");

describe("PostCard", () => {
  it("renders title, community, score, comments and author", () => {
    render(<PostCard post={imagePost} onPress={() => {}} />);
    // Card is one accessibility element (composed label); header/footer text is
    // visible to sighted users but hidden from the a11y tree, so query with
    // includeHiddenElements to assert the visual content.
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(screen.getByText("technology", opts)).toBeTruthy(); // local handle
    expect(screen.getByText("321 points", opts)).toBeTruthy(); // score (non-vote stat)
    expect(screen.getByText("12", opts)).toBeTruthy(); // comment count
    expect(screen.getByText("alice", opts)).toBeTruthy(); // author
  });

  it("calls onPress when tapped, with a descriptive accessibility label", () => {
    const onPress = jest.fn();
    render(<PostCard post={imagePost} onPress={onPress} />);
    // Composed label includes community, title, points, comments and author.
    fireEvent.press(
      screen.getByLabelText(/A local image post.*points.*comments.*by alice/),
    );
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("shows the instance-qualified handle for a federated community", () => {
    render(<PostCard post={linkPost} onPress={() => {}} />);
    expect(
      screen.getByText("news@beehaw.org", { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it("with the origin tag shown, drops the @home from the name (no duplicate)", () => {
    render(<PostCard post={linkPost} onPress={() => {}} showSource />);
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("news", opts)).toBeTruthy();
    expect(screen.getByText("beehaw.org", opts)).toBeTruthy();
    expect(screen.queryByText("news@beehaw.org", opts)).toBeNull();
  });

  it("compact mode still renders all the key fields (title, handle, score, comments, author)", () => {
    render(<PostCard post={imagePost} onPress={() => {}} compact />);
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(screen.getByText("technology", opts)).toBeTruthy();
    expect(screen.getByText("321 points", opts)).toBeTruthy();
    expect(screen.getByText("12", opts)).toBeTruthy();
    expect(screen.getByText("alice", opts)).toBeTruthy();
  });

  it("showSource attributes a post to its actual instance, not generic 'lemmy'", () => {
    render(<PostCard post={imagePost} onPress={() => {}} compact showSource />);
    // imagePost was mapped with instance "lemmy.world" — that's the attribution.
    expect(
      screen.getByText("lemmy.world", { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it("opens the image viewer (not the post) when a thumbnail is tapped", () => {
    const onPress = jest.fn();
    const onOpenImage = jest.fn();
    render(
      <PostCard
        post={imagePost}
        onPress={onPress}
        onOpenImage={onOpenImage}
        compact
      />,
    );
    fireEvent.press(screen.getByLabelText(/View image/));
    expect(onOpenImage).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringMatching(/^https?:\/\//)]),
      0,
      // The thumbnail already on screen is the viewer's placeholder.
      [expect.stringMatching(/thumbnail=\d+&format=webp$/)],
    );
    expect(onPress).not.toHaveBeenCalled(); // tapping the image must not open the post
  });

  it("passes captions, links and alt text on to the viewer", () => {
    const onOpenImage = jest.fn();
    const post = {
      ...imagePost,
      media: [{ ...imagePost.media[0], caption: "Before", alt: "A shed" }],
    };
    render(
      <PostCard post={post} onPress={() => {}} onOpenImage={onOpenImage} />,
    );
    fireEvent.press(screen.getByLabelText(/View image/));
    expect(onOpenImage.mock.calls[0][3]).toMatchObject({
      captions: ["Before"],
      alts: ["A shed"],
    });
  });

  it("a link post (even with a preview image) clicks through to the link, not the viewer", () => {
    const onOpenImage = jest.fn();
    const spy = jest.spyOn(links, "openLink").mockResolvedValue(true);
    // imagePost has image media; adding externalLink makes it a link-with-preview.
    const linkWithPreview = {
      ...imagePost,
      externalLink: "https://example.com/story",
    };
    render(
      <PostCard
        post={linkWithPreview}
        onPress={() => {}}
        onOpenImage={onOpenImage}
        compact
      />,
    );
    fireEvent.press(screen.getByLabelText("Open link"));
    expect(spy).toHaveBeenCalledWith("https://example.com/story");
    expect(onOpenImage).not.toHaveBeenCalled(); // must NOT open the image viewer
    spy.mockRestore();
  });

  it("renders a tappable video player for a video post (comfortable)", () => {
    const videoPost = {
      ...imagePost,
      media: [
        {
          kind: "video" as const,
          url: "https://v.redd.it/abc/DASH_720.mp4",
          hlsUrl: "https://v.redd.it/abc/HLSPlaylist.m3u8",
          thumbnailUrl: "https://i.redd.it/abc.jpg",
          aspectRatio: 1.0,
          isNSFW: false,
        },
      ],
    };
    render(<PostCard post={videoPost} onPress={() => {}} />);
    expect(screen.getByLabelText("Play video")).toBeTruthy();
  });

  it("renders poll options and tally in the feed card", () => {
    const pollPost = {
      ...imagePost,
      media: [],
      poll: {
        options: [
          { id: "a", text: "Cats", voteCount: 7 },
          { id: "b", text: "Dogs", voteCount: 3 },
        ],
        totalVotes: 10,
        closed: true,
        userSelection: "a",
      },
    };
    render(<PostCard post={pollPost} onPress={() => {}} />);
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("Cats", opts)).toBeTruthy();
    expect(screen.getByText("Dogs", opts)).toBeTruthy();
    expect(screen.getByText("10 votes · Final results", opts)).toBeTruthy();
  });

  it("an open poll with hidden tallies shows no vote count", () => {
    const pollPost = {
      ...imagePost,
      media: [],
      poll: {
        options: [
          { id: "a", text: "Cats" },
          { id: "b", text: "Dogs" },
        ],
        closed: false,
      },
    };
    render(<PostCard post={pollPost} onPress={() => {}} />);
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("Open poll", opts)).toBeTruthy();
    expect(screen.queryByText(/votes?\b/, opts)).toBeNull();
    expect(screen.queryByText(/%$/, opts)).toBeNull();
  });

  it("a poll with tallies but no total shares them out by their sum", () => {
    const pollPost = {
      ...imagePost,
      media: [],
      poll: {
        options: [
          { id: "a", text: "Cats", voteCount: 3 },
          { id: "b", text: "Dogs", voteCount: 1 },
        ],
        closed: true,
      },
    };
    render(<PostCard post={pollPost} onPress={() => {}} />);
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("75%", opts)).toBeTruthy();
    expect(screen.getByText("4 votes · Final results", opts)).toBeTruthy();
  });

  it("renders a crosspost's original as a nested card and opens it on tap", () => {
    const original: any = {
      ...imagePost,
      id: "reddit:www.reddit.com:post:orig",
      title: "The original post",
      community: { ...imagePost.community, handle: "r/pics" },
      ext: { source: "reddit" },
    };
    const wrapper: any = {
      ...imagePost,
      id: "reddit:www.reddit.com:post:xpost",
      title: "Look at this",
      media: [],
      ext: { source: "reddit", crossPost: original },
    };
    const onOpenPost = jest.fn();
    render(
      <PostCard post={wrapper} onPress={() => {}} onOpenPost={onOpenPost} />,
    );
    const opts = { includeHiddenElements: true } as const;
    expect(screen.getByText("Crossposted from r/pics", opts)).toBeTruthy();
    expect(screen.getByText("The original post", opts)).toBeTruthy();
    fireEvent.press(screen.getByLabelText(/Crossposted from r\/pics/));
    expect(onOpenPost).toHaveBeenCalledWith(original);
  });

  it("a compact crosspost's picture opens the original, blurred by its flags", () => {
    const original = {
      ...imagePost,
      id: "reddit:www.reddit.com:post:orig",
      isNSFW: true,
    } as Post;
    const wrapper = {
      ...imagePost,
      id: "reddit:www.reddit.com:post:xpost",
      media: [],
      ext: { source: "reddit", crossPost: original },
    } as unknown as Post;
    const onOpenPost = jest.fn();
    render(
      <PostCard
        post={wrapper}
        onPress={() => {}}
        onOpenPost={onOpenPost}
        compact
      />,
    );
    const blurred = screen.UNSAFE_root.findAll(
      (n: { type: unknown; props: Record<string, any> }) =>
        typeof n.type === "string" && "blurRadius" in n.props,
    )[0];
    expect(blurred.props.blurRadius).toBeGreaterThan(0);
    // It used to do nothing at all.
    fireEvent.press(screen.getByLabelText("Open original post"));
    expect(onOpenPost).toHaveBeenCalledWith(original);
  });

  it("compact video thumb opens the post on tap", () => {
    const onPress = jest.fn();
    const videoPost = {
      ...imagePost,
      media: [
        {
          kind: "video" as const,
          url: "https://v.redd.it/abc/DASH_720.mp4",
          hlsUrl: "https://v.redd.it/abc/HLSPlaylist.m3u8",
          thumbnailUrl: "https://i.redd.it/abc.jpg",
          isNSFW: false,
        },
      ],
    };
    render(<PostCard post={videoPost} onPress={onPress} compact />);
    fireEvent.press(screen.getByLabelText("Play video"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
  it("long-press opens the menu in both densities", () => {
    for (const compact of [true, false]) {
      const onLongPress = jest.fn();
      const view = render(
        <PostCard
          post={imagePost}
          onPress={() => {}}
          onLongPress={onLongPress}
          compact={compact}
        />,
      );
      fireEvent(
        screen.getByLabelText(/A local image post.*by alice/),
        "longPress",
      );
      expect(onLongPress).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it("a long press ticks as it takes", () => {
    const tick = jest.spyOn(Haptics, "impactAsync");
    render(
      <PostCard post={imagePost} onPress={() => {}} onLongPress={() => {}} />,
    );
    const card = screen.getByLabelText(/A local image post.*by alice/);
    fireEvent.press(card);
    expect(tick).not.toHaveBeenCalled();
    fireEvent(card, "longPress");
    expect(tick).toHaveBeenCalledTimes(1);
    tick.mockRestore();
  });

  it("holding a picture, link, video or crosspost opens the menu too", () => {
    const video = {
      ...imagePost,
      media: [
        {
          kind: "video" as const,
          url: "https://v.redd.it/abc/DASH_720.mp4",
          thumbnailUrl: "https://i.redd.it/abc.jpg",
          isNSFW: false,
        },
      ],
    };
    const crosspost = {
      ...imagePost,
      media: [],
      ext: { source: "reddit", crossPost: linkPost },
    } as unknown as Post;
    const cases: [Post, RegExp, boolean][] = [
      [imagePost, /^View image/, true],
      [imagePost, /^View image/, false],
      [linkPost, /^Open link/, true],
      [linkPost, /^Open link/, false],
      [video, /^Play video/, false],
      [crosspost, /^Crossposted from/, false],
    ];
    for (const [post, inner, compact] of cases) {
      const onLongPress = jest.fn();
      const view = render(
        <PostCard
          post={post}
          onPress={() => {}}
          onLongPress={onLongPress}
          compact={compact}
        />,
      );
      fireEvent(screen.getByLabelText(inner), "longPress");
      expect(onLongPress).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it("starting its video counts as reading the post", () => {
    const video = {
      ...imagePost,
      media: [
        {
          kind: "video" as const,
          url: "https://v.redd.it/abc/DASH_720.mp4",
          isNSFW: false,
        },
      ],
    };
    render(<PostCard post={video} onPress={() => {}} />);
    fireEvent.press(screen.getByLabelText("Play video"));
    expect(isSeen(video.id)).toBe(true);
  });

  it("shows your vote: score label and VoiceOver state", () => {
    const opts = { includeHiddenElements: true };
    render(
      <PostCard
        post={{ ...imagePost, userVote: Vote.Up }}
        onPress={() => {}}
      />,
    );
    expect(screen.getByLabelText(/points, upvoted/)).toBeTruthy();
    expect(screen.getByText("321 points", opts)).toBeTruthy();
  });

  it("the arrow bounces as your vote lands, not when a list reuses the card", () => {
    const spring = jest.spyOn(Reanimated, "withSpring");
    const none = { ...imagePost, userVote: Vote.None };
    const card = (post: Post) => <PostCard post={post} onPress={() => {}} />;
    const { rerender } = render(card(none));
    rerender(card({ ...none, userVote: Vote.Up }));
    expect(spring).toHaveBeenCalledWith(1, SPRING.playful);
    spring.mockClear();
    rerender(card(none)); // taken back: nothing to celebrate
    rerender(card({ ...linkPost, userVote: Vote.Up }));
    expect(spring).not.toHaveBeenCalled();
    spring.mockRestore();
  });

  it("exposes vote/save/community/menu as accessibility actions", () => {
    const onUpvote = jest.fn();
    const onDownvote = jest.fn();
    const onSave = jest.fn();
    const onOpenCommunity = jest.fn();
    const onLongPress = jest.fn();
    render(
      <PostCard
        post={{ ...imagePost, userVote: Vote.None }}
        onPress={() => {}}
        onUpvote={onUpvote}
        onDownvote={onDownvote}
        onSave={onSave}
        onOpenCommunity={onOpenCommunity}
        onLongPress={onLongPress}
      />,
    );
    const card = screen.getByLabelText(/A local image post.*by alice/);
    expect(
      card.props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toEqual([
      "Upvote",
      "Downvote",
      "Save",
      `Open ${imagePost.community.handle}`,
      "View image",
      "More actions",
    ]);
    for (const actionName of [
      "upvote",
      "downvote",
      "save",
      "openCommunity",
      "more",
    ])
      fireEvent(card, "accessibilityAction", { nativeEvent: { actionName } });
    expect(onUpvote).toHaveBeenCalled();
    expect(onDownvote).toHaveBeenCalled();
    expect(onSave).toHaveBeenCalled();
    expect(onOpenCommunity).toHaveBeenCalledWith(imagePost.community);
    expect(onLongPress).toHaveBeenCalled(); // "more" falls back to the menu
  });

  it("without handlers, only the media action is offered", () => {
    render(<PostCard post={imagePost} onPress={() => {}} />);
    const card = screen.getByLabelText(/A local image post.*by alice/);
    // Native name = the spoken label (RN Fabric speaks `name`).
    expect(card.props.accessibilityActions).toEqual([
      { name: "View image", label: "View image" },
    ]);
  });

  it("a text-only post with no handlers has no actions", () => {
    const textPost = {
      ...imagePost,
      media: [],
      externalLink: undefined,
      poll: undefined,
    };
    render(<PostCard post={textPost} onPress={() => {}} />);
    const card = screen.getByTestId("post-card");
    expect(card.props.accessibilityActions).toBeUndefined();
  });

  it("speaks title first, with spoken time/counts and flags (A10)", () => {
    const now = Date.now();
    render(
      <PostCard
        post={{
          ...imagePost,
          createdAt: now - 5 * 60_000,
          score: 1234,
          commentCount: 1,
          isStickied: true,
          isSpoiler: true,
          saved: true,
          userVote: Vote.None,
        }}
        onPress={() => {}}
        aiVerdict={{ index: 3, confidence: 0.9 }}
      />,
    );
    const label = screen.getByTestId("post-card").props.accessibilityLabel;
    expect(label).toBe(
      "Pinned. A local image post. technology, 5 minutes ago, spoiler. Image. " +
        "AI Lens: AI-written. 1.2 thousand points, 1 comment, by alice, saved",
    );
    // No compact forms ("5m", "1.2k") reach VoiceOver.
    expect(label).not.toMatch(/\b\d+[mhdwy]\b|\dk\b/);
  });

  it("non-pinned labels start with the title (smoke selector contract)", () => {
    render(
      <PostCard
        post={{ ...imagePost, isStickied: false }}
        onPress={() => {}}
      />,
    );
    const label = screen.getByTestId("post-card").props.accessibilityLabel;
    expect(label).toMatch(/^A local image post\. technology, /);
    expect(label).not.toMatch(/^Pinned\. /);
  });

  it("media / merged / crosspost actions reach the nested controls (A6)", () => {
    const onOpenImage = jest.fn();
    const onOpenMerged = jest.fn();
    render(
      <PostCard
        post={imagePost}
        onPress={() => {}}
        onOpenImage={onOpenImage}
        companions={[linkPost]}
        onOpenMerged={onOpenMerged}
      />,
    );
    const card = screen.getByTestId("post-card");
    const names = card.props.accessibilityActions.map(
      (a: { name: string }) => a.name,
    );
    expect(names).toEqual(["View image", "View all discussions"]);
    fireEvent(card, "accessibilityAction", {
      nativeEvent: { actionName: "media" },
    });
    expect(onOpenImage).toHaveBeenCalledWith(
      expect.any(Array),
      0,
      expect.any(Array),
    );
    fireEvent(card, "accessibilityAction", {
      nativeEvent: { actionName: "merged" },
    });
    expect(onOpenMerged).toHaveBeenCalled();
  });

  describe("media source", () => {
    const imageNode = () =>
      screen.UNSAFE_root.findAll(
        (n: { type: unknown; props: Record<string, any> }) =>
          typeof n.type === "string" &&
          typeof n.props.source?.uri === "string" &&
          "blurRadius" in n.props,
      )[0];
    const nsfwPost = { ...imagePost, isNSFW: true };

    afterEach(() => {
      act(() => __setOffline(false));
      __resetOffline();
      clearPack();
    });

    it.each([false, true])(
      "an obscured image gets no (unblurred) placeholder (compact=%s)",
      (compact) => {
        // expo-image blurs only the main image; a placeholder would leak the
        // NSFW thumbnail sharp while loading, and for good if the load fails.
        const first = render(
          <PostCard post={nsfwPost} onPress={() => {}} compact={compact} />,
        );
        expect(imageNode().props.blurRadius).toBeGreaterThan(0);
        expect(imageNode().props.placeholder).toBeUndefined();
        first.unmount();
        render(
          <PostCard post={imagePost} onPress={() => {}} compact={compact} />,
        );
        expect(imageNode().props.blurRadius).toBe(0);
        expect(imageNode().props.placeholder?.uri).toBe(
          imagePost.media[0].thumbnailUrl,
        );
      },
    );

    it("re-picks the packed source when connectivity drops (reactive)", () => {
      beginPack(1);
      upsertPackedItem({
        id: imagePost.id,
        title: imagePost.title,
        community: imagePost.community.handle,
        source: imagePost.source,
        commentCount: 0,
        origin: "feed",
        status: "packed",
      });
      render(<PostCard post={imagePost} onPress={() => {}} />);
      expect(imageNode().props.source.uri).toMatch(
        /thumbnail=\d+&format=webp$/,
      );
      act(() => __setOffline(true));
      // The packer cached the original url — that's what renders offline.
      expect(imageNode().props.source.uri).toBe(imagePost.media[0].url);
      act(() => __setOffline(false));
      expect(imageNode().props.source.uri).toMatch(
        /thumbnail=\d+&format=webp$/,
      );
    });

    it("offline, an unpacked post keeps the rendition it already loaded", () => {
      render(<PostCard post={imagePost} onPress={() => {}} />);
      const online = imageNode().props.source.uri;
      act(() => __setOffline(true));
      expect(imageNode().props.source.uri).toBe(online);
    });
  });
});

describe("PostCard split-view selection (I4)", () => {
  it("reports selected to VoiceOver only when it is the open post", () => {
    const { rerender } = render(
      <PostCard post={linkPost} onPress={() => {}} />,
    );
    const state = () =>
      screen.getByTestId("post-card").props.accessibilityState ?? {};
    expect(state().selected).toBeFalsy();
    rerender(<PostCard post={linkPost} onPress={() => {}} selected />);
    expect(state().selected).toBe(true);
  });
});

describe("PostCard: what the picture is", () => {
  const image = imagePost.media[0];
  const gallery: Post = {
    ...imagePost,
    media: [
      { ...image, kind: "gallery" },
      { ...image, kind: "gallery", url: "https://i.redd.it/2.jpg" },
      { ...image, kind: "gallery", url: "https://i.redd.it/3.jpg" },
    ],
  };
  const article: Post = {
    ...imagePost,
    externalLink: "https://www.example.com/story",
  };
  const badgeText = (id: string, text: string) =>
    within(screen.getByTestId(id)).getByText(text);

  it.each([true, false])(
    "a gallery shows its count (compact=%s)",
    (compact) => {
      const view = render(
        <PostCard post={gallery} onPress={() => {}} compact={compact} />,
      );
      expect(badgeText("post-card-gallery-badge", "3")).toBeTruthy();
      view.unmount();
      render(
        <PostCard post={imagePost} onPress={() => {}} compact={compact} />,
      );
      expect(screen.queryByTestId("post-card-gallery-badge")).toBeNull();
      expect(screen.queryByTestId("post-card-link-badge")).toBeNull();
    },
  );

  it("a link's picture names the site it leads to", () => {
    const opts = { includeHiddenElements: true } as const;
    const cards = render(<PostCard post={article} onPress={() => {}} />);
    expect(badgeText("post-card-link-badge", "example.com")).toBeTruthy();
    cards.unmount();
    render(<PostCard post={article} onPress={() => {}} compact />);
    // 60pt of thumbnail holds the glyph; the site goes by the author.
    expect(screen.getByTestId("post-card-link-badge")).toBeTruthy();
    expect(screen.getByText("example.com · alice", opts)).toBeTruthy();
  });

  it.each([true, false])(
    "a still of a GIF says GIF (compact=%s)",
    (compact) => {
      const gif = { ...imagePost, media: [{ ...image, isGif: true }] };
      render(<PostCard post={gif} onPress={() => {}} compact={compact} />);
      expect(screen.getByText("GIF")).toBeTruthy();
      expect(screen.getByTestId("post-card").props.accessibilityLabel).toMatch(
        /\. GIF\. /,
      );
    },
  );

  describe("on a phone 440 wide", () => {
    const before = Dimensions.get("window");
    const size = (w: number, h: number) =>
      act(() =>
        Dimensions.set({
          window: { width: w, height: h, scale: 3, fontScale: 1 },
          screen: { width: w, height: h, scale: 3, fontScale: 1 },
        }),
      );
    beforeEach(() => size(440, 956));
    afterEach(() => size(before.width, before.height));

    const shaped = (aspectRatio: number): Post => ({
      ...imagePost,
      media: [{ ...image, width: undefined, height: undefined, aspectRatio }],
    });
    /** How tall the picture is drawn: its shape, up to the cap. */
    const drawnHeight = () => {
      const node = screen.UNSAFE_root.findAll(
        (n: { type: unknown; props: Record<string, any> }) =>
          typeof n.type === "string" && "blurRadius" in n.props,
      )[0];
      const st = StyleSheet.flatten(node.props.style);
      return Math.min(382 / st.aspectRatio, st.maxHeight);
    };

    it("a 3:4 photo shows whole (it was cut to 360pt)", () => {
      render(<PostCard post={shaped(3 / 4)} onPress={() => {}} />);
      expect(drawnHeight()).toBeGreaterThanOrEqual(509);
      expect(screen.queryByTestId("post-card-cut-off")).toBeNull();
    });

    it("a taller one is cut, and says there's more", () => {
      const tall = render(<PostCard post={shaped(0.46)} onPress={() => {}} />);
      // Leaves room for the title and the votes.
      expect(drawnHeight()).toBeLessThan(956 * 0.63);
      expect(screen.getByTestId("post-card-cut-off")).toBeTruthy();
      tall.unmount();
      // A blurred one only says what it is.
      const nsfw = { ...shaped(0.46), isNSFW: true };
      render(<PostCard post={nsfw} onPress={() => {}} />);
      expect(screen.queryByTestId("post-card-cut-off")).toBeNull();
    });
  });
});

describe("PostCard: spoilers and NSFW", () => {
  const show = (over: Partial<Post>, compact = false, settings = {}) =>
    render(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
        <PostCard
          post={{ ...imagePost, media: [], externalLink: undefined, ...over }}
          onPress={() => {}}
          compact={compact}
        />
      </SettingsProvider>,
    );
  const body = { text: "The butler did it", markdown: "The butler did it" };

  it("a spoiler's text stays off the card while spoilers are blurred", () => {
    const blurred = show({ isSpoiler: true, body });
    expect(screen.queryByText(/butler/)).toBeNull();
    expect(screen.getByText(/^Spoiler\. Open the post/)).toBeTruthy();
    blurred.unmount();
    const shown = show({ isSpoiler: true, body }, false, {
      blurSpoilers: false,
    });
    expect(screen.getByText(/butler/)).toBeTruthy();
    shown.unmount();
    // NSFW blurs pictures; the tag is warning enough for text.
    show({ isNSFW: true, body });
    expect(screen.getByText(/butler/)).toBeTruthy();
  });

  it.each([true, false])(
    "says NSFW and SPOILER on the card, blurred or not (compact=%s)",
    (compact) => {
      const opts = { includeHiddenElements: true } as const;
      const tagged = show({ isNSFW: true, isSpoiler: true }, compact, {
        blurNsfw: false,
        blurSpoilers: false,
      });
      expect(screen.getByTestId("post-card-tag-nsfw", opts)).toBeTruthy();
      expect(screen.getByTestId("post-card-tag-spoiler", opts)).toBeTruthy();
      tagged.unmount();
      show({}, compact);
      expect(screen.queryByTestId("post-card-tag-nsfw", opts)).toBeNull();
    },
  );

  it("an NSFW link's preview is blurred in its chip too", () => {
    const thumb = "https://lemmy.world/pictrs/image/a.jpg";
    const link: Partial<Post> = {
      media: [
        {
          kind: "link",
          url: "https://example.com/a",
          thumbnailUrl: thumb,
          isNSFW: true,
        },
      ],
      externalLink: "https://example.com/a",
    };
    const blur = () =>
      screen.UNSAFE_root.findAll(
        (n: { type: unknown; props: Record<string, any> }) =>
          typeof n.type === "string" &&
          String(n.props.source?.uri ?? "").startsWith(thumb),
      )[0].props.blurRadius;
    const nsfw = show({ ...link, isNSFW: true });
    expect(blur()).toBeGreaterThan(0);
    nsfw.unmount();
    // Hidden from feeds, but this one turned up somewhere (a profile, Saved):
    // Blur NSFW being off mustn't leave it sharp.
    const hidden = show({ ...link, isNSFW: true }, undefined, {
      hideNsfw: true,
      blurNsfw: false,
    });
    expect(blur()).toBeGreaterThan(0);
    hidden.unmount();
    show(link);
    expect(blur()).toBe(0);
  });
});

describe("PostCard: read posts", () => {
  const title = () =>
    StyleSheet.flatten(screen.getByTestId("post-card-title").props.style);
  const label = () => screen.getByTestId("post-card").props.accessibilityLabel;

  it.each([true, false])(
    "greys the title and says so once it's read, live (compact=%s)",
    (compact) => {
      render(
        <PostCard
          post={imagePost}
          onPress={() => {}}
          compact={compact}
          dimRead
        />,
      );
      const unread = title().color;
      expect(label()).not.toMatch(/read$/);
      act(() => markSeen(imagePost.id));
      expect(title().color).not.toBe(unread);
      expect(label()).toMatch(/, read$/);
      act(() => markUnseen(imagePost.id));
      expect(title().color).toBe(unread);
    },
  );

  it("leaves a read post alone where nobody asked (a profile, the settings preview)", () => {
    markSeen(imagePost.id);
    render(<PostCard post={imagePost} onPress={() => {}} />);
    expect(label()).not.toMatch(/read$/);
  });

  it("looking at the picture, or following the link, counts as reading it", () => {
    const spy = jest.spyOn(links, "openExternal").mockResolvedValue(true);
    const image = render(
      <PostCard post={imagePost} onPress={() => {}} onOpenImage={() => {}} />,
    );
    expect(isSeen(imagePost.id)).toBe(false);
    fireEvent.press(screen.getByLabelText(/View image/));
    expect(isSeen(imagePost.id)).toBe(true);
    image.unmount();
    for (const compact of [true, false]) {
      markUnseen(linkPost.id);
      const link = render(
        <PostCard post={linkPost} onPress={() => {}} compact={compact} />,
      );
      fireEvent.press(screen.getByLabelText(/^Open link/));
      expect(isSeen(linkPost.id)).toBe(true);
      link.unmount();
    }
    spy.mockRestore();
  });

  it("reading a folded card reads the copies in it; another instance's copy shows as read", () => {
    const spy = jest.spyOn(links, "openExternal").mockResolvedValue(true);
    const twin = { ...linkPost, id: "hn:news:post:9" as Post["id"] };
    const card = render(
      <PostCard post={linkPost} companions={[twin]} onPress={() => {}} />,
    );
    fireEvent.press(screen.getByLabelText(/^Open link/));
    expect(isSeen(twin.id)).toBe(true);
    card.unmount();
    spy.mockRestore();

    const elsewhere = {
      ...linkPost,
      id: "lemmy:lemmy.ml:post:9" as Post["id"],
    };
    render(<PostCard post={elsewhere} onPress={() => {}} dimRead />);
    expect(isSeen(elsewhere.id)).toBe(false);
    expect(label()).toMatch(/, read$/);
  });
});

import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import * as Reanimated from "react-native-reanimated";
import { SPRING } from "../motion";
import { PostActionBar } from "../screens/post/PostActionBar";
import { PostHeader, type PostHeaderActions } from "../screens/post/PostHeader";
import { __setOffline } from "../../app/offline";
import { beginPack, upsertPackedItem } from "../../app/offlinePack";
import { mapPost } from "../../sources/reddit/mappers/post";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { Vote } from "../../core/vote";
import type { Post } from "../../core/model";
import { renderWithAdapters, settle } from "./testUtils";

const post: Post = {
  ...mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world"),
  media: [],
};
const PICTURE = "https://preview.redd.it/a.png?width=640&s=x";
const COVERED = /image, hidden\. Double-tap to reveal\./;

async function show(
  over: Partial<Post>,
  {
    blurNsfw = true,
    blurSpoilers = true,
    allowDownvote = true,
    postBody = `before\n\n${PICTURE}\n\n> ![The ending](https://a.com/b.png)`,
  } = {},
) {
  renderWithAdapters(
    <PostHeader
      post={{ ...post, ...over }}
      postBody={postBody}
      blurNsfw={blurNsfw}
      blurSpoilers={blurSpoilers}
      locked={false}
      pinned={false}
      vote={Vote.None}
      score={1}
      saved={false}
      allowDownvote={allowDownvote}
      canVote
      replyLocked={false}
      aiLensOn={false}
      postAiVerdict={null}
      companions={0}
      bodyClampHeight={2000}
      actions={{} as PostHeaderActions}
    />,
  );
  await settle();
}

describe("pictures in the text of a post you have blurred", () => {
  it("wait for a tap, unloaded and unnamed, one by one", async () => {
    await show({ isNSFW: true });
    expect(screen.queryByLabelText(/Open image/)).toBeNull();
    expect(screen.queryByText("The ending")).toBeNull();
    const covered = screen.getAllByLabelText(COVERED);
    expect(covered.map((c) => c.props.accessibilityLabel)).toEqual([
      "NSFW image, hidden. Double-tap to reveal.",
      "NSFW image, hidden. Double-tap to reveal.",
    ]);
    fireEvent.press(covered[0]);
    expect(screen.getByLabelText("Open image: Image")).toBeTruthy();
    expect(screen.getAllByLabelText(COVERED)).toHaveLength(1);
  });

  it("follow the spoiler setting for a post marked as one", async () => {
    await show({ isSpoiler: true });
    expect(
      screen.getAllByLabelText("SPOILER image, hidden. Double-tap to reveal."),
    ).toHaveLength(2);
  });

  it("show when that blur is off, or the post isn't marked", async () => {
    await show({ isNSFW: true }, { blurNsfw: false });
    expect(screen.getByLabelText("Open image: The ending")).toBeTruthy();
    expect(screen.queryByLabelText(COVERED)).toBeNull();
    screen.unmount();
    await show({});
    expect(screen.queryByLabelText(COVERED)).toBeNull();
  });
});

describe("a text post's picture, which Reddit made from a link in the text", () => {
  /** As its JSON has it: `preview` is a copy of the first picture linked. */
  const mapped = (data: object): Partial<Post> => {
    const { source, media, ext } = mapPost({
      data: {
        name: "t3_p",
        author: "a",
        subreddit: "pics",
        permalink: "/r/pics/comments/p/x/",
        url: "https://www.reddit.com/r/pics/comments/p/x/",
        preview: {
          images: [
            {
              source: {
                url: "https://external-preview.redd.it/copy.jpg?s=x",
                width: 800,
                height: 600,
              },
              resolutions: [],
            },
          ],
        },
        ...data,
      },
    });
    return { source, media, ext };
  };
  const inHeader = () => screen.queryByTestId("post-media-box");
  const FOUND = "Found it:\n\nhttps://i.imgur.com/x.jpg\n\nAny ideas?";
  const inText = () => screen.queryByLabelText("Open image: Image");

  it("is drawn once, where the text has it", async () => {
    await show(mapped({ is_self: true }), { postBody: FOUND });
    expect(inText()).toBeTruthy();
    expect(inHeader()).toBeNull();
  });

  it("stays on top when the text only links to a page", async () => {
    await show(mapped({ is_self: true }), {
      postBody: "Read https://example.com/story first",
    });
    expect(inHeader()).toBeTruthy();
  });

  it("isn't mistaken for a picture post's own, whatever its text shows", async () => {
    const url = "https://i.redd.it/own.jpg";
    await show(mapped({ url, post_hint: "image" }), { postBody: FOUND });
    expect(inHeader()).toBeTruthy();
    expect(inText()).toBeTruthy();
  });

  it("stays on top on a plane: the pack has that copy, not the text's", async () => {
    beginPack(Date.now());
    upsertPackedItem({
      id: post.id,
      title: post.title,
      community: post.community.handle,
      source: "reddit",
      commentCount: 0,
      origin: "feed",
      status: "packed",
    });
    act(() => __setOffline(true));
    await show(mapped({ is_self: true }), { postBody: FOUND });
    expect(inHeader()).toBeTruthy();
  });
});

describe("how much of the voting is upvotes", () => {
  it("stands beside the score", async () => {
    await show({ upvoteRatio: 0.917 });
    expect(screen.getByText("92%")).toBeTruthy();
    expect(screen.getByLabelText("92 percent upvoted")).toBeTruthy();
  });

  it("stays out while it's unknown, hidden, or can only be 100%", async () => {
    const ratio = () => screen.queryByTestId("post-upvote-ratio");
    await show({ upvoteRatio: undefined });
    expect(ratio()).toBeNull();
    screen.unmount();
    await show({ upvoteRatio: 0.917, scoreHidden: true });
    expect(ratio()).toBeNull();
    screen.unmount();
    await show({ upvoteRatio: 1 }, { allowDownvote: false });
    expect(ratio()).toBeNull();
  });
});

describe("saving from the thread", () => {
  const bar = (saved: boolean, onToggleSave = () => {}) => (
    <PostActionBar
      score={1}
      vote={Vote.None}
      scoreHidden={false}
      allowDownvote
      canVote
      commentCount={3}
      saved={saved}
      replyLocked={false}
      onVote={() => {}}
      onReply={() => {}}
      onToggleSave={onToggleSave}
      onShare={() => {}}
    />
  );

  it("ticks, and bounces as it lands but not as it's undone", () => {
    const tick = jest.spyOn(Haptics, "impactAsync");
    const spring = jest.spyOn(Reanimated, "withSpring");
    const bounces = () =>
      spring.mock.calls.filter(([, config]) => config === SPRING.playful)
        .length;
    const toggle = jest.fn();
    const { rerender } = render(bar(false, toggle));
    fireEvent.press(screen.getByLabelText("Save post"));
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(tick).toHaveBeenCalledTimes(1);
    rerender(bar(true));
    expect(bounces()).toBe(1);
    rerender(bar(false));
    expect(bounces()).toBe(1);
    screen.unmount();
    // Opened already saved: nothing just happened.
    render(bar(true));
    expect(bounces()).toBe(1);
    [tick, spring].forEach((m) => m.mockRestore());
  });
});

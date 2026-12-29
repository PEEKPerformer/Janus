/** The next few pictures are fetched while you read: bounded, and the same file the card asks for. */
import React from "react";
import { act, render, renderHook, screen } from "@testing-library/react-native";
import { Image } from "expo-image";

import {
  LOOKAHEAD_IN_FLIGHT,
  LOOKAHEAD_POSTS,
  feedRowType,
  useImageLookahead,
} from "../../screens/feed/useImageLookahead";
import { PostCard } from "../../components/PostCard";
import { SettingsProvider } from "../../SettingsContext";
import {
  DEFAULT_SETTINGS,
  type JanusSettings,
} from "../../../app/settingsStore";
import { __setOffline } from "../../../app/offline";
import * as conditions from "../../../app/aiLensConditions";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import type { Post } from "../../../core/model";

const template: Post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
/** A Reddit-style picture with sized renditions. */
const picture = (n: number, over: Partial<Post> = {}): Post => ({
  ...template,
  id: `${template.id}-${n}` as Post["id"],
  externalLink: undefined,
  media: [
    {
      kind: "image",
      url: `https://i.redd.it/${n}.jpg`,
      thumbnailUrl: `https://preview.redd.it/${n}.jpg?width=108`,
      width: 4000,
      height: 3000,
      aspectRatio: 4 / 3,
      isNSFW: false,
      variants: [108, 216, 320, 640, 960, 1080].map((width) => ({
        uri: `https://preview.redd.it/${n}.jpg?width=${width}`,
        width,
        height: Math.round((width * 3) / 4),
      })),
    },
  ],
  ...over,
});

const prefetch = Image.prefetch as jest.Mock;
const fetched = () => prefetch.mock.calls.map(([uri]) => uri as string);
let land: (() => void)[] = [];

beforeEach(() => {
  land = [];
  prefetch.mockReset();
  prefetch.mockImplementation(
    () => new Promise((r) => land.push(() => r(true))),
  );
});
afterEach(() => jest.restoreAllMocks());

function setup(
  posts: Post[],
  {
    compact = false,
    ...over
  }: Partial<JanusSettings> & { compact?: boolean } = {},
) {
  const entries = posts.map((post) => ({ post, companions: [] }));
  const hook = renderHook(() => useImageLookahead(entries, compact), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...over }}>
        {children}
      </SettingsProvider>
    ),
  });
  return (...indices: number[]) =>
    act(async () => hook.result.current(indices.map((index) => ({ index }))));
}
const many = (n: number, over?: Partial<Post>) =>
  Array.from({ length: n }, (_, i) => picture(i, over));

describe("useImageLookahead", () => {
  it("fetches the next few, a few at a time, each once", async () => {
    const see = setup(many(40));
    await see(0, 1);
    expect(fetched()).toHaveLength(LOOKAHEAD_IN_FLIGHT);
    expect(fetched()[0]).toContain("/2.jpg");
    await act(async () => land.shift()!());
    expect(fetched()).toHaveLength(LOOKAHEAD_IN_FLIGHT + 1);
    while (land.length) await act(async () => land.shift()!());
    expect(fetched()).toHaveLength(LOOKAHEAD_POSTS);
    await see(0, 1);
    expect(fetched()).toHaveLength(LOOKAHEAD_POSTS);
  });

  it("drops what a fling already passed", async () => {
    const see = setup(many(40));
    await see(0);
    await see(20);
    while (land.length) await act(async () => land.shift()!());
    const seen = fetched().map((u) => Number(/(\d+)\.jpg/.exec(u)![1]));
    // Three were under way at the top; the rest are past post 20.
    expect(seen).toEqual([1, 2, 3, 21, 22, 23, 24, 25, 26]);
  });

  it("asks for nothing that would be blurred, offline, or in Low Power Mode", async () => {
    await setup(many(9, { isNSFW: true }))(0);
    await setup(many(9, { isSpoiler: true }))(0);
    expect(fetched()).toEqual([]);
    await setup(many(9, { isNSFW: true }), { blurNsfw: false })(0);
    expect(fetched()).not.toEqual([]);

    prefetch.mockClear();
    act(() => __setOffline(true));
    await setup(many(9))(0);
    act(() => __setOffline(false));
    jest
      .spyOn(conditions, "readConditions")
      .mockReturnValue({ ...conditions.readConditions(), lowPower: true });
    await setup(many(9))(0);
    expect(fetched()).toEqual([]);
  });

  // If this fails, the card's picture size changed: match it in
  // useImageLookahead, or every picture is downloaded twice.
  it.each([true, false])(
    "asks for the very file the card loads (compact: %s)",
    async (compact) => {
      const post = picture(1);
      const see = setup([picture(0), post], { compact });
      await see(0);
      render(<PostCard post={post} compact={compact} onPress={() => {}} />);
      const card = screen
        .UNSAFE_getAllByType(Image as any)
        .map((i) => i.props.source?.uri);
      expect(card).toContain(fetched()[0]);
    },
  );
});

describe("feedRowType", () => {
  it("one kind per card shape", () => {
    const text = picture(0, { media: [] });
    const link = picture(0, { externalLink: "https://example.com" });
    const video = picture(0, {
      media: [{ kind: "video", url: "https://v.redd.it/x", isNSFW: false }],
    });
    expect(
      [text, link, video, picture(0)].map((p) => feedRowType(p, false)),
    ).toEqual(["text", "link", "video", "image"]);
    expect(
      [text, link, video, picture(0)].map((p) => feedRowType(p, true)),
    ).toEqual(["text", "thumb", "thumb", "thumb"]);
  });
});

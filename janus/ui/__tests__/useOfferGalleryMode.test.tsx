import { act, renderHook, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import {
  OFFER_MIN_POSTS,
  shouldOfferGallery,
  useOfferGalleryMode,
} from "../useOfferGalleryMode";
import {
  __resetCommunityPrefs,
  getCommunityView,
  wasGalleryOffered,
} from "../../app/communityPrefs";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { Post } from "../../core/model";

const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const linkPost = mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world");

function feed(media: number, links: number): Post[] {
  const out: Post[] = [];
  for (let i = 0; i < media; i++)
    out.push({ ...imagePost, id: `m${i}` as Post["id"] });
  for (let i = 0; i < links; i++)
    out.push({ ...linkPost, id: `l${i}` as Post["id"] });
  return out;
}

beforeEach(async () => {
  await SecureStore.deleteItemAsync("janus.communitySort.v1");
  __resetCommunityPrefs();
});

describe("shouldOfferGallery", () => {
  const base = {
    communityId: "c1",
    viewMode: "list" as const,
    alreadyOffered: false,
  };
  it("offers in an image-heavy community once enough posts are loaded", () => {
    expect(shouldOfferGallery({ ...base, posts: feed(36, 4) })).toBe(true);
  });
  it("needs enough posts and a high media share", () => {
    expect(
      shouldOfferGallery({ ...base, posts: feed(OFFER_MIN_POSTS - 1, 0) }),
    ).toBe(false);
    expect(shouldOfferGallery({ ...base, posts: feed(30, 10) })).toBe(false);
  });
  it("never offers outside a community, in gallery, or twice", () => {
    const posts = feed(40, 0);
    expect(shouldOfferGallery({ ...base, communityId: undefined, posts })).toBe(
      false,
    );
    expect(shouldOfferGallery({ ...base, viewMode: "gallery", posts })).toBe(
      false,
    );
    expect(shouldOfferGallery({ ...base, alreadyOffered: true, posts })).toBe(
      false,
    );
  });
});

describe("useOfferGalleryMode", () => {
  it("shows after prefs load; accept switches + remembers + never re-offers", async () => {
    const onAccept = jest.fn();
    const posts = feed(40, 0);
    const { result } = renderHook(() =>
      useOfferGalleryMode({
        communityId: "c1",
        viewMode: "list",
        posts,
        onAccept,
      }),
    );
    expect(result.current.visible).toBe(false); // unknown until loaded
    await waitFor(() => expect(result.current.visible).toBe(true));
    act(() => result.current.accept());
    expect(result.current.visible).toBe(false);
    expect(onAccept).toHaveBeenCalled();
    await waitFor(async () => expect(await wasGalleryOffered("c1")).toBe(true));
    expect(await getCommunityView("c1")).toBe("gallery");
  });

  it("dismiss hides it without changing the view", async () => {
    const posts = feed(40, 0);
    const { result } = renderHook(() =>
      useOfferGalleryMode({ communityId: "c2", viewMode: "list", posts }),
    );
    await waitFor(() => expect(result.current.visible).toBe(true));
    act(() => result.current.dismiss());
    expect(result.current.visible).toBe(false);
    await waitFor(async () => expect(await wasGalleryOffered("c2")).toBe(true));
    expect(await getCommunityView("c2")).toBeUndefined();
  });
});

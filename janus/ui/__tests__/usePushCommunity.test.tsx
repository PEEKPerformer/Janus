import { renderHook } from "@testing-library/react-native";
import { usePushCommunity } from "../communityNav";
import {
  COMMUNITY_ABOUT_TTL_MS,
  communityAboutKey,
  rememberCommunity,
} from "../../app/communityAbout";
import { COMMUNITY_ABOUT_CACHE } from "../../app/contentCaches";
import type { Community, CommunityRef } from "../../core/model";

const ref = {
  id: "reddit:www.reddit.com:community:pics",
  name: "pics",
  handle: "r/pics",
  icon: "https://x/pics.png",
} as unknown as CommunityRef;
const other = {
  id: "lemmy:hexbear.net:community:12",
  name: "chat",
  handle: "chat",
  nsfw: true,
} as unknown as CommunityRef;
const full = {
  ...ref,
  source: "reddit",
  instance: "www.reddit.com",
  subscription: "subscribed",
  subscriberCount: 5,
} as unknown as Community;

const nav = (isFocused?: () => boolean) => ({ push: jest.fn(), isFocused });
const pushed = (n: { push: jest.Mock }, i = 0) =>
  n.push.mock.calls[i][1].community as Community;

let now = 1_800_000_000_000;
beforeEach(() => {
  now += 60_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  COMMUNITY_ABOUT_CACHE.removeWhere(() => true);
});
afterEach(() => jest.restoreAllMocks());

describe("usePushCommunity", () => {
  it("opens at once on what the ref knows, with no lookup first", () => {
    const n = nav();
    const { result } = renderHook(() => usePushCommunity(n));
    result.current(ref);
    expect(n.push).toHaveBeenCalledWith("Community", expect.anything());
    expect(pushed(n)).toMatchObject({
      id: ref.id,
      source: "reddit",
      instance: "www.reddit.com",
      handle: "r/pics",
      icon: "https://x/pics.png",
    });
    // Unknown stays unknown: "not subscribed" or "not NSFW" would be a guess.
    expect(pushed(n).subscription).toBeUndefined();
    expect(pushed(n).isNSFW).toBeUndefined();

    result.current(other);
    expect(pushed(n, 1)).toMatchObject({
      source: "lemmy",
      instance: "hexbear.net",
      isNSFW: true,
    });
  });

  it("opens the stored full copy when there's a recent one", () => {
    rememberCommunity(full);
    const n = nav();
    const { result } = renderHook(() => usePushCommunity(n));
    result.current(ref);
    expect(pushed(n)).toEqual(full);

    now += COMMUNITY_ABOUT_TTL_MS + 1;
    result.current(ref);
    expect(pushed(n, 1).subscription).toBeUndefined();
    expect(
      COMMUNITY_ABOUT_CACHE.keys().includes(communityAboutKey(ref.id)),
    ).toBe(true);
  });

  it("a name typed in another case finds the same stored copy", () => {
    const id = (name: string) =>
      `reddit:www.reddit.com:community:${name}` as Community["id"];
    const ask = { ...full, id: id("AskReddit"), name: "AskReddit" };
    rememberCommunity(ask);
    const n = nav();
    const { result } = renderHook(() => usePushCommunity(n));
    result.current({ id: id("askreddit"), name: "askreddit", handle: "" });
    expect(pushed(n)).toEqual(ask);
  });

  it("a double tap pushes ONE screen; coming back and tapping again works", () => {
    const n = nav();
    const { result } = renderHook(() => usePushCommunity(n));
    result.current(ref);
    now += 200;
    result.current(ref);
    expect(n.push).toHaveBeenCalledTimes(1);
    now += 5000;
    result.current(ref);
    expect(n.push).toHaveBeenCalledTimes(2);
  });

  it("doesn't push from a screen that's already covered", () => {
    let focused = false;
    const n = nav(() => focused);
    const { result } = renderHook(() => usePushCommunity(n));
    result.current(ref);
    expect(n.push).not.toHaveBeenCalled();
    focused = true;
    result.current(ref);
    expect(n.push).toHaveBeenCalledTimes(1);
  });
});

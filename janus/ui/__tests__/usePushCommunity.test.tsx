import { act, renderHook } from "@testing-library/react-native";
import { usePushCommunity } from "../communityNav";
import type { CommunityRef } from "../../core/model";

const ref = {
  id: "reddit:www.reddit.com:community:pics",
  handle: "r/pics",
} as unknown as CommunityRef;
const full = { id: ref.id, name: "pics", handle: "r/pics" };

/** getCommunity that resolves only when the test says so. */
function deferredAdapter() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const getCommunity = jest.fn(async () => {
    await gate;
    return full;
  });
  return {
    adapterForEntity: jest.fn(() => ({ getCommunity }) as never),
    getCommunity,
    release: () => release(),
  };
}

describe("usePushCommunity", () => {
  it("a double tap during the resolve pushes ONE Community screen", async () => {
    const { adapterForEntity, getCommunity, release } = deferredAdapter();
    const navigation = { push: jest.fn(), isFocused: () => true };
    const { result } = renderHook(() =>
      usePushCommunity(navigation, adapterForEntity),
    );
    result.current(ref);
    result.current(ref); // second tap while the first is in flight
    await act(async () => release());
    expect(getCommunity).toHaveBeenCalledTimes(1);
    expect(navigation.push).toHaveBeenCalledTimes(1);
    expect(navigation.push).toHaveBeenCalledWith("Community", {
      community: full,
    });

    // Once resolved, a new tap works again.
    result.current(ref);
    await act(async () => {});
    expect(navigation.push).toHaveBeenCalledTimes(2);
  });

  it("doesn't push if the screen lost focus while resolving (opened a post)", async () => {
    const { adapterForEntity, release } = deferredAdapter();
    let focused = true;
    const navigation = { push: jest.fn(), isFocused: () => focused };
    const { result } = renderHook(() =>
      usePushCommunity(navigation, adapterForEntity),
    );
    result.current(ref);
    focused = false; // user tapped into a post meanwhile
    await act(async () => release());
    expect(navigation.push).not.toHaveBeenCalled();

    // The guard is released either way — back on this screen, taps work.
    focused = true;
    result.current(ref);
    await act(async () => {});
    expect(navigation.push).toHaveBeenCalledTimes(1);
  });

  it("an unresolvable community pushes nothing and releases the guard", async () => {
    const getCommunity = jest
      .fn()
      .mockRejectedValueOnce(new Error("gone"))
      .mockResolvedValueOnce(full);
    const adapterForEntity = jest.fn(() => ({ getCommunity }) as never);
    const navigation = { push: jest.fn(), isFocused: () => true };
    const { result } = renderHook(() =>
      usePushCommunity(navigation, adapterForEntity),
    );
    result.current(ref);
    await act(async () => {});
    expect(navigation.push).not.toHaveBeenCalled();
    result.current(ref);
    await act(async () => {});
    expect(navigation.push).toHaveBeenCalledTimes(1);
  });
});

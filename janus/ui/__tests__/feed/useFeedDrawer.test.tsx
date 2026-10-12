import { act, renderHook } from "@testing-library/react-native";

import { useFeedDrawer } from "../../screens/feed/useFeedDrawer";

const account = {
  id: "reddit:www.reddit.com:user:me",
  source: "reddit",
  instance: "www.reddit.com",
  username: "me",
  isGuest: false,
} as any;

describe("useFeedDrawer", () => {
  it("hamburger opens plain; the title opens with the jumper focused; closing clears it", () => {
    const navigation = { navigate: jest.fn() } as any;
    const { result } = renderHook(() =>
      useFeedDrawer({ navigation, ownAccount: undefined }),
    );
    expect(result.current.open).toBe(false);
    act(() => result.current.openDrawer());
    expect(result.current).toMatchObject({ open: true, focusSearch: false });
    act(() => result.current.onOpenChange(false));
    act(() => result.current.openDrawerSearch());
    expect(result.current).toMatchObject({ open: true, focusSearch: true });
    act(() => result.current.onOpenChange(false));
    expect(result.current).toMatchObject({ open: false, focusSearch: false });
  });

  it("callbacks keep their identity across renders (the drawer is memo'd)", () => {
    const navigation = { navigate: jest.fn() } as any;
    const { result, rerender } = renderHook(
      ({ a }: { a: any }) => useFeedDrawer({ navigation, ownAccount: a }),
      { initialProps: { a: account } },
    );
    const first = result.current;
    act(() => result.current.openDrawer());
    rerender({ a: { ...account } }); // same id, new object
    for (const k of [
      "onOpenChange",
      "openDrawer",
      "openDrawerSearch",
      "openOwnProfile",
      "nav",
    ] as const)
      expect(result.current[k]).toBe(first[k]);
  });

  it("opens the own profile only with an account, reading the latest one", () => {
    const navigation = { navigate: jest.fn() } as any;
    const { result, rerender } = renderHook(
      ({ a }: { a: any }) => useFeedDrawer({ navigation, ownAccount: a }),
      { initialProps: { a: undefined as any } },
    );
    expect(result.current.openOwnProfile).toBeUndefined();
    rerender({ a: account });
    result.current.openOwnProfile!();
    expect(navigation.navigate).toHaveBeenCalledWith("Profile", {
      userId: account.id,
      source: "reddit",
      handle: "u/me",
    });
    result.current.nav.searchScreen("cats");
    expect(navigation.navigate).toHaveBeenCalledWith("Search", {
      query: "cats",
    });
  });
});

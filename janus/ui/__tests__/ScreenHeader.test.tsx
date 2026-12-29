import { readFileSync } from "fs";
import { join } from "path";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { render, fireEvent, screen } from "@testing-library/react-native";
import {
  NavigationContext,
  NavigationRouteContext,
} from "@react-navigation/native";
import { ScreenHeader } from "../components/ScreenHeader";
import { MODAL_ROUTES } from "../modalRoutes";

function withNav(nav: { canGoBack: () => boolean; goBack: () => void }) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <NavigationContext.Provider value={nav as never}>
        {children}
      </NavigationContext.Provider>
    );
  };
}

describe("ScreenHeader", () => {
  it("renders the title as a header and the subtitle", () => {
    render(
      <ScreenHeader title="Read later" subtitle="12 posts" back={false} />,
    );
    expect(screen.getByRole("header", { name: "Read later" })).toBeTruthy();
    expect(screen.getByText("12 posts")).toBeTruthy();
    expect(screen.queryByLabelText("Back")).toBeNull();
  });

  it('back="auto" goes back through the navigator when it can', () => {
    const nav = { canGoBack: () => true, goBack: jest.fn() };
    render(<ScreenHeader title="History" />, { wrapper: withNav(nav) });
    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(nav.goBack).toHaveBeenCalledTimes(1);
  });

  it('back="auto" hides on a root screen and outside a navigator', () => {
    const nav = { canGoBack: () => false, goBack: jest.fn() };
    const { unmount } = render(<ScreenHeader title="Root" />, {
      wrapper: withNav(nav),
    });
    expect(screen.queryByLabelText("Back")).toBeNull();
    unmount();
    render(<ScreenHeader title="Isolated" />);
    expect(screen.queryByLabelText("Back")).toBeNull();
  });

  it("a back function always shows and is called; custom label", () => {
    const onBack = jest.fn();
    render(
      <ScreenHeader
        title="Compose"
        back={onBack}
        backLabel="Close"
        backIcon="close"
      />,
    );
    fireEvent.press(screen.getByLabelText("Close"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders actions as labelled IconButtons and a trailing node", () => {
    const onSearch = jest.fn();
    render(
      <ScreenHeader
        title="r/foo"
        back={false}
        actions={[
          { icon: "search", label: "Search r/foo", onPress: onSearch },
          { icon: "mail", label: "Inbox", onPress: () => {}, badge: 3 },
        ]}
        trailing={<Text>Follow</Text>}
      />,
    );
    fireEvent.press(screen.getByLabelText("Search r/foo"));
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("Follow")).toBeTruthy();
  });

  it("onTitlePress makes the title pressable but keeps it a heading (A22)", () => {
    const onTitlePress = jest.fn();
    render(
      <ScreenHeader
        title="Subscribed"
        subtitle="Reddit + Lemmy"
        back={false}
        onTitlePress={onTitlePress}
        titleHint="Double-tap to switch feeds"
      />,
    );
    const title = screen.getByRole("header", {
      name: "Subscribed, Reddit + Lemmy",
    });
    expect(title.props.accessibilityHint).toBe("Double-tap to switch feeds");
    fireEvent.press(title);
    expect(onTitlePress).toHaveBeenCalledTimes(1);
  });

  it("exposes the title element through titleRef (for focus on open)", () => {
    const ref = React.createRef<View>();
    render(<ScreenHeader title="Sign in" back={false} titleRef={ref} />);
    expect(ref.current).toBeTruthy();
  });

  it("uses minHeight (never a fixed height) so large text grows", () => {
    render(<ScreenHeader title="Settings" back={false} testID="hdr" />);
    const bar = screen.getByTestId("hdr").children[0] as unknown as {
      props: { style: unknown };
    };
    const s = Object.assign({}, ...[bar.props.style].flat(3).filter(Boolean));
    expect(s.minHeight).toBe(44);
    expect(s.height).toBeUndefined();
  });
});

describe("the status bar", () => {
  const ROUTES = ["Feed", "Reel", "Post", "Profile"].map((name) => ({
    key: `${name}-1`,
    name,
  }));
  /** The header's top padding on `name`, with everything before it below. */
  const paddingOn = (name: string, routes = ROUTES) => {
    const nav = {
      canGoBack: () => false,
      goBack: jest.fn(),
      getState: () => ({ routes }),
    };
    const { unmount } = render(
      <NavigationContext.Provider value={nav as never}>
        <NavigationRouteContext.Provider value={{ key: `${name}-1`, name }}>
          <ScreenHeader title="Title" testID="header" />
        </NavigationRouteContext.Provider>
      </NavigationContext.Provider>,
    );
    const { paddingTop } = StyleSheet.flatten(
      screen.getByTestId("header").props.style,
    );
    unmount();
    return paddingTop;
  };
  beforeEach(() => {
    jest
      .spyOn(
        jest.requireMock("react-native-safe-area-context"),
        "useSafeAreaInsets",
      )
      .mockReturnValue({ top: 59, bottom: 34, left: 0, right: 0 });
  });
  afterEach(() => jest.restoreAllMocks());

  it("is padded for, except in the sheets iOS stacks on a modal", () => {
    expect(paddingOn("Feed")).toBe(59);
    // The comments opened from the Reel, and a profile opened from those.
    expect(paddingOn("Post")).toBe(0);
    expect(paddingOn("Profile")).toBe(0);
    expect(
      paddingOn(
        "Post",
        ROUTES.filter((r) => r.name !== "Reel"),
      ),
    ).toBe(59);
  });

  it("MODAL_ROUTES are the ones JanusApp presents as modals", () => {
    const app = readFileSync(join(__dirname, "../JanusApp.tsx"), "utf8");
    const modal = app
      .split("<Stack.Screen")
      .slice(1)
      .filter((el) => /presentation: "\w*[mM]odal"/.test(el))
      .map((el) => /name="(\w+)"/.exec(el)![1]);
    expect(new Set(modal)).toEqual(MODAL_ROUTES);
  });
});

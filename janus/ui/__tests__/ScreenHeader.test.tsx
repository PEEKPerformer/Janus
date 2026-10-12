import React from "react";
import { Text, View } from "react-native";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { NavigationContext } from "@react-navigation/native";
import { ScreenHeader } from "../components/ScreenHeader";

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

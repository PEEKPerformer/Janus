import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import {
  LoadingView,
  ErrorView,
  EmptyView,
  ListSkeleton,
  SkeletonFeed,
} from "../components/StateViews";
import {
  JanusError,
  NotAuthenticatedError,
  NetworkError,
} from "../../core/errors";

describe("StateViews", () => {
  it("LoadingView exposes an accessible progress label", () => {
    render(<LoadingView label="Loading feed" />);
    expect(screen.getByLabelText("Loading feed")).toBeTruthy();
  });

  it("ErrorView maps typed errors to human copy and retries", () => {
    const onRetry = jest.fn();
    render(<ErrorView error={new NotAuthenticatedError()} onRetry={onRetry} />);
    expect(screen.getByText("Sign in required")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("ErrorView maps network errors", () => {
    render(<ErrorView error={new NetworkError("down", 0)} />);
    expect(screen.getByText("Connection problem")).toBeTruthy();
  });

  it("EmptyView renders its title and detail", () => {
    render(<EmptyView title="Nothing here yet" detail="No posts." />);
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
    expect(screen.getByText("No posts.")).toBeTruthy();
  });

  it("EmptyView renders an optional action button", () => {
    const onPress = jest.fn();
    render(
      <EmptyView
        title="No media"
        action={{ label: "Show as list", onPress }}
      />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Show as list" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("FORBIDDEN copy no longer leaks developer notes (X20)", () => {
    render(
      <ErrorView
        error={new JanusError("FORBIDDEN", "403")}
        sourceLabel="Reddit"
      />,
    );
    expect(screen.getByText("Access blocked")).toBeTruthy();
    expect(screen.queryByText(/real device/)).toBeNull();
  });

  it.each([
    ["post", "Loading posts"],
    ["row", "Loading"],
    ["grid", "Loading media"],
  ] as const)("ListSkeleton %s is labelled %s", (variant, label) => {
    render(<ListSkeleton variant={variant} count={3} />);
    expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.getByTestId(`skeleton-${variant}`)).toBeTruthy();
  });

  it("SkeletonFeed stays exported as the post skeleton", () => {
    render(<SkeletonFeed count={2} />);
    expect(screen.getByLabelText("Loading posts")).toBeTruthy();
  });

  it("ErrorView announces its copy and titles are headers (A2/A22)", () => {
    render(<ErrorView error={new Error("boom")} onRetry={() => {}} />);
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toContain("Something went wrong. boom");
    expect(
      screen.getByRole("header", { name: "Something went wrong" }),
    ).toBeTruthy();
  });

  it("EmptyView title is a header", () => {
    render(<EmptyView title="Nothing here" />);
    expect(screen.getByRole("header", { name: "Nothing here" })).toBeTruthy();
  });
});

import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import {
  LoadingView,
  ErrorView,
  EmptyView,
  ListSkeleton,
  SkeletonFeed,
} from "../components/StateViews";
import * as links from "../links";
import {
  ForbiddenError,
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

  it("a server's own trouble isn't put down to your connection", () => {
    const copy = (e: Error, sourceLabel?: string) => {
      const view = render(<ErrorView error={e} sourceLabel={sourceLabel} />);
      const title = screen.getByRole("header").props.children;
      const detail = screen.getByText(/again|retry/i).props.children;
      view.unmount();
      return [title, detail];
    };
    expect(
      copy(new NetworkError("Lemmy HTTP 502", 502), "hexbear.net"),
    ).toEqual([
      "Server trouble",
      "hexbear.net is having trouble (error 502). Try again in a moment.",
    ]);
    expect(copy(new NetworkError("hexbear.net timed out."))).toEqual([
      "No answer",
      "The server took too long to answer. Try again in a moment.",
    ]);
    expect(copy(new NetworkError("down"), "hexbear.net")).toEqual([
      "Connection problem",
      "Couldn't reach hexbear.net. Check your connection and retry.",
    ]);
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

  it("an error with its own advice shows that, and the page that fixes it", () => {
    const open = jest.spyOn(links, "openExternal").mockResolvedValue(true);
    render(
      <ErrorView
        error={
          new ForbiddenError("age", {
            title: "Reddit wants to check your age",
            detail: "Verify it on reddit.com, then try again.",
            link: { label: "Open reddit.com", url: "https://www.reddit.com/" },
          })
        }
        sourceLabel="Reddit"
      />,
    );
    expect(screen.getByText("Reddit wants to check your age")).toBeTruthy();
    expect(screen.queryByText("Access blocked")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Open reddit.com" }));
    expect(open).toHaveBeenCalledWith("https://www.reddit.com/");
    open.mockRestore();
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

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { FeedFooter } from "../../screens/feed/FeedFooter";
import { RateLimitError } from "../../../core/errors";

const spoken = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

const base = {
  loadingMore: false,
  loadMoreError: null,
  atEnd: false,
  hasItems: true,
  onRetry: jest.fn(),
};

describe("FeedFooter VoiceOver (A29)", () => {
  it("labels the paging spinner", () => {
    render(<FeedFooter {...base} loadingMore />);
    expect(screen.getByLabelText("Loading more posts")).toBeTruthy();
  });

  it("announces a failed page and labels the retry row", () => {
    const onRetry = jest.fn();
    render(
      <FeedFooter
        {...base}
        loadMoreError={new Error("boom")}
        onRetry={onRetry}
      />,
    );
    expect(spoken()).toContain("Couldn't load more posts");
    fireEvent.press(
      screen.getByRole("button", { name: "Couldn't load more posts. Retry" }),
    );
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("speaks the rate-limit wait instead of hiding it behind 'Retry'", () => {
    render(<FeedFooter {...base} loadMoreError={new RateLimitError(90)} />);
    const msg = "Rate-limited by the server. Try again in about 2 minutes";
    expect(spoken()).toContain(msg);
    expect(screen.getByRole("button", { name: `${msg}. Retry` })).toBeTruthy();
    // The visible text stays the compact form.
    expect(
      screen.getByText("Rate-limited by the server — try again in ~2 min"),
    ).toBeTruthy();
  });

  it("a rate limit without a wait says so plainly", () => {
    render(<FeedFooter {...base} loadMoreError={new RateLimitError()} />);
    expect(spoken()).toContain("Rate-limited by the server. Give it a minute");
  });

  it("offers the next page whenever it's idle and there is one", () => {
    const onRetry = jest.fn();
    const { rerender } = render(<FeedFooter {...base} onRetry={onRetry} />);
    fireEvent.press(screen.getByRole("button", { name: "Load more posts" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(<FeedFooter {...base} atEnd />);
    expect(screen.queryByText("Load more posts")).toBeNull();
    expect(screen.getByText("You're all caught up")).toBeTruthy();
    // Under an empty list neither line makes sense.
    rerender(<FeedFooter {...base} atEnd hasItems={false} />);
    expect(screen.queryByText("You're all caught up")).toBeNull();
    rerender(<FeedFooter {...base} loadingMore hasItems={false} />);
    expect(screen.queryByTestId("feed-footer-loading")).toBeNull();
  });

  it("re-announces the same failure after a successful retry in between", () => {
    const { rerender } = render(
      <FeedFooter {...base} loadMoreError={new Error("x")} />,
    );
    rerender(<FeedFooter {...base} loadingMore />);
    // (Past announce()'s 800 ms duplicate window.)
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 5000);
    rerender(<FeedFooter {...base} loadMoreError={new Error("x")} />);
    clock.mockRestore();
    expect(
      spoken().filter((m) => m === "Couldn't load more posts"),
    ).toHaveLength(2);
  });
});

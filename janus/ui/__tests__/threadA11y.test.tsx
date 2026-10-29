import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { ThreadSearchBar } from "../screens/post/ThreadSearchBar";
import { CommentsToolbar } from "../screens/post/CommentsToolbar";
import { LoadMoreRow } from "../components/LoadMoreRow";
import type { VisibleComment } from "../../core/comment-tree";

const spoken = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

describe("ThreadSearchBar status (A2)", () => {
  const bar = (query: string, status: string) => (
    <ThreadSearchBar
      query={query}
      status={status}
      matchCount={status === "No matches" ? 0 : 3}
      watched={false}
      showBellHint={false}
      onChangeQuery={() => {}}
      onPrev={() => {}}
      onNext={() => {}}
      onToggleWatch={() => {}}
      onClose={() => {}}
    />
  );

  it("announces the settled status after a 600 ms pause", () => {
    jest.useFakeTimers();
    const r = render(bar("ru", "1 of 9"));
    act(() => jest.advanceTimersByTime(300));
    r.rerender(bar("rus", "1 of 3"));
    act(() => jest.advanceTimersByTime(300));
    expect(spoken()).toEqual([]);
    act(() => jest.advanceTimersByTime(400));
    expect(spoken()).toEqual(["1 of 3"]);
    jest.useRealTimers();
  });
});

describe("CommentsToolbar (A22/A29)", () => {
  const toolbar = (sortLoading: boolean) => (
    <CommentsToolbar
      commentCount={1234}
      newCount={0}
      sortLabel="New"
      sortId="new"
      canSort
      sortLoading={sortLoading}
      live={false}
      aiLens={null}
      onJumpNew={() => {}}
      onOpenSort={() => {}}
      onToggleLive={() => {}}
      onStopScan={() => {}}
    />
  );

  it("is a heading spoken in words", () => {
    render(toolbar(false));
    expect(
      screen.getByRole("header", { name: "1.2 thousand comments" }),
    ).toBeTruthy();
  });

  it("announces the new sort once it has loaded", () => {
    const r = render(toolbar(true));
    expect(spoken()).toEqual([]);
    r.rerender(toolbar(false));
    expect(spoken()).toEqual(["Sorted by New"]);
  });
});

describe("LoadMoreRow (A29)", () => {
  it("includes the thread level in its label", () => {
    const item = {
      depth: 2,
      comment: { id: "c1" },
      loadMore: { kind: "count-only", missingCount: 4 },
    } as unknown as VisibleComment;
    render(<LoadMoreRow item={item} busy={false} onPress={() => {}} />);
    expect(
      screen.getByLabelText("Load 4 more replies, reply level 3"),
    ).toBeTruthy();
  });

  it("names a level's continuation as comments, with no reply level for roots", () => {
    const item = {
      depth: 0,
      comment: { id: "c1" },
      loadMore: { kind: "count-only", missingCount: 40, depth: 0 },
      continuation: true,
    } as unknown as VisibleComment;
    const r = render(
      <LoadMoreRow item={item} busy={false} onPress={() => {}} />,
    );
    expect(screen.getByLabelText("Load 40 more comments")).toBeTruthy();
    expect(screen.getByText("Load 40 more comments")).toBeTruthy();
    r.rerender(<LoadMoreRow item={item} busy onPress={() => {}} />);
    expect(
      screen.getByRole("button", { name: "Loading comments" }),
    ).toBeTruthy();
    r.rerender(
      <LoadMoreRow
        item={{ ...item, depth: 1 }}
        busy={false}
        failed
        onPress={() => {}}
      />,
    );
    expect(
      screen.getByLabelText(
        "Couldn't load comments, double-tap to retry, reply level 2",
      ),
    ).toBeTruthy();
  });
});

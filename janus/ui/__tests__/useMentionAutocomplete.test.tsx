/**
 * W30: the autocomplete hook debounces, cancels stale requests, caches, and
 * the MarkdownInput strip inserts the picked handle.
 */
import React, { useState } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import { useMentionAutocomplete } from "../useMentionAutocomplete";
import { MarkdownInput } from "../components/MarkdownInput";
import { CommentComposer } from "../components/CommentComposer";
import { makeAdapters, makeMockAdapter, renderWithAdapters } from "./testUtils";
import type { Community, User } from "../../core/model";
import type { SourceAdapter } from "../../core/adapter";
import { buildId } from "../../core/ids";

function community(name: string, members = 100): Community {
  return {
    id: `lemmy:lemmy.world:community:${name}`,
    source: "lemmy",
    instance: "lemmy.world",
    name,
    handle: name,
    subscriberCount: members,
    ext: { source: "lemmy", apId: `https://lemmy.world/c/${name}` },
  } as unknown as Community;
}

function redditUser(name: string): User {
  return {
    id: `reddit:www.reddit.com:user:${name}`,
    source: "reddit",
    instance: "www.reddit.com",
    username: name,
    handle: `u/${name}`,
    postScore: 10,
    commentScore: 5,
    ext: { source: "reddit" },
  } as unknown as User;
}

/** A searchCommunities whose answers resolve when the test says so. */
function deferredSearch() {
  const pending: {
    q: string;
    signal?: AbortSignal;
    resolve: (c: Community[]) => void;
  }[] = [];
  const searchCommunities = jest.fn(
    (q: string, page: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        pending.push({
          q,
          signal: page.signal,
          resolve: (items) => resolve({ items }),
        });
      }),
  );
  return { searchCommunities, pending };
}

const redditAccount = {
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "me",
  }),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "me",
  isGuest: false,
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function sel(text: string) {
  return { start: text.length, end: text.length };
}

describe("useMentionAutocomplete", () => {
  it("debounces: one request for a burst of typing, none before 200 ms", async () => {
    const { searchCommunities, pending } = deferredSearch();
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    const { rerender, result } = renderHook(
      ({ text }: { text: string }) =>
        useMentionAutocomplete({ adapter, text, selection: sel(text) }),
      { initialProps: { text: "!li" } },
    );
    rerender({ text: "!lin" });
    rerender({ text: "!linu" });
    act(() => jest.advanceTimersByTime(150));
    expect(searchCommunities).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(60));
    expect(searchCommunities).toHaveBeenCalledTimes(1);
    expect(pending[0].q).toBe("linu");
    await act(async () => pending[0].resolve([community("linux")]));
    expect(result.current.visible).toBe(true);
    expect(result.current.items.map((i) => i.insert)).toEqual([
      "!linux@lemmy.world",
    ]);
  });

  it("doesn't search below two characters", () => {
    const { searchCommunities } = deferredSearch();
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    const { result } = renderHook(() =>
      useMentionAutocomplete({ adapter, text: "!l", selection: sel("!l") }),
    );
    act(() => jest.advanceTimersByTime(500));
    expect(searchCommunities).not.toHaveBeenCalled();
    expect(result.current.visible).toBe(false);
  });

  it("aborts and ignores a stale request when a newer one starts", async () => {
    const { searchCommunities, pending } = deferredSearch();
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    const { rerender, result } = renderHook(
      ({ text }: { text: string }) =>
        useMentionAutocomplete({ adapter, text, selection: sel(text) }),
      { initialProps: { text: "!li" } },
    );
    act(() => jest.advanceTimersByTime(200));
    rerender({ text: "!lin" });
    act(() => jest.advanceTimersByTime(200));
    expect(pending).toHaveLength(2);
    expect(pending[0].signal?.aborted).toBe(true);
    // The newer answer lands first, then the stale one — which must not win.
    await act(async () => pending[1].resolve([community("linux")]));
    await act(async () => pending[0].resolve([community("lisp")]));
    expect(result.current.items.map((i) => i.label)).toEqual([
      "!linux@lemmy.world",
    ]);
  });

  it("keeps the previous results up while the next query loads (no flicker)", async () => {
    const { searchCommunities, pending } = deferredSearch();
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    const { rerender, result } = renderHook(
      ({ text }: { text: string }) =>
        useMentionAutocomplete({ adapter, text, selection: sel(text) }),
      { initialProps: { text: "!li" } },
    );
    act(() => jest.advanceTimersByTime(200));
    await act(async () => pending[0].resolve([community("linux")]));
    rerender({ text: "!lin" });
    expect(result.current.visible).toBe(true);
    expect(result.current.stale).toBe(true);
    expect(result.current.items).toHaveLength(1);
  });

  it("serves a repeated query from cache and hides when the caret leaves", async () => {
    const { searchCommunities, pending } = deferredSearch();
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    const { rerender, result } = renderHook(
      ({ text }: { text: string }) =>
        useMentionAutocomplete({ adapter, text, selection: sel(text) }),
      { initialProps: { text: "!li" } },
    );
    act(() => jest.advanceTimersByTime(200));
    await act(async () => pending[0].resolve([community("linux")]));
    rerender({ text: "!li " });
    expect(result.current.visible).toBe(false);
    rerender({ text: "!li" });
    expect(result.current.visible).toBe(true);
    act(() => jest.advanceTimersByTime(500));
    expect(searchCommunities).toHaveBeenCalledTimes(1);
  });

  it("select() returns the edit for the picked item", async () => {
    const search = jest.fn(async () => ({ items: [redditUser("spez")] }));
    const adapter = makeMockAdapter("reddit", { search } as any);
    const { result } = renderHook(() =>
      useMentionAutocomplete({
        adapter,
        text: "thanks u/sp",
        selection: sel("thanks u/sp"),
      }),
    );
    act(() => jest.advanceTimersByTime(200));
    await act(async () => {});
    let r: ReturnType<typeof result.current.select> = null;
    act(() => {
      r = result.current.select(result.current.items[0]);
    });
    expect(r!.text).toBe("thanks u/spez ");
  });
});

function Host({ adapter }: { adapter: SourceAdapter }) {
  const [value, setValue] = useState("");
  return (
    <MarkdownInput
      value={value}
      onChangeValue={setValue}
      source={adapter.source as "lemmy" | "reddit"}
      mentionAdapter={adapter}
      testID="md"
    />
  );
}

describe("MarkdownInput mention strip", () => {
  it("shows suggestions above the toolbar and inserts the tapped one", async () => {
    const searchCommunities = jest.fn(async () => ({
      items: [community("linux", 12345)],
    }));
    const adapter = makeMockAdapter("lemmy", { searchCommunities } as any);
    render(<Host adapter={adapter} />);
    const input = screen.getByTestId("md");
    fireEvent(input, "focus");
    fireEvent.changeText(input, "Try !lin");
    fireEvent(input, "selectionChange", {
      nativeEvent: { selection: { start: 8, end: 8 } },
    });
    act(() => jest.advanceTimersByTime(200));
    await act(async () => {});
    const item = screen.getByLabelText(
      "Link community linux at lemmy.world, 12k members",
    );
    fireEvent.press(item);
    expect(screen.getByTestId("md").props.value).toBe(
      "Try !linux@lemmy.world ",
    );
    expect(screen.queryByTestId("mention-suggestions")).toBeNull();
  });

  it("stays off without a mention adapter", () => {
    function Plain() {
      const [value, setValue] = useState("");
      return (
        <MarkdownInput
          value={value}
          onChangeValue={setValue}
          source="lemmy"
          testID="md"
        />
      );
    }
    render(<Plain />);
    const input = screen.getByTestId("md");
    fireEvent(input, "focus");
    fireEvent.changeText(input, "!linux");
    act(() => jest.advanceTimersByTime(500));
    expect(screen.queryByTestId("mention-suggestions")).toBeNull();
  });
});

describe("CommentComposer autocomplete", () => {
  it("searches the adapter that owns the identity by default", async () => {
    const search = jest.fn(async () => ({ items: [redditUser("spez")] }));
    const adapters = makeAdapters({
      reddit: { search, account: redditAccount } as any,
    });
    renderWithAdapters(
      <CommentComposer
        contextLabel="Replying"
        submitting={false}
        source="reddit"
        identity={redditAccount}
        onSubmit={jest.fn()}
        onCancel={jest.fn()}
      />,
      { adapters, initialSource: "reddit" },
    );
    const input = screen.getByLabelText("Comment text");
    fireEvent(input, "focus");
    fireEvent.changeText(input, "cc u/sp");
    fireEvent(input, "selectionChange", {
      nativeEvent: { selection: { start: 7, end: 7 } },
    });
    act(() => jest.advanceTimersByTime(200));
    await act(async () => {});
    expect(search).toHaveBeenCalledWith(
      "sp",
      "users",
      expect.objectContaining({ limit: 8 }),
    );
    fireEvent.press(screen.getByLabelText("Mention u/spez, 15 karma"));
    expect(screen.getByLabelText("Comment text").props.value).toBe(
      "cc u/spez ",
    );
  });
});

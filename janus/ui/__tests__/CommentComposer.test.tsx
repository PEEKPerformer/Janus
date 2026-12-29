import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import * as Reanimated from "react-native-reanimated";
import { CommentComposer } from "../components/CommentComposer";
import { peekCommentDraft, writeCommentDraft } from "../../app/drafts";
import { buildId } from "../../core/ids";
import type { AccountRef } from "../../core/adapter";

const hidden = { includeHiddenElements: true };

const me: AccountRef = {
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: "1",
  }),
  source: "lemmy",
  instance: "lemmy.world",
  username: "me",
  isGuest: false,
};

function setup(
  over: Partial<React.ComponentProps<typeof CommentComposer>> = {},
) {
  const onSubmit = jest.fn();
  const onCancel = jest.fn();
  const utils = render(
    <CommentComposer
      contextLabel="Replying to u/bob"
      submitting={false}
      onSubmit={onSubmit}
      onCancel={onCancel}
      {...over}
    />,
  );
  return { onSubmit, onCancel, ...utils };
}

const input = () => screen.getByLabelText("Comment text");

describe("CommentComposer — drafts (W1)", () => {
  it("restores a saved draft and can discard it", async () => {
    writeCommentDraft("reply:c1", "half-written reply");
    setup({ draftKey: "reply:c1" });
    await waitFor(() => expect(input().props.value).toBe("half-written reply"));
    expect(screen.getByText("Draft restored")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Discard restored draft"));
    expect(input().props.value).toBe("");
    expect(peekCommentDraft("reply:c1")).toBeUndefined();
  });

  it("autosaves after typing stops", () => {
    // Fake timers: the 400 ms debounce is stepped, not raced against
    // waitFor's 1 s wall-clock budget (which a loaded run can overrun).
    jest.useFakeTimers();
    try {
      setup({ draftKey: "reply:c2" });
      fireEvent.changeText(input(), "typing away");
      expect(peekCommentDraft("reply:c2")).toBeUndefined();
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(peekCommentDraft("reply:c2")).toBe("typing away");
    } finally {
      jest.useRealTimers();
    }
  });

  it("clears the draft when the host closes it after a successful submit", async () => {
    const { onSubmit, unmount } = setup({ draftKey: "reply:c3" });
    fireEvent.changeText(input(), "ship it");
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(onSubmit).toHaveBeenCalledWith("ship it");
    unmount();
    await waitFor(() => expect(peekCommentDraft("reply:c3")).toBeUndefined());
  });

  it("keeps the draft when the submit failed (error showing)", () => {
    const { rerender } = setup({ draftKey: "reply:c4" });
    fireEvent.changeText(input(), "try me");
    fireEvent.press(screen.getByLabelText("Post comment"));
    rerender(
      <CommentComposer
        contextLabel="Replying to u/bob"
        submitting={false}
        draftKey="reply:c4"
        error="Couldn't post your reply — try again"
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    screen.unmount();
    expect(peekCommentDraft("reply:c4")).toBe("try me");
  });

  it("speaks the submit error (iOS has no live regions, A2)", () => {
    const { rerender } = setup({ draftKey: "reply:c6" });
    rerender(
      <CommentComposer
        contextLabel="Replying to u/bob"
        submitting={false}
        draftKey="reply:c6"
        error="Couldn't post your reply — try again"
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toContain("Couldn't post your reply — try again");
  });
});

describe("CommentComposer — cancel guard (W1, W26)", () => {
  it("closes straight away when nothing was written", () => {
    const { onCancel } = setup();
    fireEvent.press(screen.getByLabelText("Cancel comment"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("asks Discard / Save draft / Keep editing when there is text", async () => {
    const { onCancel } = setup({ draftKey: "reply:c5" });
    fireEvent.changeText(input(), "precious words");
    fireEvent.press(screen.getByLabelText("Cancel comment"));
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByText("Keep editing", hidden)).toBeTruthy();

    fireEvent.press(screen.getByText("Save draft", hidden));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    expect(peekCommentDraft("reply:c5")).toBe("precious words");
  });

  it("discard clears the draft", async () => {
    writeCommentDraft("reply:c6", "old");
    const { onCancel } = setup({ draftKey: "reply:c6" });
    await waitFor(() => expect(input().props.value).toBe("old"));
    fireEvent.changeText(input(), "old and new");
    fireEvent.press(screen.getByLabelText("Cancel comment"));
    fireEvent.press(screen.getByText("Discard reply", hidden));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    expect(peekCommentDraft("reply:c6")).toBeUndefined();
  });

  it("tapping the backdrop never discards", () => {
    const { onCancel } = setup();
    fireEvent.changeText(input(), "text");
    fireEvent.press(screen.getByTestId("composer-backdrop", hidden));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("is a VoiceOver modal whose escape runs the cancel flow", () => {
    const { onCancel, UNSAFE_root } = setup();
    const modal = UNSAFE_root.findAll(
      (n: { props: Record<string, unknown> }) =>
        n.props.accessibilityViewIsModal === true,
    )[0];
    expect(modal).toBeTruthy();
    act(() => modal.props.onAccessibilityEscape());
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("CommentComposer — errors, edit, identity, parent, subject", () => {
  it("shows an inline error with Retry (W3)", () => {
    const onRetry = jest.fn();
    setup({ error: "Slow down — try again in a minute", onRetry });
    expect(screen.getByText("Slow down — try again in a minute")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Retry"));
    expect(onRetry).toHaveBeenCalled();
  });

  it("Retry re-submits the current text when no handler is given", () => {
    const { onSubmit } = setup({ error: "Failed", initialText: "again" });
    fireEvent.press(screen.getByLabelText("Retry"));
    expect(onSubmit).toHaveBeenCalledWith("again");
  });

  it("disables Save until an edit actually changes the text (W33)", () => {
    const { onSubmit } = setup({ submitLabel: "Save", initialText: "same" });
    fireEvent.press(screen.getByLabelText("Save"));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.changeText(input(), "same, but better");
    fireEvent.press(screen.getByLabelText("Save"));
    expect(onSubmit).toHaveBeenCalledWith("same, but better");
  });

  it("blocks submit past the character limit (W9)", () => {
    const { onSubmit } = setup({ limit: 10 });
    fireEvent.changeText(input(), "x".repeat(11));
    expect(screen.getByText("11 / 10")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("says which account you're writing as (W6)", () => {
    setup({ identity: me });
    expect(screen.getByLabelText("as me on lemmy.world")).toBeTruthy();
  });

  it("the parent's excerpt is drawn, so its spoilers stay hidden", () => {
    setup({
      parent: {
        author: "u/bob",
        markdown: ">!Snape dies!< in **the end**, see [this](https://a.com)",
      },
    });
    expect(screen.queryByText(/Snape/)).toBeNull();
    expect(screen.getByText("the end")).toBeTruthy();
    expect(screen.queryByText(/\*\*|https:/)).toBeNull();
  });

  it("shows the parent and quotes it at the caret (W7)", () => {
    setup({ parent: { author: "u/bob", markdown: "original point" } });
    expect(screen.getByText("original point")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Quote u/bob"));
    expect(input().props.value).toBe("> original point\n\n");
  });

  it("sends a subject when asked for one (W37)", () => {
    const { onSubmit } = setup({ submitLabel: "Send", subject: {} });
    fireEvent.changeText(screen.getByLabelText("Message subject"), "Hello");
    fireEvent.changeText(input(), "body");
    fireEvent.press(screen.getByLabelText("Send"));
    expect(onSubmit).toHaveBeenCalledWith("body", { subject: "Hello" });
  });

  it("preview switches the input for rendered markdown (W27)", () => {
    setup({ initialText: "**hi**" });
    fireEvent.press(screen.getByLabelText("Editor: Preview"));
    expect(screen.queryByLabelText("Comment text")).toBeNull();
    // Format buttons are disabled while previewing (W25).
    expect(
      screen.getByLabelText("Bold").props.accessibilityState.disabled,
    ).toBe(true);
  });
});

jest.mock("../imagePicker", () => ({
  pickLibraryImage: jest.fn(async () => ({
    kind: "picked",
    file: { uri: "file:///p.jpg", name: "p.jpg", mimeType: "image/jpeg" },
  })),
}));

describe("CommentComposer — image uploads (review #4)", () => {
  it("can't post while an image is still uploading", async () => {
    let finish!: (url: string) => void;
    const onUploadImage = jest.fn(
      () => new Promise<string>((r) => (finish = r)),
    );
    const { onSubmit } = setup({ onUploadImage, draftKey: "reply:u1" });
    fireEvent.changeText(input(), "look:");
    fireEvent.press(screen.getByLabelText("Insert image"));
    await waitFor(() => expect(onUploadImage).toHaveBeenCalled());
    expect(input().props.value).toMatch(/Uploading image/);
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(onSubmit).not.toHaveBeenCalled();
    // The placeholder never reaches the autosaved draft.
    await waitFor(() =>
      expect(peekCommentDraft("reply:u1")?.trim()).toBe("look:"),
    );
    await act(async () => finish("https://img/x.png"));
    expect(input().props.value).toMatch(/!\[\]\(https:\/\/img\/x\.png\)/);
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.stringContaining("![](https://img/x.png)"),
    );
  });

  it("a failed upload says why instead of silently dropping the image", async () => {
    const onUploadImage = jest.fn(async () => {
      throw new Error("boom");
    });
    setup({ onUploadImage, source: "lemmy" });
    fireEvent.press(screen.getByLabelText("Insert image"));
    await waitFor(() => expect(onUploadImage).toHaveBeenCalled());
    expect(await screen.findByLabelText("Dismiss upload error")).toBeTruthy();
    expect(input().props.value).not.toMatch(/Uploading image/);
  });

  it("keeps the caret after the image once the upload lands, not mid-URL (demo QA)", async () => {
    let finish!: (url: string) => void;
    const onUploadImage = jest.fn(
      () => new Promise<string>((r) => (finish = r)),
    );
    setup({ onUploadImage, source: "lemmy" });
    fireEvent.press(screen.getByLabelText("Insert image"));
    await waitFor(() => expect(onUploadImage).toHaveBeenCalled());
    await act(async () => finish("https://img.example/long/path/1200/900"));
    const value: string = input().props.value;
    // Caret right after "![](…) " (where it sat after the placeholder).
    expect(input().props.selection).toEqual({
      start: value.length,
      end: value.length,
    });
  });

  it("Retry re-sends the same image without re-picking (demo QA)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const picker = require("../imagePicker").pickLibraryImage as jest.Mock;
    picker.mockClear();
    const onUploadImage = jest
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("https://img/ok.png");
    setup({ onUploadImage, source: "lemmy" });
    fireEvent.press(screen.getByLabelText("Insert image"));
    fireEvent.press(await screen.findByLabelText("Retry upload"));
    await waitFor(() =>
      expect(input().props.value).toMatch(/!\[\]\(https:\/\/img\/ok\.png\)/),
    );
    expect(onUploadImage).toHaveBeenCalledTimes(2);
    expect(onUploadImage.mock.calls[1][0]).toBe(onUploadImage.mock.calls[0][0]);
    expect(picker).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Dismiss upload error")).toBeNull();
  });
});

describe("CommentComposer — Save draft mid-submit (review #6)", () => {
  it("keeps the saved draft when the in-flight submit then fails", async () => {
    let fail!: (e: Error) => void;
    const onSubmit = jest.fn(
      () => new Promise<void>((_res, rej) => (fail = rej)),
    );
    const onCancel = jest.fn();
    const { unmount } = render(
      <CommentComposer
        contextLabel="Replying to u/bob"
        submitting={false}
        draftKey="reply:s1"
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    );
    fireEvent.changeText(input(), "important reply");
    fireEvent.press(screen.getByLabelText("Post comment"));
    fireEvent.press(screen.getByLabelText("Cancel comment"));
    fireEvent.press(screen.getByText("Save draft", hidden));
    expect(onCancel).toHaveBeenCalled();
    unmount(); // the host closes the composer
    expect(peekCommentDraft("reply:s1")).toBe("important reply");
    await act(async () => fail(new Error("network")));
    expect(peekCommentDraft("reply:s1")).toBe("important reply");
  });

  it("clears it once the in-flight submit succeeds", async () => {
    let ok!: () => void;
    const onSubmit = jest.fn(() => new Promise<void>((res) => (ok = res)));
    const { unmount } = render(
      <CommentComposer
        contextLabel="Replying to u/bob"
        submitting={false}
        draftKey="reply:s2"
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    fireEvent.changeText(input(), "posted anyway");
    fireEvent.press(screen.getByLabelText("Post comment"));
    fireEvent.press(screen.getByLabelText("Cancel comment"));
    fireEvent.press(screen.getByText("Save draft", hidden));
    unmount();
    await act(async () => ok());
    await waitFor(() => expect(peekCommentDraft("reply:s2")).toBeUndefined());
  });
});

describe("CommentComposer — coming and going", () => {
  it("comes up from below with the dim, instead of being there in one frame", () => {
    const style = jest
      .spyOn(Reanimated, "useAnimatedStyle")
      .mockImplementation(((fn: () => object) => fn()) as never);
    const spring = jest.spyOn(Reanimated, "withSpring");
    setup();
    // As first drawn, before the spring has moved anything.
    const drawn = (n: any) => StyleSheet.flatten(n.props.style ?? {});
    let dim: any = screen.getByTestId("composer-backdrop", hidden);
    while (dim && drawn(dim).opacity === undefined) dim = dim.parent;
    expect(drawn(dim).opacity).toBe(0);
    const [sheet] = screen.UNSAFE_root.findAll(
      (n: any) => n.props.accessibilityViewIsModal === true,
    );
    expect(drawn(sheet).transform[0].translateY).toBeGreaterThan(200);
    expect(spring.mock.calls.map(([to]) => to)).toContain(1);
    style.mockRestore();
    spring.mockRestore();
  });

  it("slides out before the host takes it down", () => {
    let done: ((finished: boolean) => void) | undefined;
    const timing = jest.spyOn(Reanimated, "withTiming").mockImplementation(((
      to: unknown,
      _config: unknown,
      cb?: (finished: boolean) => void,
    ) => {
      done = cb;
      return to;
    }) as never);
    const { onCancel } = setup();
    fireEvent.press(screen.getByLabelText("Cancel comment"));
    expect(timing).toHaveBeenCalledWith(
      0,
      expect.anything(),
      expect.anything(),
    );
    expect(onCancel).not.toHaveBeenCalled();
    act(() => done!(true));
    expect(onCancel).toHaveBeenCalledTimes(1);
    timing.mockRestore();
  });
});

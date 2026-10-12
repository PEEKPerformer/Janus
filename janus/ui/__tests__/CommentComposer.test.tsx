import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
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

  it("autosaves after typing stops", async () => {
    setup({ draftKey: "reply:c2" });
    fireEvent.changeText(input(), "typing away");
    await waitFor(() =>
      expect(peekCommentDraft("reply:c2")).toBe("typing away"),
    );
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

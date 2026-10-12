import React from "react";
import { AccessibilityInfo } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ModActionSheet } from "../components/ModActionSheet";
import { UserTagEditor } from "../components/UserTagEditor";
import { LemmyLoginModal } from "../components/LemmyLoginModal";
import { LemmyInstanceModal } from "../components/LemmyInstanceModal";
import type { SourceAdapter } from "../../core/adapter";

const items = [
  {
    label: "Approve",
    icon: "checkmark" as const,
    action: { kind: "approve" as const },
  },
  {
    label: "Remove",
    icon: "trash" as const,
    action: { kind: "remove" as const },
    destructive: true,
  },
];

describe("ModActionSheet (on Sheet)", () => {
  it("runs onSelect after the sheet has closed, not mid-dismiss", () => {
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const { rerender } = render(
      <ModActionSheet
        visible
        title="Moderate post"
        items={items}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    expect(screen.getByText("Moderate post")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Remove" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    // Caller clears its item source on close → items = [].
    rerender(
      <ModActionSheet
        visible={false}
        title="Moderate post"
        items={[]}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    expect(onSelect).toHaveBeenCalledWith({ kind: "remove" });
  });

  it("is a VoiceOver modal; escape closes without acting", () => {
    const onSelect = jest.fn();
    const onClose = jest.fn();
    render(
      <ModActionSheet
        visible
        title="Moderate comment"
        items={items}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    const sheet = screen.getByTestId("mod-action-sheet");
    expect(sheet.props.accessibilityViewIsModal).toBe(true);
    fireEvent(sheet, "accessibilityEscape");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Dismiss moderation menu" }),
    ).toBeTruthy();
  });
});

describe("UserTagEditor (on Sheet)", () => {
  it("saves the trimmed label with the chosen colour", () => {
    const onSave = jest.fn();
    const onClose = jest.fn();
    render(
      <UserTagEditor
        visible
        handle="u/alice"
        onSave={onSave}
        onClose={onClose}
      />,
    );
    fireEvent.changeText(screen.getByLabelText("Tag text"), "  GPU expert ");
    fireEvent.press(screen.getByRole("radio", { name: "Tag color mint" }));
    fireEvent.press(screen.getByRole("button", { name: "Save tag" }));
    expect(onSave).toHaveBeenCalledWith({
      label: "GPU expert",
      color: "#18d6a6",
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("offers Remove only for an existing tag", () => {
    const onSave = jest.fn();
    const { rerender } = render(
      <UserTagEditor
        visible
        handle="u/alice"
        onSave={onSave}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Remove tag" })).toBeNull();
    rerender(
      <UserTagEditor
        visible
        handle="u/alice"
        current={{ label: "old", color: "#8b7cff" }}
        onSave={onSave}
        onClose={() => {}}
      />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Remove tag" }));
    expect(onSave).toHaveBeenCalledWith(null);
  });

  it("is a VoiceOver modal", () => {
    const onClose = jest.fn();
    render(
      <UserTagEditor
        visible
        handle="u/bob"
        onSave={() => {}}
        onClose={onClose}
      />,
    );
    const sheet = screen.getByTestId("user-tag-editor");
    expect(sheet.props.accessibilityViewIsModal).toBe(true);
    fireEvent(sheet, "accessibilityEscape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("full-screen login overlays trap VoiceOver", () => {
  const adapter = {
    instance: "lemmy.world",
    completeLogin: jest.fn(),
  } as unknown as SourceAdapter;

  it("LemmyLoginModal: modal root, escape + Cancel close it", () => {
    const onClose = jest.fn();
    render(
      <LemmyLoginModal
        adapter={adapter}
        onSuccess={() => {}}
        onClose={onClose}
      />,
    );
    const root = screen.getByTestId("lemmy-login");
    expect(root.props.accessibilityViewIsModal).toBe(true);
    fireEvent(root, "accessibilityEscape");
    fireEvent.press(screen.getByRole("button", { name: "Cancel login" }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("header", { name: "Log in to Lemmy" }),
    ).toBeTruthy();
  });

  it("LemmyInstanceModal: modal root, escape + close button close it", () => {
    const onClose = jest.fn();
    render(
      <LemmyInstanceModal
        current="lemmy.world"
        onSelect={() => {}}
        onClose={onClose}
      />,
    );
    const root = screen.getByTestId("lemmy-instance-picker");
    expect(root.props.accessibilityViewIsModal).toBe(true);
    fireEvent(root, "accessibilityEscape");
    fireEvent.press(
      screen.getByRole("button", { name: "Close instance picker" }),
    );
    expect(onClose).toHaveBeenCalledTimes(2);
    // The current instance is the checked radio of the set.
    expect(
      screen.getByRole("radio", { name: "lemmy.world" }).props
        .accessibilityState,
    ).toEqual(expect.objectContaining({ checked: true }));
  });

  it("each overlay moves VoiceOver focus to its title on open (A3)", () => {
    jest.useFakeTimers();
    try {
      for (const el of [
        <LemmyLoginModal
          key="l"
          adapter={adapter}
          onSuccess={() => {}}
          onClose={() => {}}
        />,
        <LemmyInstanceModal
          key="i"
          current="lemmy.world"
          onSelect={() => {}}
          onClose={() => {}}
        />,
      ]) {
        (AccessibilityInfo.sendAccessibilityEvent as jest.Mock).mockClear();
        const r = render(el);
        act(() => jest.advanceTimersByTime(400));
        expect(AccessibilityInfo.sendAccessibilityEvent).toHaveBeenCalledWith(
          expect.anything(),
          "focus",
        );
        r.unmount();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("LemmyLoginModal speaks a failed login and reports busy (A2, A31)", async () => {
    let reject: (e: Error) => void = () => {};
    const failing = {
      instance: "lemmy.world",
      completeLogin: jest.fn(() => new Promise((_res, rej) => (reject = rej))),
    } as unknown as SourceAdapter;
    render(
      <LemmyLoginModal
        adapter={failing}
        onSuccess={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.changeText(screen.getByLabelText("Username or email"), "bob");
    fireEvent.changeText(screen.getByLabelText("Password"), "pw");
    fireEvent.press(screen.getByRole("button", { name: "Log in" }));
    const busyBtn = screen.getByRole("button", { name: "Logging in" });
    expect(busyBtn.props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => reject(new Error("Incorrect password")));
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toContain("Couldn't log in. Incorrect password");
  });
});

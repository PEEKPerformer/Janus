import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { PromoSlot } from "../../screens/feed/PromoSlot";
import { __setScreenReader } from "../../a11y";

function renderTip() {
  return render(
    <PromoSlot
      kind="tip"
      navigation={{ navigate: jest.fn() } as never}
      onDismissApproval={jest.fn()}
      galleryOffer={{ accept: jest.fn(), dismiss: jest.fn() }}
      onDismissHero={jest.fn()}
      onSignInReddit={jest.fn()}
    />,
  );
}

describe("PromoSlot tip (A36)", () => {
  it("says long-press without VoiceOver", () => {
    renderTip();
    expect(screen.getByText(/^Long-press any post/)).toBeTruthy();
  });

  it("points VoiceOver users at the More actions rotor item", () => {
    renderTip();
    act(() => __setScreenReader(true));
    expect(screen.getByText(/More actions/)).toBeTruthy();
    expect(screen.queryByText(/^Long-press any post/)).toBeNull();
  });
});

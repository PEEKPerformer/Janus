import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { CommunityAvatar, CommunityRow } from "../components/CommunityRow";

const linux = {
  id: "lemmy:lemmy.ml:community:9",
  source: "lemmy" as const,
  instance: "lemmy.ml",
  name: "linux",
  handle: "linux",
  icon: "https://lemmy.ml/pictrs/image/linux.png",
};

describe("CommunityRow avatar", () => {
  it("keys the icon by community, so a recycled row never shows the previous one's", () => {
    const view = render(<CommunityRow community={linux} onPress={() => {}} />);
    expect(screen.getByTestId("community-avatar-img").props.recyclingKey).toBe(
      linux.id,
    );
    view.rerender(
      <CommunityRow
        community={{
          ...linux,
          id: "lemmy:lemmy.ml:community:10",
          icon: "https://lemmy.ml/pictrs/image/rust.png",
        }}
        onPress={() => {}}
      />,
    );
    expect(screen.getByTestId("community-avatar-img").props.recyclingKey).toBe(
      "lemmy:lemmy.ml:community:10",
    );
  });

  it("falls back to the icon url as the key when there's no id", () => {
    render(
      <CommunityAvatar community={{ source: "lemmy", icon: linux.icon }} />,
    );
    expect(screen.getByTestId("community-avatar-img").props.recyclingKey).toBe(
      linux.icon,
    );
  });

  it("falls back to the source glyph when the icon fails to load", () => {
    const view = render(<CommunityAvatar community={linux} />);
    act(() => screen.getByTestId("community-avatar-img").props.onError());
    expect(screen.queryByTestId("community-avatar-img")).toBeNull();
    // A different community's icon (recycled row) gets its own chance.
    view.rerender(
      <CommunityAvatar
        community={{ ...linux, icon: "https://lemmy.ml/pictrs/image/rust.png" }}
      />,
    );
    expect(screen.getByTestId("community-avatar-img")).toBeTruthy();
  });
});

describe("CommunityRow title", () => {
  it("drops the @home from a remote handle — the origin pill shows it", () => {
    render(
      <CommunityRow
        community={{ ...linux, handle: "memes@lemmy.world", name: "memes" }}
        primary="handle"
        onPress={() => {}}
      />,
    );
    expect(screen.getByText("memes")).toBeTruthy();
    expect(screen.queryByText("memes@lemmy.world")).toBeNull();
    expect(screen.getByText("lemmy.world")).toBeTruthy();
  });
});

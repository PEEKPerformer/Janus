import React from "react";
import { render, screen } from "@testing-library/react-native";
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
});

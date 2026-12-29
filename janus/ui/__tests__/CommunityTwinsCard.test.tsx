import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { CommunityTwinsCard } from "../components/CommunityTwinsCard";
import { curatedTwinsFor } from "../../app/communityTwins";
import type { Community } from "../../core/model";
import { makeAdapters, renderWithAdapters, settle } from "./testUtils";

const mockToast = jest.fn();
jest.mock("../components/Toast", () => ({
  ...jest.requireActual("../components/Toast"),
  showToast: (t: unknown) => mockToast(t),
}));

const linux = {
  id: "reddit:www.reddit.com:community:linux",
  source: "reddit",
  instance: "www.reddit.com",
  name: "linux",
  handle: "r/linux",
} as unknown as Community & { source: "reddit" };
const lemmyLinux = {
  id: "lemmy:lemmy.ml:community:1",
  source: "lemmy",
  instance: "lemmy.ml",
  name: "linux",
  handle: "linux",
} as unknown as Community & { source: "lemmy" };

beforeEach(() => mockToast.mockClear());

describe("CommunityTwinsCard", () => {
  it("a Lemmy twin that can't be resolved says so", async () => {
    const [twin] = curatedTwinsFor(linux);
    const onOpenCommunity = jest.fn();
    renderWithAdapters(
      <CommunityTwinsCard
        community={linux}
        onOpenCommunity={onOpenCommunity}
      />,
      {
        adapters: makeAdapters({
          lemmy: {
            resolveRemoteUrl: async () => {
              throw new Error("couldn't resolve");
            },
          },
        }),
      },
    );
    fireEvent.press(screen.getByText(twin.handle));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith({
        message: `Couldn't open ${twin.handle}`,
        tone: "danger",
      }),
    );
    expect(onOpenCommunity).not.toHaveBeenCalled();
  });

  it("a subreddit twin opens at once, no lookup first", async () => {
    const [twin] = curatedTwinsFor(lemmyLinux);
    const onOpenCommunity = jest.fn();
    renderWithAdapters(
      <CommunityTwinsCard
        community={lemmyLinux}
        onOpenCommunity={onOpenCommunity}
      />,
    );
    await settle();
    fireEvent.press(screen.getByText(twin.handle));
    expect(onOpenCommunity).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `reddit:www.reddit.com:community:${twin.name}`,
        handle: twin.handle,
      }),
    );
  });
});

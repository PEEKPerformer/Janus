import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import {
  MergedDiscussionScreen,
  discussionsSubtitle,
} from "../screens/MergedDiscussionScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import {
  lemmyCommentsFixture,
  lemmyListFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { Post } from "../../core/model";

const a = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const b: Post = {
  ...mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world"),
  community: {
    ...a.community,
    id: "lemmy:lemmy.world:community:77" as never,
    handle: "other",
  },
};
const comments = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, a.id, "lemmy.world"),
);

describe("MergedDiscussionScreen (T21)", () => {
  it("names the networks actually involved", () => {
    expect(discussionsSubtitle([a, b])).toBe("2 communities on Lemmy");
    expect(discussionsSubtitle([a, { ...b, source: "reddit" } as Post])).toBe(
      "2 communities across Reddit and Lemmy",
    );
  });

  it("a failed section says so with its own Retry; authors open profiles", async () => {
    let failB = true;
    const getComments = jest.fn(async (id: string) => {
      if (id === b.id && failB) throw new Error("down");
      return { items: id === a.id ? comments : [] };
    });
    renderWithAdapters(
      <MergedDiscussionScreen
        navigation={mockNavigation as any}
        route={mockRoute({ posts: [a, b] }) as any}
      />,
      { adapters: makeAdapters({ lemmy: { getComments } as any }) },
    );
    expect(await screen.findByText("OP top comment")).toBeTruthy();
    expect(
      await screen.findByText("Couldn't load this discussion."),
    ).toBeTruthy();
    // Not mistaken for an empty thread.
    expect(screen.queryByText("No comments here yet.")).toBeNull();
    failB = false;
    fireEvent.press(screen.getByLabelText("Retry other"));
    expect(await screen.findByText("No comments here yet.")).toBeTruthy();
    fireEvent.press(screen.getAllByLabelText(/alice\. Tap for profile/)[0]);
    await waitFor(() =>
      expect(mockNavigation.navigate).toHaveBeenCalledWith(
        "Profile",
        expect.objectContaining({ handle: "alice" }),
      ),
    );
  });
});

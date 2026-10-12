/** W33: PostScreen edits its post in the full Compose screen. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { PostScreen } from "../screens/PostScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { emitPostEdited } from "../postEdits";
import { buildId } from "../../core/ids";

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");

const author = {
  account: {
    id: post.author.id,
    source: "lemmy" as const,
    instance: "lemmy.world",
    username: post.author.username,
    isGuest: false,
  },
};

beforeEach(() => jest.clearAllMocks());

describe("PostScreen — edit post (W33)", () => {
  it("“Edit post” opens Compose in edit mode for this post", async () => {
    const adapters = makeAdapters({
      lemmy: { ...author, getComments: async () => ({ items: [] }) },
    });
    renderWithAdapters(
      <PostScreen
        navigation={mockNavigation as any}
        route={mockRoute({ post }) as any}
      />,
      { adapters },
    );
    await screen.findByText("No comments yet");
    fireEvent.press(screen.getByLabelText("More"));
    fireEvent.press(await screen.findByLabelText("Edit post"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Compose", {
      editPost: expect.objectContaining({ id: post.id }),
    });
  });

  it("patches its header when Compose reports the edit", async () => {
    const adapters = makeAdapters({
      lemmy: { ...author, getComments: async () => ({ items: [] }) },
    });
    renderWithAdapters(
      <PostScreen
        navigation={mockNavigation as any}
        route={mockRoute({ post }) as any}
      />,
      { adapters },
    );
    await screen.findByText("No comments yet");
    expect(screen.getByText(post.title)).toBeTruthy();
    act(() => {
      emitPostEdited({
        ...post,
        id: buildId({
          source: "lemmy",
          instance: "lemmy.world",
          kind: "post",
          nativeId: "other",
        }),
        title: "Nope",
      });
      emitPostEdited({
        ...post,
        title: "A better title",
        body: { markdown: "Fresh body", text: "Fresh body" },
      });
    });
    expect(screen.getByText("A better title")).toBeTruthy();
    expect(screen.queryByText("Nope")).toBeNull();
    expect(screen.getByText("Fresh body")).toBeTruthy();
    // Editing again starts from the edited version.
    fireEvent.press(screen.getByLabelText("More"));
    fireEvent.press(await screen.findByLabelText("Edit post"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Compose", {
      editPost: expect.objectContaining({ title: "A better title" }),
    });
  });
});

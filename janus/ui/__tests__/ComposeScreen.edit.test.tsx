/**
 * ComposeScreen: edit mode (W33), the Reddit spoiler toggle and rules link
 * (W34), and alt text on image posts (W14).
 */
import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import {
  ComposeScreen,
  postBodyEditable,
  postEditChanges,
} from "../screens/ComposeScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyPost, mapLemmyCommunity } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { SubmissionPendingError, type AccountRef } from "../../core/adapter";
import type { Community, Post } from "../../core/model";
import { listPostDrafts, savePostDraft } from "../../app/drafts";
import { onPostEdited } from "../postEdits";

jest.mock("../imagePicker", () => ({
  pickLibraryImages: jest.fn(async () => [
    { uri: "file:///p.jpg", name: "p.jpg", mimeType: "image/jpeg" },
  ]),
}));

function me(source: "reddit" | "lemmy"): AccountRef {
  const instance = source === "reddit" ? "www.reddit.com" : "lemmy.world";
  return {
    id: buildId({ source, instance, kind: "user", nativeId: "me" }),
    source,
    instance,
    username: "me",
    isGuest: false,
  };
}

const lemmyPost: Post = {
  ...mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world"),
  title: "Original title",
  body: { markdown: "Original body", text: "Original body" },
  externalLink: undefined,
  media: [],
  isNSFW: false,
};

const redditPost: Post = {
  ...lemmyPost,
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "post",
    nativeId: "t3_abc",
  }),
  source: "reddit",
  instance: "www.reddit.com",
  community: {
    id: buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "community",
      nativeId: "pics",
    }),
    name: "pics",
    handle: "r/pics",
  },
  isSpoiler: false,
  ext: { source: "reddit" } as Post["ext"],
};

const lemmyCommunity: Community = mapLemmyCommunity(
  {
    community: {
      id: 7,
      name: "technology",
      title: "technology",
      local: true,
      actor_id: "https://lemmy.world/c/technology",
    },
    counts: { subscribers: 50 },
  },
  "lemmy.world",
);

const redditCommunity = {
  ...lemmyCommunity,
  id: redditPost.community.id,
  source: "reddit",
  instance: "www.reddit.com",
  name: "pics",
  handle: "r/pics",
  ext: { source: "reddit" },
} as unknown as Community;

function editProps(editPost: Post) {
  return {
    navigation: mockNavigation as any,
    route: mockRoute({ editPost }) as any,
  };
}
function createProps(presetCommunity: Community) {
  return {
    navigation: mockNavigation as any,
    route: mockRoute({ presetCommunity }) as any,
  };
}

beforeEach(() => jest.clearAllMocks());

describe("postEditChanges / postBodyEditable", () => {
  const caps = { title: true, url: true, body: true, spoiler: false };
  const same = {
    title: "Original title",
    body: "Original body",
    url: "",
    nsfw: false,
    spoiler: false,
  };

  it("is null when nothing changed", () => {
    expect(postEditChanges(lemmyPost, same, caps)).toBeNull();
  });

  it("lists only the changed, editable fields", () => {
    expect(
      postEditChanges(
        lemmyPost,
        { ...same, title: " New ", nsfw: true, spoiler: true },
        caps,
      ),
    ).toEqual({ id: lemmyPost.id, title: "New", nsfw: true });
    // Reddit: the title isn't editable, so a changed title is no change.
    expect(
      postEditChanges(
        redditPost,
        { ...same, title: "New" },
        { title: false, url: false, body: true, spoiler: true },
      ),
    ).toBeNull();
  });

  it("only Reddit self posts have an editable body", () => {
    expect(postBodyEditable(lemmyPost)).toBe(true);
    expect(postBodyEditable(redditPost)).toBe(true);
    expect(
      postBodyEditable({
        ...redditPost,
        body: {},
        externalLink: "https://x.com",
      }),
    ).toBe(false);
  });
});

describe("ComposeScreen edit mode (W33)", () => {
  it("prefills a Lemmy post, saves only what changed, and goes back", async () => {
    const updated = { ...lemmyPost, title: "Better title" };
    const editPost = jest.fn(async () => updated);
    const adapters = makeAdapters({
      lemmy: { editPost, account: me("lemmy") },
    });
    const heard: Post[] = [];
    const off = onPostEdited((p) => heard.push(p));
    renderWithAdapters(<ComposeScreen {...editProps(lemmyPost)} />, {
      adapters,
    });
    const title = screen.getByLabelText("Post title");
    expect(title.props.value).toBe("Original title");
    expect(screen.getByLabelText("Post body").props.value).toBe(
      "Original body",
    );
    expect(screen.getByLabelText("Link URL")).toBeTruthy();
    // No kind switcher or community picker in edit mode.
    expect(screen.queryByTestId("post-kind")).toBeNull();
    const save = screen.getByLabelText("Save changes");
    expect(save.props.accessibilityState.disabled).toBe(true);

    fireEvent.changeText(title, "Better title");
    fireEvent.press(screen.getByLabelText("Save changes"));
    await waitFor(() => expect(mockNavigation.goBack).toHaveBeenCalled());
    expect(editPost).toHaveBeenCalledWith({
      id: lemmyPost.id,
      title: "Better title",
    });
    expect(heard).toEqual([updated]);
    off();
  });

  it("Reddit: the title is read-only with a note; spoiler/NSFW can change", async () => {
    const editPost = jest.fn(async () => redditPost);
    const adapters = makeAdapters({
      reddit: { editPost, account: me("reddit") },
    });
    renderWithAdapters(<ComposeScreen {...editProps(redditPost)} />, {
      adapters,
    });
    expect(screen.getByLabelText("Post title").props.editable).toBe(false);
    expect(screen.getByTestId("title-locked-note")).toBeTruthy();
    expect(screen.queryByLabelText("Link URL")).toBeNull();
    fireEvent.press(screen.getByTestId("spoiler-toggle"));
    fireEvent.press(screen.getByLabelText("Save changes"));
    await waitFor(() =>
      expect(editPost).toHaveBeenCalledWith({
        id: redditPost.id,
        spoiler: true,
      }),
    );
  });

  it("never touches the create-post drafts", async () => {
    await savePostDraft({
      community: lemmyCommunity,
      communityId: lemmyCommunity.id,
      title: "A draft",
      body: "draft body",
      kind: "self",
      ts: 1,
    });
    const adapters = makeAdapters({ lemmy: { account: me("lemmy") } });
    renderWithAdapters(<ComposeScreen {...editProps(lemmyPost)} />, {
      adapters,
    });
    fireEvent.changeText(screen.getByLabelText("Post body"), "edited body");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(screen.queryByTestId("draft-banner")).toBeNull();
    expect(screen.queryByTestId("other-draft-banner")).toBeNull();
    const drafts = await listPostDrafts();
    expect(drafts.map((d) => d.title)).toEqual(["A draft"]);
  });

  it("shows an inline error when the save fails", async () => {
    const editPost = jest.fn(async () => {
      throw new Error("boom");
    });
    const adapters = makeAdapters({
      lemmy: { editPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...editProps(lemmyPost)} />, {
      adapters,
    });
    fireEvent.changeText(screen.getByLabelText("Post title"), "x");
    fireEvent.press(screen.getByLabelText("Save changes"));
    expect(await screen.findByText(/save your edit/i)).toBeTruthy();
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });

  it("saved but not read back is saved: it shows what was typed and closes", async () => {
    const adapters = makeAdapters({
      reddit: {
        account: me("reddit"),
        editPost: async () => {
          throw new SubmissionPendingError(
            "Saved. Reddit is slow to show the edit.",
          );
        },
      },
    });
    const heard: Post[] = [];
    const off = onPostEdited((p) => heard.push(p));
    renderWithAdapters(<ComposeScreen {...editProps(redditPost)} />, {
      adapters,
    });
    fireEvent.changeText(screen.getByLabelText("Post body"), "Rewritten");
    fireEvent.press(screen.getByTestId("spoiler-toggle"));
    fireEvent.press(screen.getByLabelText("Save changes"));
    await waitFor(() => expect(mockNavigation.goBack).toHaveBeenCalled());
    expect(heard).toEqual([
      {
        ...redditPost,
        body: { markdown: "Rewritten", text: "Rewritten" },
        isSpoiler: true,
      },
    ]);
    expect(screen.queryByTestId("compose-error")).toBeNull();
    off();
  });
});

describe("ComposeScreen spoiler + rules (W34)", () => {
  it("Reddit: sends spoiler and links the community rules", async () => {
    const submitPost = jest.fn(async () => redditPost);
    const getCommunityRules = jest.fn(async () => [
      { name: "Be nice", description: { text: "Seriously." } },
    ]);
    const adapters = makeAdapters({
      reddit: { submitPost, getCommunityRules, account: me("reddit") },
    });
    renderWithAdapters(<ComposeScreen {...createProps(redditCommunity)} />, {
      adapters,
    });
    await screen.findByTestId("posting-as");
    fireEvent.changeText(screen.getByLabelText("Post title"), "Ending!");
    fireEvent.press(screen.getByTestId("spoiler-toggle"));
    fireEvent.press(screen.getByTestId("community-rules"));
    expect(
      await screen.findByText("1. Be nice", { includeHiddenElements: true }),
    ).toBeTruthy();
    fireEvent.press(
      screen.getByLabelText("Submit post", { includeHiddenElements: true }),
    );
    await waitFor(() =>
      expect(submitPost).toHaveBeenCalledWith(
        expect.objectContaining({ spoiler: true }),
      ),
    );
  });

  it("Lemmy: no spoiler toggle and no rules link", async () => {
    const adapters = makeAdapters({ lemmy: { account: me("lemmy") } });
    renderWithAdapters(<ComposeScreen {...createProps(lemmyCommunity)} />, {
      adapters,
    });
    await screen.findByTestId("posting-as");
    expect(screen.queryByTestId("spoiler-toggle")).toBeNull();
    expect(screen.queryByTestId("community-rules")).toBeNull();
  });
});

describe("ComposeScreen image alt text (W14)", () => {
  it("Lemmy image posts send alt_text", async () => {
    const submitPost = jest.fn(async () => lemmyPost);
    const uploadImage = jest.fn(async () => ({
      url: "https://lemmy.world/pictrs/image/p.jpg",
    }));
    const adapters = makeAdapters({
      lemmy: { submitPost, uploadImage, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...createProps(lemmyCommunity)} />, {
      adapters,
    });
    await screen.findByTestId("posting-as");
    fireEvent.press(screen.getByLabelText("Image post"));
    fireEvent.press(screen.getByLabelText("Choose images"));
    fireEvent.press(await screen.findByTestId("image-alt-button"));
    fireEvent.changeText(
      await screen.findByTestId("alt-text-input"),
      "A tidy desk",
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("alt-text-save"));
    });
    expect(screen.getByText("Alt: A tidy desk")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Post title"), "Desk");
    fireEvent.press(screen.getByLabelText("Submit post"));
    await waitFor(() =>
      expect(submitPost).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "image",
          url: "https://lemmy.world/pictrs/image/p.jpg",
          altText: "A tidy desk",
        }),
      ),
    );
  });
});

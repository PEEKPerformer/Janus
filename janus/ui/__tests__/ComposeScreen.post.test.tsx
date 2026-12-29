/**
 * ComposeScreen: what a community asks before sending (flair, body), several
 * images, text under links and images, and drafts that keep everything.
 */
import React from "react";
import { AppState, StyleSheet } from "react-native";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ComposeScreen, postLinkUrl } from "../screens/ComposeScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyPost, mapLemmyCommunity } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { ForbiddenError, NetworkError } from "../../core/errors";
import type {
  AccountRef,
  SourceAdapter,
  SubmitPostInput,
} from "../../core/adapter";
import type { Community, PostRequirements } from "../../core/model";
import {
  draftKeys,
  getPostDraft,
  listPostDrafts,
  peekCommentDraft,
  savePostDraft,
} from "../../app/drafts";

const mockPick = jest.fn();
jest.mock("../imagePicker", () => ({
  pickLibraryImages: (limit: number) => mockPick(limit),
  pickLibraryImage: async () => {
    const [file] = await mockPick(1);
    return file ? { kind: "picked", file } : { kind: "canceled" };
  },
}));

const mockClipboard = { url: null as string | null, text: "" };
jest.mock("expo-clipboard", () => ({
  hasUrlAsync: async () => mockClipboard.url !== null,
  getUrlAsync: async () => mockClipboard.url,
  getStringAsync: async () => mockClipboard.text,
}));

const file = (n: number) => ({
  uri: `file:///${n}.jpg`,
  name: `${n}.jpg`,
  mimeType: "image/jpeg",
});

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
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "community",
    nativeId: "pics",
  }),
  source: "reddit",
  instance: "www.reddit.com",
  name: "pics",
  handle: "r/pics",
  ext: { source: "reddit" },
} as unknown as Community;

const createdPost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");

const asks = (over: Partial<PostRequirements> = {}): PostRequirements => ({
  flairRequired: false,
  body: "optional",
  maxImages: 20,
  minGalleryImages: 2,
  ...over,
});

/** What iOS tells the app when it's put away. */
let appListeners: ((state: string) => void)[] = [];
const leaveTheApp = () =>
  act(async () => appListeners.forEach((l) => l("inactive")));

let uploads = 0;
/** A signed-in Reddit and Lemmy, and Compose open on `preset`. */
async function compose(
  preset: Community | undefined,
  over: Partial<SourceAdapter> = {},
  shared?: { url?: string; title?: string; text?: string },
) {
  const submitPost = jest.fn(async (_input: SubmitPostInput) => createdPost);
  const uploadImage = jest.fn(async () => {
    const n = ++uploads;
    return { url: `https://up/${n}`, mediaId: `m${n}` };
  });
  const both = { submitPost, uploadImage, ...over };
  const adapters = makeAdapters({
    reddit: { ...both, account: me("reddit") },
    lemmy: { ...both, account: me("lemmy") },
  });
  const view = renderWithAdapters(
    <ComposeScreen
      navigation={mockNavigation as any}
      route={mockRoute({ presetCommunity: preset, shared }) as any}
    />,
    { adapters },
  );
  if (preset) await screen.findByTestId("posting-as");
  await act(async () => {});
  return { ...view, submitPost, uploadImage };
}
const title = (text = "A title") =>
  fireEvent.changeText(screen.getByLabelText("Post title"), text);
const post = async () => {
  await act(async () => {
    fireEvent.press(screen.getByLabelText("Submit post"));
  });
};
/** Images picked and uploaded. */
async function pick(...files: ReturnType<typeof file>[]) {
  mockPick.mockResolvedValueOnce(files);
  await act(async () => {
    fireEvent.press(
      screen.queryByLabelText("Choose images") ??
        screen.queryByLabelText("Choose image") ??
        screen.getByLabelText("Add images"),
    );
  });
}
const choose = async (label: string | RegExp) => {
  await act(async () => {
    fireEvent.press(
      await screen.findByText(label, { includeHiddenElements: true }),
    );
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPick.mockReset().mockResolvedValue([]);
  mockClipboard.url = null;
  mockClipboard.text = "";
  uploads = 0;
  appListeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, fn) => {
    appListeners.push(fn as (state: string) => void);
    return { remove: () => {} } as never;
  });
});

describe("flair (Reddit)", () => {
  const flairs = [
    { id: "f1", text: "OC", backgroundColor: "#2EE619" },
    { id: "f2", text: "Backstory" },
  ];

  it("says a community needs one, and Post asks for it instead of failing", async () => {
    const { submitPost } = await compose(redditCommunity, {
      getPostFlairs: async () => flairs,
      getPostRequirements: async () => asks({ flairRequired: true }),
    });
    expect(screen.getByText("Required")).toBeTruthy();
    title();
    await post();
    expect(submitPost).not.toHaveBeenCalled();
    expect(
      screen.getByText("r/pics needs a flair on every post. Choose one."),
    ).toBeTruthy();
    // No way out of it: there's no "No flair" row.
    expect(
      screen.queryByText("No flair", { includeHiddenElements: true }),
    ).toBeNull();
    await choose("Backstory");
    // Met, so no longer complained about.
    expect(screen.queryByTestId("compose-error")).toBeNull();
    expect(screen.getByTestId("post-flair")).toHaveProp("accessibilityValue", {
      text: "Backstory",
    });
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({ flairId: "f2" }),
    );
  });

  it("is optional elsewhere, and can be taken off again", async () => {
    const { submitPost } = await compose(redditCommunity, {
      getPostFlairs: async () => flairs,
      getPostRequirements: async () => asks(),
    });
    expect(screen.getByText("None")).toBeTruthy();
    fireEvent.press(screen.getByTestId("post-flair"));
    await choose("OC");
    fireEvent.press(screen.getByTestId("post-flair"));
    await choose("No flair");
    title();
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({ flairId: undefined }),
    );
  });

  it("a list that didn't load can be asked for again, and isn't 'none'", async () => {
    const getPostFlairs = jest
      .fn()
      .mockRejectedValueOnce(new ForbiddenError())
      .mockResolvedValue(flairs);
    await compose(redditCommunity, { getPostFlairs });
    const again = await screen.findByTestId("post-flair-retry");
    expect(screen.queryByTestId("post-flair")).toBeNull();
    await act(async () => {
      fireEvent.press(again);
    });
    expect(await screen.findByTestId("post-flair")).toBeTruthy();
  });

  it("a long list can be searched", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: `f${i}`,
      text: i === 17 ? "Mechanical keyboards" : `Topic ${i}`,
    }));
    await compose(redditCommunity, { getPostFlairs: async () => many });
    fireEvent.press(await screen.findByTestId("post-flair"));
    fireEvent.changeText(
      screen.getByLabelText("Search flair", { includeHiddenElements: true }),
      "keyb",
    );
    expect(
      screen.queryByText("Topic 1", { includeHiddenElements: true }),
    ).toBeNull();
    await choose("Mechanical keyboards");
    expect(screen.getByText("Mechanical keyboards")).toBeTruthy();
  });
});

describe("text under a link or an image (Reddit)", () => {
  it("goes out with the post", async () => {
    const { submitPost } = await compose(redditCommunity);
    title();
    fireEvent.press(screen.getByLabelText("Link post"));
    fireEvent.changeText(screen.getByLabelText("Link URL"), "example.com/a");
    fireEvent.changeText(screen.getByLabelText("Post body"), "Some context");
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "link",
        url: "https://example.com/a",
        markdown: "Some context",
      }),
    );
  });

  it("isn't offered where the community takes none", async () => {
    await compose(redditCommunity, {
      getPostRequirements: async () => asks({ body: "not_allowed" }),
    });
    expect(screen.queryByLabelText("Post body")).toBeNull();
    expect(
      screen.getByText("r/pics doesn't allow text in posts."),
    ).toBeTruthy();
  });

  it("already written, stays in sight until it's removed", async () => {
    const { submitPost } = await compose(
      redditCommunity,
      { getPostRequirements: async () => asks({ body: "not_allowed" }) },
      { title: "Shared", text: "Some words" },
    );
    expect(screen.getByLabelText("Post body")).toHaveProp(
      "value",
      "Some words",
    );
    await post();
    expect(submitPost).not.toHaveBeenCalled();
    expect(screen.getByText(/Remove it to post\.$/)).toBeTruthy();
  });

  it("lost on the way, is waiting as a comment on the new post", async () => {
    const submitPost = jest.fn(async (input: SubmitPostInput) => {
      input.onOmitted?.("body");
      return createdPost;
    });
    await compose(redditCommunity, { submitPost });
    title();
    fireEvent.press(screen.getByLabelText("Link post"));
    fireEvent.changeText(screen.getByLabelText("Link URL"), "https://a.com/b");
    fireEvent.changeText(screen.getByLabelText("Post body"), "Some context");
    await post();
    expect(mockNavigation.replace).toHaveBeenCalledWith("Post", {
      post: createdPost,
    });
    expect(peekCommentDraft(draftKeys.reply(createdPost.id))).toBe(
      "Some context",
    );
  });
});

describe("several images", () => {
  it("make a Reddit gallery, in the order shown, with captions", async () => {
    const { submitPost } = await compose(redditCommunity);
    title();
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick(file(1), file(2), file(3));
    expect(mockPick).toHaveBeenCalledWith(20);
    expect(screen.getByLabelText("Image 3 of 3")).toBeTruthy();
    // Third first, then a caption for it.
    fireEvent.press(screen.getByTestId("image-thumb-2"));
    await choose("Make it the first");
    fireEvent.press(screen.getByTestId("image-thumb-0"));
    await choose("Add caption");
    fireEvent.changeText(
      await screen.findByTestId("alt-text-input"),
      "The good one",
    );
    await act(async () => {
      fireEvent.press(screen.getByTestId("alt-text-save"));
    });
    expect(screen.getByLabelText("Image 1 of 3, The good one")).toBeTruthy();
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "image",
        url: "https://up/3",
        gallery: [
          { url: "https://up/3", mediaId: "m3", caption: "The good one" },
          { url: "https://up/1", mediaId: "m1", caption: undefined },
          { url: "https://up/2", mediaId: "m2", caption: undefined },
        ],
      }),
    );
  });

  it("one is an image post, with nothing to caption", async () => {
    const { submitPost } = await compose(redditCommunity);
    title();
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick(file(1));
    expect(screen.queryByTestId("image-alt-button")).toBeNull();
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://up/1", gallery: undefined }),
    );
  });

  it("a tall one is narrower, not taller than the form has room for", async () => {
    await compose(redditCommunity);
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick({ ...file(1), ...{ width: 1200, height: 1600 } });
    const { maxHeight, maxWidth, aspectRatio } = StyleSheet.flatten(
      screen.getByTestId("image-preview").props.style,
    );
    expect(maxHeight).toBeLessThanOrEqual(280);
    // Still in its own shape.
    expect(aspectRatio).toBeCloseTo(0.75);
    expect(maxWidth).toBeCloseTo(maxHeight * 0.75);
  });

  it("on Lemmy, the first is the post's and the others go under the text", async () => {
    const { submitPost } = await compose(lemmyCommunity);
    title();
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick(file(1), file(2));
    fireEvent.changeText(screen.getByLabelText("Post body"), "Look");
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://up/1",
        markdown: "Look\n\n![](https://up/2)",
        gallery: undefined,
      }),
    );
  });

  it("more than the community takes is said, not sent", async () => {
    const { submitPost } = await compose(redditCommunity, {
      getPostRequirements: async () => asks({ maxImages: 1 }),
    });
    title();
    fireEvent.press(screen.getByLabelText("Image post"));
    // The picker allows one; iOS handing over more doesn't get past Post.
    await pick(file(1), file(2));
    expect(mockPick).toHaveBeenCalledWith(1);
    await post();
    expect(submitPost).not.toHaveBeenCalled();
    expect(
      screen.getByText("r/pics takes one image per post. Remove the others."),
    ).toBeTruthy();
  });

  it("a failed upload is tried again with the same file, and holds up Post", async () => {
    const uploadImage = jest
      .fn()
      .mockRejectedValueOnce(new NetworkError("HTTP 502", 502))
      .mockResolvedValue({ url: "https://up/ok" });
    const { submitPost } = await compose(redditCommunity, { uploadImage });
    title();
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick(file(1));
    expect(screen.getByLabelText("Submit post")).toBeDisabled();
    expect(screen.getByTestId("post-problem")).toHaveTextContent(
      "1 image didn't upload. Try again, or remove it.",
    );
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Retry upload"));
    });
    expect(uploadImage.mock.calls[1][0]).toMatchObject(file(1));
    await post();
    expect(submitPost).toHaveBeenCalled();
  });

  it("a type Reddit doesn't take isn't uploaded, nor offered again", async () => {
    const { uploadImage } = await compose(redditCommunity);
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick({ ...file(1), mimeType: "image/heic" });
    expect(uploadImage).not.toHaveBeenCalled();
    expect(screen.getByText(/Reddit doesn't take HEIC images/)).toBeTruthy();
    expect(screen.queryByLabelText("Retry upload")).toBeNull();
  });

  it("picked before there's a community, upload once there is one", async () => {
    await savePostDraft({
      community: redditCommunity,
      communityId: redditCommunity.id,
      title: "",
      body: "",
      kind: "image",
      images: [{ file: file(1) }, { file: file(2), text: "Two" }],
      ts: 1,
    });
    const { uploadImage, submitPost } = await compose(undefined);
    await screen.findByTestId("posting-as");
    await waitFor(() => expect(uploadImage).toHaveBeenCalledTimes(2));
    title();
    await post();
    expect(submitPost.mock.calls[0][0].gallery).toEqual([
      { url: "https://up/1", mediaId: "m1", caption: undefined },
      { url: "https://up/2", mediaId: "m2", caption: "Two" },
    ]);
  });
});

describe("images in the text (Lemmy)", () => {
  it("can be added from the toolbar, and hold up Post while they upload", async () => {
    let done!: (r: { url: string }) => void;
    const uploadImage = jest.fn(
      () => new Promise<{ url: string }>((r) => (done = r)),
    );
    const { submitPost } = await compose(lemmyCommunity, { uploadImage });
    title();
    fireEvent(screen.getByLabelText("Post body"), "focus");
    mockPick.mockResolvedValueOnce([file(1)]);
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Insert image"));
    });
    expect(screen.getByLabelText("Submit post")).toBeDisabled();
    expect(screen.getByTestId("post-problem")).toHaveTextContent(
      /image in your text/,
    );
    await act(async () => done({ url: "https://l/p.jpg" }));
    await post();
    expect(submitPost.mock.calls[0][0].markdown).toContain(
      "![](https://l/p.jpg)",
    );
  });

  it("one that failed is sent again from the error, not picked again", async () => {
    const uploadImage = jest
      .fn()
      .mockRejectedValueOnce(new NetworkError("HTTP 502", 502))
      .mockResolvedValue({ url: "https://l/ok.jpg" });
    await compose(lemmyCommunity, { uploadImage });
    fireEvent(screen.getByLabelText("Post body"), "focus");
    mockPick.mockResolvedValueOnce([file(1)]);
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Insert image"));
    });
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Try again"));
    });
    expect(mockPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("compose-error")).toBeNull();
    expect(screen.getByLabelText("Post body").props.value).toContain(
      "https://l/ok.jpg",
    );
  });

  it("isn't offered on Reddit, whose text can't hold an upload", async () => {
    await compose(redditCommunity);
    fireEvent(screen.getByLabelText("Post body"), "focus");
    expect(screen.queryByLabelText("Insert image")).toBeNull();
  });
});

describe("the link field", () => {
  it("pastes the link on the clipboard", async () => {
    mockClipboard.text = "Not a link at all";
    await compose(redditCommunity);
    fireEvent.press(screen.getByLabelText("Link post"));
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Paste link"));
    });
    expect(screen.getByText("There's no link on your clipboard.")).toBeTruthy();
    mockClipboard.url = "https://example.com/pasted";
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Paste link"));
    });
    expect(screen.getByLabelText("Link URL")).toHaveProp(
      "value",
      "https://example.com/pasted",
    );
    expect(screen.queryByLabelText("Paste link")).toBeNull();
  });

  it("pastes an address that was copied as text", async () => {
    mockClipboard.text = " example.com/from-a-note ";
    await compose(redditCommunity);
    fireEvent.press(screen.getByLabelText("Link post"));
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Paste link"));
    });
    expect(screen.getByLabelText("Link URL").props.value).toBe(
      "https://example.com/from-a-note",
    );
  });

  it("doesn't call an address wrong while it's being typed", async () => {
    await compose(redditCommunity);
    fireEvent.press(screen.getByLabelText("Link post"));
    const field = screen.getByLabelText("Link URL");
    fireEvent(field, "focus");
    fireEvent.changeText(field, "exam");
    expect(screen.queryByText(/isn't a web address\. It/)).toBeNull();
    fireEvent(field, "blur");
    expect(screen.getByText(/isn't a web address\. It/)).toBeTruthy();
  });
});

describe("the title", () => {
  it("too long when pasted, is kept whole and said to be too long", async () => {
    const { submitPost } = await compose(redditCommunity);
    title("x".repeat(312));
    expect(screen.getByLabelText("Post title").props.maxLength).toBeUndefined();
    expect(screen.getByTestId("post-problem")).toHaveTextContent(
      "The title is 12 characters too long.",
    );
    await post();
    expect(submitPost).not.toHaveBeenCalled();
  });
});

describe("drafts keep everything", () => {
  it("the last words are saved when the app goes away, not after a pause", async () => {
    await compose(lemmyCommunity);
    title("Half a thou");
    expect(await getPostDraft(lemmyCommunity.id)).toBeUndefined();
    await leaveTheApp();
    expect((await getPostDraft(lemmyCommunity.id))?.title).toBe("Half a thou");
  });

  it("images are kept with their captions, even without a word written", async () => {
    await compose(redditCommunity);
    fireEvent.press(screen.getByLabelText("Image post"));
    await pick(file(1), file(2));
    await leaveTheApp();
    const kept = await getPostDraft(redditCommunity.id);
    expect(kept?.images?.map((i) => [i.file?.uri, i.upload?.url])).toEqual([
      ["file:///1.jpg", "https://up/1"],
      ["file:///2.jpg", "https://up/2"],
    ]);
  });

  it("a link typed before switching to Image is still a link", async () => {
    const first = await compose(redditCommunity);
    title();
    fireEvent.press(screen.getByLabelText("Link post"));
    fireEvent.changeText(
      screen.getByLabelText("Link URL"),
      "https://example.com/article",
    );
    fireEvent.press(screen.getByLabelText("Image post"));
    await leaveTheApp();
    first.unmount();
    await compose(redditCommunity);
    expect(screen.getByText("Restored your draft")).toBeTruthy();
    // Not taken for the picture, which was never chosen.
    expect(screen.getByLabelText("Choose images")).toBeTruthy();
    expect(screen.getByLabelText("Submit post")).toBeDisabled();
    fireEvent.press(screen.getByLabelText("Link post"));
    expect(screen.getByLabelText("Link URL")).toHaveProp(
      "value",
      "https://example.com/article",
    );
  });

  it("a restored draft goes only after a second look", async () => {
    await savePostDraft({
      community: lemmyCommunity,
      communityId: lemmyCommunity.id,
      title: "Saved title",
      body: "",
      ts: 1,
    });
    await compose(lemmyCommunity);
    await screen.findByDisplayValue("Saved title");
    fireEvent.press(screen.getByLabelText("Discard"));
    expect(screen.getByDisplayValue("Saved title")).toBeTruthy();
    await choose("Discard draft");
    expect(screen.queryByDisplayValue("Saved title")).toBeNull();
    await waitFor(async () =>
      expect(await getPostDraft(lemmyCommunity.id)).toBeUndefined(),
    );
  });

  it("opening the other draft swaps the two", async () => {
    await savePostDraft({
      community: redditCommunity,
      communityId: redditCommunity.id,
      title: "For r/pics",
      body: "",
      ts: 1,
    });
    await compose(lemmyCommunity);
    title("Just typed");
    await act(async () => {
      fireEvent.press(await screen.findByLabelText("Open"));
    });
    expect(screen.getByDisplayValue("For r/pics")).toBeTruthy();
    expect(screen.getByText("Unsent draft in technology")).toBeTruthy();
    expect((await getPostDraft(lemmyCommunity.id))?.title).toBe("Just typed");
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Open"));
    });
    expect(screen.getByDisplayValue("Just typed")).toBeTruthy();
  });

  it("of two for one community, posting the one opened leaves the other", async () => {
    await savePostDraft({
      community: lemmyCommunity,
      communityId: lemmyCommunity.id,
      title: "Parked",
      body: "",
      ts: 1,
    });
    const saved = async () => (await listPostDrafts()).map((d) => d.title);
    const { submitPost } = await compose(lemmyCommunity, {}, { title: "Mine" });
    await act(async () => {
      fireEvent.press(await screen.findByLabelText("Open"));
    });
    expect(screen.getByDisplayValue("Parked")).toBeTruthy();
    // Safe already, should the app be closed before anything is posted.
    expect(await saved()).toEqual(["Mine"]);
    await post();
    expect(submitPost).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Parked" }),
    );
    expect(await saved()).toEqual(["Mine"]);
  });

  it("something shared says there's an unsent draft with no community", async () => {
    await savePostDraft({ title: "An idea", body: "", ts: 1 });
    await compose(undefined, {}, { url: "https://example.com/x" });
    expect(await screen.findByText("Unsent draft: An idea")).toBeTruthy();
  });

  describe("an edit", () => {
    const mine = {
      ...createdPost,
      body: { markdown: "As posted", text: "As posted" },
    };
    const edit = async (over: Partial<SourceAdapter> = {}) => {
      const view = renderWithAdapters(
        <ComposeScreen
          navigation={mockNavigation as any}
          route={mockRoute({ editPost: mine }) as any}
        />,
        {
          adapters: makeAdapters({
            lemmy: {
              account: me("lemmy"),
              editPost: async () => mine,
              ...over,
            },
          }),
        },
      );
      await act(async () => {});
      return view;
    };

    it("that was never saved is back the next time", async () => {
      const first = await edit();
      fireEvent.changeText(screen.getByLabelText("Post body"), "Rewritten");
      await leaveTheApp();
      first.unmount();
      await edit();
      expect(screen.getByLabelText("Post body").props.value).toBe("Rewritten");
      expect(screen.getByText("Restored your unsaved changes")).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Discard"));
      await choose("Discard changes");
      expect(screen.getByLabelText("Post body").props.value).toBe("As posted");
      expect(peekCommentDraft(draftKeys.edit(mine.id))).toBeUndefined();
    });

    it("given up goes back to the post as it is, all of it", async () => {
      const first = await edit();
      fireEvent.changeText(screen.getByLabelText("Post body"), "Rewritten");
      await leaveTheApp();
      first.unmount();
      await edit();
      title("New title");
      fireEvent.changeText(
        screen.getByLabelText("Link URL"),
        "https://example.com/new",
      );
      fireEvent.press(screen.getByLabelText("Mark as NSFW"));
      fireEvent.press(screen.getByLabelText("Discard"));
      await choose("Discard changes");
      expect(screen.getByLabelText("Post title").props.value).toBe(mine.title);
      expect(screen.getByLabelText("Link URL").props.value).toBe(
        postLinkUrl(mine),
      );
      expect(screen.getByLabelText("Save changes")).toBeDisabled();
    });

    it("can't be saved while an image is still going up into it", async () => {
      let done!: (r: { url: string }) => void;
      const editPost = jest.fn(async () => mine);
      await edit({
        editPost,
        uploadImage: () =>
          new Promise<{ url: string }>((resolve) => (done = resolve)),
      });
      fireEvent(screen.getByLabelText("Post body"), "focus");
      mockPick.mockResolvedValueOnce([file(1)]);
      await act(async () => {
        fireEvent.press(screen.getByLabelText("Insert image"));
      });
      const save = () =>
        act(async () => {
          fireEvent.press(screen.getByLabelText("Save changes"));
        });
      await save();
      expect(editPost).not.toHaveBeenCalled();
      expect(screen.getByTestId("post-problem")).toHaveTextContent(
        /image in your text/,
      );
      await act(async () => done({ url: "https://l/p.jpg" }));
      expect(screen.queryByTestId("post-problem")).toBeNull();
      await save();
      expect(editPost).toHaveBeenCalledWith({
        id: mine.id,
        markdown: expect.stringContaining("![](https://l/p.jpg)"),
      });
    });

    it("that was saved isn't", async () => {
      const first = await edit();
      fireEvent.changeText(screen.getByLabelText("Post body"), "Rewritten");
      await leaveTheApp();
      await act(async () => {
        fireEvent.press(screen.getByLabelText("Save changes"));
      });
      first.unmount();
      await edit();
      expect(screen.getByLabelText("Post body").props.value).toBe("As posted");
    });
  });
});

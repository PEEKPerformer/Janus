import React from "react";
import { screen, fireEvent, waitFor } from "@testing-library/react-native";
import { ComposeScreen } from "../screens/ComposeScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyPost, mapLemmyCommunity } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { NetworkError } from "../../core/errors";
import { SubmissionPendingError, type AccountRef } from "../../core/adapter";
import type { Community } from "../../core/model";
import { getPostDraft, savePostDraft } from "../../app/drafts";

function lemmyCommunity(id: number, name: string): Community {
  return mapLemmyCommunity(
    {
      community: {
        id,
        name,
        title: name,
        local: true,
        actor_id: `https://lemmy.world/c/${name}`,
      },
      counts: { subscribers: 50 },
    },
    "lemmy.world",
  );
}

const community = lemmyCommunity(7, "technology");
const otherCommunity = lemmyCommunity(8, "games");

const redditCommunity = {
  ...community,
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

function props(presetCommunity?: Community) {
  return {
    navigation: mockNavigation as any,
    route: mockRoute(presetCommunity ? { presetCommunity } : undefined) as any,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("ComposeScreen", () => {
  it("submits a self post to the chosen community and opens it", async () => {
    const submitPost = jest.fn(async () => createdPost);
    const adapters = makeAdapters({
      lemmy: { submitPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });

    expect(await screen.findByTestId("posting-as")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Post title"), "Hello world");
    fireEvent.changeText(screen.getByLabelText("Post body"), "Some body text");
    fireEvent.press(screen.getByLabelText("Submit post"));

    await waitFor(() =>
      expect(submitPost).toHaveBeenCalledWith(
        expect.objectContaining({
          communityId: community.id,
          title: "Hello world",
          kind: "self",
          markdown: "Some body text",
        }),
      ),
    );
    expect(mockNavigation.replace).toHaveBeenCalledWith("Post", {
      post: createdPost,
    });
  });

  it("requires a community and a title before it can submit", () => {
    const submitPost = jest.fn(async () => createdPost);
    const adapters = makeAdapters({
      lemmy: { submitPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...props()} />, { adapters }); // no preset, no title
    fireEvent.press(screen.getByLabelText("Submit post"));
    expect(submitPost).not.toHaveBeenCalled();
  });

  it("validates link posts require an http(s) URL", async () => {
    const submitPost = jest.fn(async () => createdPost);
    const adapters = makeAdapters({
      lemmy: { submitPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });
    await screen.findByTestId("posting-as");
    fireEvent.changeText(screen.getByLabelText("Post title"), "A link");
    fireEvent.press(screen.getByLabelText("Link post"));
    fireEvent.changeText(screen.getByLabelText("Link URL"), "not-a-url");
    fireEvent.press(screen.getByLabelText("Submit post"));
    expect(submitPost).not.toHaveBeenCalled();
    expect(screen.getByText("Enter a valid http(s) URL.")).toBeTruthy();

    fireEvent.changeText(
      screen.getByLabelText("Link URL"),
      "https://example.com",
    );
    fireEvent.press(screen.getByLabelText("Submit post"));
    await waitFor(() =>
      expect(submitPost).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "link", url: "https://example.com" }),
      ),
    );
  });

  it("posts through the adapter that owns the community (W2)", async () => {
    const lemmySubmit = jest.fn(async () => createdPost);
    const redditSubmit = jest.fn(async () => createdPost);
    const adapters = makeAdapters({
      lemmy: { submitPost: lemmySubmit, account: me("lemmy") },
      reddit: { submitPost: redditSubmit, account: me("reddit") },
    });
    renderWithAdapters(<ComposeScreen {...props(redditCommunity)} />, {
      adapters,
    });
    await screen.findByTestId("posting-as");
    fireEvent.changeText(screen.getByLabelText("Post title"), "Pic");
    fireEvent.press(screen.getByLabelText("Submit post"));
    await waitFor(() => expect(redditSubmit).toHaveBeenCalled());
    expect(lemmySubmit).not.toHaveBeenCalled();
  });

  it("blocks posting when the owning account is a guest (W2)", async () => {
    const submitPost = jest.fn(async () => createdPost);
    const adapters = makeAdapters({ lemmy: { submitPost } }); // guest
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });
    expect(
      await screen.findByText("No signed-in account on lemmy.world"),
    ).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Post title"), "Hi");
    fireEvent.press(screen.getByLabelText("Submit post"));
    expect(submitPost).not.toHaveBeenCalled();
  });

  it("keeps the body on Lemmy link posts (W13)", async () => {
    const submitPost = jest.fn(async () => createdPost);
    const adapters = makeAdapters({
      lemmy: { submitPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });
    await screen.findByTestId("posting-as");
    fireEvent.changeText(screen.getByLabelText("Post title"), "A link");
    fireEvent.press(screen.getByLabelText("Link post"));
    fireEvent.changeText(
      screen.getByLabelText("Link URL"),
      "https://example.com",
    );
    fireEvent.changeText(screen.getByLabelText("Post body"), "Context here");
    fireEvent.press(screen.getByLabelText("Submit post"));
    await waitFor(() =>
      expect(submitPost).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "link",
          url: "https://example.com",
          markdown: "Context here",
        }),
      ),
    );
  });

  it("maps raw Lemmy error codes to plain language (W15)", async () => {
    const submitPost = jest.fn(async () => {
      throw new NetworkError("Lemmy: rate_limit_error", 400);
    });
    const adapters = makeAdapters({
      lemmy: { submitPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });
    await screen.findByTestId("posting-as");
    fireEvent.changeText(screen.getByLabelText("Post title"), "Hi");
    fireEvent.press(screen.getByLabelText("Submit post"));
    expect(
      await screen.findByText("Slow down — try again in a minute"),
    ).toBeTruthy();
    expect(screen.queryByText(/rate_limit_error/)).toBeNull();
  });

  it("treats a still-processing image post as posted, not failed (W4)", async () => {
    const submitPost = jest.fn(async () => {
      throw new SubmissionPendingError(
        "Posted — Reddit is still processing your image.",
      );
    });
    const adapters = makeAdapters({
      reddit: { submitPost, account: me("reddit") },
    });
    renderWithAdapters(<ComposeScreen {...props(redditCommunity)} />, {
      adapters,
    });
    await screen.findByTestId("posting-as");
    fireEvent.changeText(screen.getByLabelText("Post title"), "Pic");
    fireEvent.press(screen.getByLabelText("Submit post"));
    await waitFor(() => expect(mockNavigation.goBack).toHaveBeenCalled());
    expect(screen.queryByText(/try again/i)).toBeNull();
    await waitFor(async () => expect(await getPostDraft()).toBeUndefined());
  });

  describe("drafts (W10)", () => {
    it("restores a draft into its own community", async () => {
      await savePostDraft({
        community,
        communityId: community.id,
        title: "Saved title",
        body: "Saved body",
        kind: "self",
        ts: 1,
      });
      const adapters = makeAdapters({ lemmy: { account: me("lemmy") } });
      renderWithAdapters(<ComposeScreen {...props(community)} />, {
        adapters,
      });
      expect(await screen.findByDisplayValue("Saved title")).toBeTruthy();
      expect(screen.getByDisplayValue("Saved body")).toBeTruthy();
      expect(screen.getByTestId("draft-banner")).toBeTruthy();
    });

    it("does not restore a draft for a different community; offers it instead", async () => {
      await savePostDraft({
        community: otherCommunity,
        communityId: otherCommunity.id,
        title: "Games draft",
        body: "",
        ts: 1,
      });
      const adapters = makeAdapters({ lemmy: { account: me("lemmy") } });
      renderWithAdapters(<ComposeScreen {...props(community)} />, {
        adapters,
      });
      expect(
        await screen.findByText(`Unsent draft in ${otherCommunity.handle}`),
      ).toBeTruthy();
      expect(screen.queryByDisplayValue("Games draft")).toBeNull();

      fireEvent.press(screen.getByLabelText("Open"));
      expect(await screen.findByDisplayValue("Games draft")).toBeTruthy();
    });
  });
});

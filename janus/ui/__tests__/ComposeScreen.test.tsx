import React from "react";
import { Alert } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { ComposeScreen } from "../screens/ComposeScreen";
import {
  renderWithAdapters,
  makeAdapters,
  makeMockAdapter,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { AccountManager } from "../../app/AccountManager";
import { mapLemmyPost, mapLemmyCommunity } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { NetworkError } from "../../core/errors";
import {
  SubmissionPendingError,
  type AccountRef,
  type SourceAdapter,
} from "../../core/adapter";
import type { Community } from "../../core/model";
import { getPostDraft, savePostDraft } from "../../app/drafts";

function lemmyCommunityOn(instance: string, id: number, name: string) {
  return mapLemmyCommunity(
    {
      community: {
        id,
        name,
        title: name,
        local: true,
        actor_id: `https://${instance}/c/${name}`,
      },
      counts: { subscribers: 5 },
    },
    instance,
  );
}

function signedInOn(instance: string): AccountRef {
  return {
    id: buildId({ source: "lemmy", instance, kind: "user", nativeId: "me" }),
    source: "lemmy",
    instance,
    username: "me",
    isGuest: false,
  };
}

let bump: () => void = () => {};
function BumpProbe() {
  bump = useAdapters().bumpAccountVersion;
  return null;
}

function renderWithManager(ui: React.ReactElement, manager: AccountManager) {
  return render(
    <AdapterProvider
      manager={manager}
      initialSource="lemmy"
      initialScope="lemmy"
    >
      <BumpProbe />
      {ui}
    </AdapterProvider>,
  );
}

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

  it("keeps the caret clear of the toolbar on the FIRST body focus (review-wave34)", async () => {
    const adapters = makeAdapters({ lemmy: { account: me("lemmy") } });
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });
    await screen.findByTestId("posting-as");
    fireEvent(screen.getByLabelText("Post body"), "focus");
    expect(screen.getByTestId("compose-toolbar")).toBeTruthy();
    // No toolbar onLayout has run yet: the offset already reserves the bar.
    const scroll = screen.getByTestId("compose-scroll");
    expect(scroll.props.bottomOffset).toBeGreaterThanOrEqual(48);
  });

  it("switching post kind ends the body edit (the caret would end up under the keyboard)", async () => {
    const { Keyboard } = jest.requireActual("react-native");
    const dismiss = jest
      .spyOn(Keyboard, "dismiss")
      .mockImplementation(() => {});
    const adapters = makeAdapters({ lemmy: { account: me("lemmy") } });
    renderWithAdapters(<ComposeScreen {...props(community)} />, { adapters });
    await screen.findByTestId("posting-as");
    fireEvent(screen.getByLabelText("Post body"), "focus");
    fireEvent.press(screen.getByLabelText("Link post"));
    expect(dismiss).toHaveBeenCalledTimes(1);
    // Re-picking the current kind is not a change.
    fireEvent.press(screen.getByLabelText("Link post"));
    expect(dismiss).toHaveBeenCalledTimes(1);
    dismiss.mockRestore();
  });

  it("requires a community and a title before it can submit", async () => {
    const submitPost = jest.fn(async () => createdPost);
    const adapters = makeAdapters({
      lemmy: { submitPost, account: me("lemmy") },
    });
    renderWithAdapters(<ComposeScreen {...props()} />, { adapters }); // no preset, no title
    fireEvent.press(screen.getByLabelText("Submit post"));
    expect(submitPost).not.toHaveBeenCalled();
    await settle();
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
    expect(screen.getByText(/^That isn.t a web address/)).toBeTruthy();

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

  describe("Sign in", () => {
    let login: string | null = null;
    function LoginProbe() {
      const { loginSource, loginInstance } = useAdapters();
      login = loginSource && `${loginSource} ${loginInstance}`;
      return null;
    }
    const open = () =>
      renderWithAdapters(
        <>
          <LoginProbe />
          <ComposeScreen {...props(community)} />
        </>,
      );
    const signIn = () =>
      act(async () => {
        fireEvent.press(await screen.findByText("Sign in"));
      });

    // The login is drawn under this sheet: open, it would seem to do nothing.
    it("closes the sheet before the login opens, and keeps the draft", async () => {
      mockNavigation.goBack.mockImplementationOnce(() =>
        expect(login).toBeNull(),
      );
      open();
      await settle();
      fireEvent.changeText(screen.getByLabelText("Post title"), "Half done");
      await signIn();
      expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
      expect(login).toBe("lemmy lemmy.world");
      expect((await getPostDraft(community.id))?.title).toBe("Half done");
    });

    it("asks before it replaces another draft for the same community", async () => {
      const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      await savePostDraft({
        community,
        communityId: community.id,
        title: "Parked",
        body: "",
        ts: 1,
      });
      open();
      // Typed before the draft was read, so it's offered, not restored.
      fireEvent.changeText(screen.getByLabelText("Post title"), "New");
      await screen.findByTestId("other-draft-banner");
      await signIn();
      expect(mockNavigation.goBack).not.toHaveBeenCalled();
      expect((await getPostDraft(community.id))?.title).toBe("Parked");
      const [, , buttons] = alert.mock.calls[0];
      await act(async () => buttons!.at(-1)!.onPress!());
      expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
      expect((await getPostDraft(community.id))?.title).toBe("New");
      alert.mockRestore();
    });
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

  describe("wave-2 review regressions", () => {
    it("typing for B doesn't destroy the parked draft for A (#7)", async () => {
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
      await screen.findByTestId("other-draft-banner");
      fireEvent.changeText(screen.getByLabelText("Post title"), "Tech post");
      await waitFor(
        async () =>
          expect((await getPostDraft(community.id))?.title).toBe("Tech post"),
        { timeout: 2000 },
      );
      expect((await getPostDraft(otherCommunity.id))?.title).toBe(
        "Games draft",
      );
      // The banner still opens the real thing.
      expect(screen.getByTestId("other-draft-banner")).toBeTruthy();
    });

    it("a slow remote resolution can't overwrite a newer writer (#8)", async () => {
      // A lives on lemmy.ml (guest there) → resolved through lemmy.world.
      const commA = lemmyCommunityOn("lemmy.ml", 1, "slowcomm");
      const commB = lemmyCommunityOn("lemmy.world", 2, "fastcomm");
      let resolveA!: () => void;
      const submitPost = jest.fn(async () => createdPost);
      const world = makeMockAdapter("lemmy", {
        account: signedInOn("lemmy.world"),
        resolveRemoteUrl: jest.fn(
          () =>
            new Promise((r) => {
              resolveA = () =>
                r({ kind: "community", id: "lemmy:lemmy.world:community:91" });
            }),
        ),
        getCommunity: jest.fn(async () =>
          lemmyCommunityOn("lemmy.world", 91, "slowcomm-local"),
        ),
        submitPost,
      } as unknown as Partial<SourceAdapter>);
      const ml = makeMockAdapter("lemmy", {
        instance: "lemmy.ml",
      } as unknown as Partial<SourceAdapter>);
      const manager = AccountManager.fromAdapters({
        reddit: makeMockAdapter("reddit"),
        lemmy: [world, ml],
      });
      await savePostDraft({
        community: commB,
        communityId: commB.id,
        title: "for B",
        body: "",
        ts: 1,
      });
      renderWithManager(<ComposeScreen {...props(commA)} />, manager);
      // A is resolving; switch to B via the parked-draft banner.
      fireEvent.press(await screen.findByLabelText("Open"));
      expect(await screen.findByTestId("posting-as")).toBeTruthy();
      await act(async () => resolveA());
      fireEvent.press(screen.getByLabelText("Submit post"));
      await waitFor(() => expect(submitPost).toHaveBeenCalled());
      expect(submitPost).toHaveBeenCalledWith(
        expect.objectContaining({ communityId: commB.id }),
      );
    });

    it("an account refresh keeps the account you chose (plausible)", async () => {
      const world = makeMockAdapter("lemmy", {
        account: signedInOn("lemmy.world"),
      } as unknown as Partial<SourceAdapter>);
      const ml = makeMockAdapter("lemmy", {
        instance: "lemmy.ml",
        account: signedInOn("lemmy.ml"),
        resolveRemoteUrl: jest.fn(async () => ({
          kind: "community",
          id: "lemmy:lemmy.ml:community:55",
        })),
        getCommunity: jest.fn(async () =>
          lemmyCommunityOn("lemmy.ml", 55, "technology"),
        ),
      } as unknown as Partial<SourceAdapter>);
      const manager = AccountManager.fromAdapters({
        reddit: makeMockAdapter("reddit"),
        lemmy: [world, ml],
      });
      renderWithManager(<ComposeScreen {...props(community)} />, manager);
      fireEvent.press(await screen.findByTestId("posting-as"));
      fireEvent.press(
        await screen.findByText("me · lemmy.ml", {
          includeHiddenElements: true,
        }),
      );
      expect(
        await screen.findByLabelText("Posting as me · lemmy.ml"),
      ).toBeTruthy();
      act(() => bump());
      await act(async () => {});
      expect(screen.getByLabelText("Posting as me · lemmy.ml")).toBeTruthy();
    });

    it("a restored image is deleted on the instance that hosts it (plausible)", async () => {
      const worldDelete = jest.fn(async () => {});
      const mlDelete = jest.fn(async () => {});
      const world = makeMockAdapter("lemmy", {
        account: signedInOn("lemmy.world"),
        deleteImage: worldDelete,
      } as unknown as Partial<SourceAdapter>);
      const ml = makeMockAdapter("lemmy", {
        instance: "lemmy.ml",
        deleteImage: mlDelete,
      } as unknown as Partial<SourceAdapter>);
      const manager = AccountManager.fromAdapters({
        reddit: makeMockAdapter("reddit"),
        lemmy: [world, ml],
      });
      await savePostDraft({
        community,
        communityId: community.id,
        title: "pic",
        body: "",
        kind: "image",
        url: "https://lemmy.ml/pictrs/image/x.png",
        imageDeleteToken: "tok",
        imageInstance: "lemmy.ml",
        ts: 1,
      });
      renderWithManager(<ComposeScreen {...props(community)} />, manager);
      fireEvent.press(await screen.findByLabelText("Remove image"));
      await waitFor(() =>
        expect(mlDelete).toHaveBeenCalledWith({
          url: "https://lemmy.ml/pictrs/image/x.png",
          deleteToken: "tok",
        }),
      );
      expect(worldDelete).not.toHaveBeenCalled();
    });
  });
});

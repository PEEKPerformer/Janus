import React from "react";
import { screen, fireEvent, waitFor } from "@testing-library/react-native";
import { ProfileScreen } from "../screens/ProfileScreen";
import { InboxScreen } from "../screens/InboxScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import {
  mapLemmyPost,
  mapLemmyComment,
  mapLemmyPerson,
} from "../../sources/lemmy/mappers";
import {
  lemmyListFixture,
  lemmyCommentsFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { setAiLensPolicy } from "../../app/aiLensPolicy";
import { aiQueue } from "../../app/aiLensQueue";

/**
 * AI Lens chips outside the feed/thread: a profile's posts + comments (every
 * tab) and inbox replies/mentions read verdicts from the cache. The cache is
 * mocked by marker words in the text.
 */
let mockLensStatus = "ready";
jest.mock("../../app/aiLensService", () => ({
  aiLensStatus: () => mockLensStatus,
  checkTextWithAiLens: () => new Promise(() => {}),
}));
jest.mock("../../app/aiLens", () => {
  const actual = jest.requireActual("../../app/aiLens");
  const v = (index: number) => ({
    index,
    label: "x",
    probs: [],
    confidence: 0.9,
    peakIndex: index,
    windows: 1,
  });
  return {
    ...actual,
    cachedVerdict: (text: string) =>
      text.includes("MACHINEMADE")
        ? v(3)
        : text.includes("PERSONMADE")
          ? v(0)
          : null,
  };
});

const filler = " and enough words to be worth judging.".repeat(6);

beforeEach(() => {
  mockLensStatus = "ready";
  setAiLensPolicy({ auto: "threads", showHuman: false });
});
afterEach(() => jest.restoreAllMocks());

// --- Profile ----------------------------------------------------------------

const userId = buildId({
  source: "lemmy",
  instance: "lemmy.world",
  kind: "user",
  nativeId: "42",
});
const user = mapLemmyPerson(
  {
    person: {
      id: 42,
      name: "alice",
      actor_id: "https://lemmy.world/u/alice",
      local: true,
      published: "2022-01-01T00:00:00Z",
    },
    counts: { post_count: 1, comment_count: 1 },
  },
  "lemmy.world",
);
const basePosts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const baseComments = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, basePosts[0].id, "lemmy.world"),
);
const aiPost = {
  ...basePosts[0],
  body: { text: `MACHINEMADE post body${filler}` },
};
const aiComment = {
  ...baseComments[0],
  body: { text: `MACHINEMADE comment${filler}` },
};
const humanComment = {
  ...baseComments[1],
  body: { text: `PERSONMADE comment${filler}` },
};

const profileProps = {
  navigation: mockNavigation as any,
  route: mockRoute({ userId, source: "lemmy", handle: "alice" }) as any,
};

function renderProfile() {
  const getUserContent = jest.fn(async (_id: unknown, kind: string) => ({
    items:
      kind === "comments"
        ? [aiComment, humanComment]
        : kind === "posts"
          ? [aiPost]
          : [aiPost, aiComment, humanComment],
    nextCursor: undefined,
  }));
  const adapters = makeAdapters({
    lemmy: { getUser: async () => user, getUserContent },
  });
  renderWithAdapters(<ProfileScreen {...profileProps} />, { adapters });
  return getUserContent;
}

describe("AI Lens on the profile", () => {
  it("overview: chips on posts and comments, spoken in the row label", async () => {
    renderProfile();
    expect(
      await screen.findByTestId(`profile-ai-chip-${aiComment.id}`),
    ).toBeTruthy();
    // Human verdicts stay quiet unless "show human" is on.
    expect(
      screen.queryByTestId(`profile-ai-chip-${humanComment.id}`),
    ).toBeNull();
    // The post card carries its verdict in its own label.
    expect(screen.getByLabelText(/AI Lens: AI-written/)).toBeTruthy();
    // The comment row says it too.
    expect(
      screen.getByLabelText(/Comment in .*AI Lens: likely AI-written/),
    ).toBeTruthy();
  });

  it("comments + posts tabs carry chips too; 'show human' adds the human chip", async () => {
    setAiLensPolicy({ showHuman: true });
    const getUserContent = renderProfile();
    await screen.findByTestId(`profile-ai-chip-${aiComment.id}`);
    fireEvent.press(screen.getByLabelText("Comments"));
    await waitFor(() =>
      expect(getUserContent).toHaveBeenCalledWith(
        userId,
        "comments",
        expect.anything(),
      ),
    );
    expect(
      await screen.findByTestId(`profile-ai-chip-${humanComment.id}`),
    ).toBeTruthy();
    expect(screen.getByTestId(`profile-ai-chip-${aiComment.id}`)).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Posts"));
    await waitFor(() =>
      expect(getUserContent).toHaveBeenCalledWith(
        userId,
        "posts",
        expect.anything(),
      ),
    );
    expect(await screen.findByLabelText(/AI Lens: AI-written/)).toBeTruthy();
  });

  it("Everywhere judges unjudged profile text at prefetch priority", async () => {
    setAiLensPolicy({ auto: "ahead" });
    const run = jest
      .spyOn(aiQueue, "run")
      .mockReturnValue(new Promise(() => {}));
    const unjudged = {
      ...baseComments[2],
      body: { text: `Unjudged words${filler}` },
    };
    const adapters = makeAdapters({
      lemmy: {
        getUser: async () => user,
        getUserContent: async () => ({ items: [unjudged] }),
      },
    });
    renderWithAdapters(<ProfileScreen {...profileProps} />, { adapters });
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        unjudged.body.text.trim(),
        2,
        expect.anything(),
      ),
    );
  });

  it("no chips until AI Lens is installed", async () => {
    mockLensStatus = "off";
    renderProfile();
    await screen.findByText(/MACHINEMADE comment/);
    expect(screen.queryByTestId(`profile-ai-chip-${aiComment.id}`)).toBeNull();
    expect(screen.queryByLabelText(/AI Lens/)).toBeNull();
  });
});

// --- Inbox ------------------------------------------------------------------

const signedIn = {
  account: {
    id: buildId({
      source: "lemmy",
      instance: "lemmy.world",
      kind: "user",
      nativeId: "me",
    }),
    source: "lemmy" as const,
    instance: "lemmy.world",
    username: "me",
    isGuest: false,
  },
};

const notif = (n: string, kind: string, text: string): any => ({
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "message",
    nativeId: `${kind}:${n}`,
  }),
  dedupKey: `dk-${n}`,
  source: "lemmy",
  instance: "lemmy.world",
  kind,
  read: true,
  createdAt: 1700000000000,
  author: {
    id: buildId({
      source: "lemmy",
      instance: "lemmy.world",
      kind: "user",
      nativeId: "bob",
    }),
    username: "bob",
    handle: "bob",
  },
  body: { text },
  ext: { source: "lemmy", apId: "x", local: true },
});

describe("AI Lens in the inbox", () => {
  it("chips replies and mentions, never mod actions", async () => {
    const reply = notif("1", "commentReply", `MACHINEMADE reply${filler}`);
    const mention = notif("2", "mention", `MACHINEMADE mention${filler}`);
    const mod = notif("3", "modAction", `MACHINEMADE removal${filler}`);
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [reply, mention, mod] }),
      },
    });
    renderWithAdapters(
      <InboxScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />,
      { adapters, initialScope: "lemmy" },
    );
    expect(await screen.findByTestId(`inbox-ai-chip-${reply.id}`)).toBeTruthy();
    expect(screen.getByTestId(`inbox-ai-chip-${mention.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`inbox-ai-chip-${mod.id}`)).toBeNull();
    expect(
      screen.getByLabelText(
        /bob replied to your comment.*AI Lens: likely AI-written/,
      ),
    ).toBeTruthy();
  });
});

/**
 * A comment row that throws while rendering costs that row, not the app. In
 * a release build an uncaught render error is fatal: a reply whose answer
 * www.reddit.com rendered (no author) used to close Janus as it landed.
 */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { PostScreen } from "../screens/PostScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { ToastProvider } from "../components/Toast";
import { mapPost } from "../../sources/reddit/mappers/post";
import {
  flattenRedditComments,
  mapPostedComment,
} from "../../sources/reddit/mappers/comment";
import { postCommentsFixture } from "../../sources/reddit/__fixtures__/redditSamples";
import { buildId } from "../../core/ids";
import type { Comment } from "../../core/model";

const post = mapPost(postCommentsFixture[0].data.children[0]);
const comments = flattenRedditComments(
  postCommentsFixture[1].data.children,
  post.id,
).comments;

/** What www's /api/comment answers (r2's "api-html" render of the comment). */
const wwwThing = {
  kind: "t1",
  data: {
    id: "t1_newc1",
    content: "&lt;div&gt;…&lt;/div&gt;",
    contentText: "my new reply",
    contentHTML:
      '&lt;div class="md"&gt;&lt;p&gt;my new reply&lt;/p&gt;&lt;/div&gt;',
    link: "t3_abc100",
    parent: "t3_abc100",
    replies: "",
  },
};

const me = {
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "me",
  }),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "me",
  isGuest: false,
};

function renderReplying(created: Comment) {
  const submitComment = jest.fn(async () => created);
  renderWithAdapters(
    <ToastProvider>
      <PostScreen
        navigation={mockNavigation as any}
        route={mockRoute({ post }) as any}
      />
    </ToastProvider>,
    {
      adapters: makeAdapters({
        reddit: {
          account: me,
          getComments: async () => ({ items: comments }),
          submitComment,
        },
      }),
      initialSource: "reddit",
    },
  );
}

async function reply(text: string) {
  await screen.findByText(comments[0].body.text!);
  await settle();
  fireEvent.press(screen.getByLabelText("Add a comment"));
  fireEvent.changeText(screen.getByLabelText("Comment text"), text);
  await act(async () => {
    fireEvent.press(screen.getByLabelText("Post comment"));
  });
}

describe("PostScreen comment rows", () => {
  it("shows a reply www answered with its rendered thing", async () => {
    renderReplying(
      mapPostedComment(wwwThing.data, {
        postId: post.id,
        markdown: "my new reply",
        author: "me",
        now: Date.now(),
      }),
    );
    await reply("my new reply");
    expect(await screen.findByText("my new reply")).toBeTruthy();
    expect(screen.getAllByText("u/me").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("render-guard")).toBeNull();
    await settle();
  });

  it("draws a note for a row that throws and keeps the thread up", async () => {
    // The old mapping of www's answer: no author username.
    const [broken] = flattenRedditComments([wwwThing], post.id).comments;
    expect(broken.author.username).toBeUndefined();
    // React logs the error the guard caught.
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderReplying(broken);
      await reply("my new reply");
      expect(
        await screen.findByText("Couldn't show this comment."),
      ).toBeTruthy();
      expect(screen.getByText(comments[0].body.text!)).toBeTruthy();
      await settle();
    } finally {
      quiet.mockRestore();
    }
  });
});

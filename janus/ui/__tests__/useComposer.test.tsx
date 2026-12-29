/**
 * The composer's submit when the network fails it. A reply whose request
 * never got through queues in the outbox and sends later. One that went
 * out and got no answer in time may have posted, so it is never queued to
 * send again: the draft stays, with an error that says to check the thread.
 */
import { act, renderHook } from "@testing-library/react-native";

import { SubmissionPendingError } from "../../core/adapter";
import { NetworkError } from "../../core/errors";
import type { Comment, Post } from "../../core/model";
import { useComposer } from "../screens/post/useComposer";
import { makeMockAdapter } from "./testUtils";

jest.mock("../components/Toast", () => ({ showToast: jest.fn() }));
jest.mock("../haptics", () => ({ playHaptic: jest.fn() }));
jest.mock("../../app/analytics", () => ({
  track: jest.fn(),
  trackError: jest.fn(),
}));
jest.mock("../../app/usageStats", () => ({
  bumpUsage: jest.fn(async () => {}),
}));
jest.mock("../../app/offline", () => ({ isOffline: jest.fn(() => false) }));
jest.mock("../../app/outbox", () => ({
  ...jest.requireActual("../../app/outbox"),
  enqueueComment: jest.fn(),
}));

/* eslint-disable import/first */
import { showToast } from "../components/Toast";
import { isOffline } from "../../app/offline";
import { enqueueComment } from "../../app/outbox";
/* eslint-enable import/first */

const post = {
  id: "reddit:www.reddit.com:post:abc",
  source: "reddit",
  instance: "www.reddit.com",
  title: "A thread",
} as unknown as Post;

function composerWith(submitComment: () => Promise<Comment>) {
  const adapter = makeMockAdapter("reddit", {
    account: { ...makeMockAdapter("reddit").account, isGuest: false },
    submitComment: jest.fn(submitComment),
  } as any);
  const onPosted = jest.fn();
  const hook = renderHook(() =>
    useComposer({
      post,
      adapter,
      replyBlockedReason: null,
      requestLogin: jest.fn(),
      onPosted,
      onEditedComment: jest.fn(),
      onEditedPost: jest.fn(),
    }),
  );
  act(() => hook.result.current.startReply());
  return { ...hook, adapter, onPosted };
}

async function submit(
  result: ReturnType<typeof composerWith>["result"],
): Promise<unknown> {
  let error: unknown;
  await act(async () => {
    await result.current.submit("my reply").catch((e: unknown) => {
      error = e;
    });
  });
  return error;
}

beforeEach(() => jest.clearAllMocks());

it("a connection that never got through queues the reply", async () => {
  const { result } = composerWith(async () => {
    throw new NetworkError("Network request failed");
  });
  expect(await submit(result)).toBeUndefined();
  expect(enqueueComment).toHaveBeenCalledWith({
    postId: post.id,
    parentId: post.id,
    markdown: "my reply",
    postTitle: "A thread",
  });
  expect(result.current.composer).toBeNull();
  expect(showToast).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Queued — posts when you're back" }),
  );
});

it("no answer in time keeps the draft and says to check the thread", async () => {
  const { result } = composerWith(async () => {
    throw new NetworkError("Network request timed out");
  });
  expect(await submit(result)).toBeInstanceOf(NetworkError);
  expect(enqueueComment).not.toHaveBeenCalled();
  // The composer stays open with its draft and the error.
  expect(result.current.composer).not.toBeNull();
  expect(result.current.error).toMatchObject({
    message:
      "Reddit didn't answer — your reply may have posted. Check the thread before you send it again.",
    retryable: false,
  });
});

it("offline before sending, the reply queues without a request", async () => {
  (isOffline as jest.Mock).mockReturnValueOnce(true);
  const { result, adapter } = composerWith(async () => {
    throw new Error("not sent");
  });
  expect(await submit(result)).toBeUndefined();
  expect(adapter.submitComment).not.toHaveBeenCalled();
  expect(enqueueComment).toHaveBeenCalledTimes(1);
});

it("a server failure after sending keeps the draft: it may have posted", async () => {
  // Reddit's backend timing out behind its app API reads as a 504.
  const { result } = composerWith(async () => {
    throw new NetworkError("Reddit's app API failed.", 504);
  });
  expect(await submit(result)).toBeInstanceOf(NetworkError);
  expect(enqueueComment).not.toHaveBeenCalled();
  expect(result.current.composer).not.toBeNull();
  expect(result.current.error).toMatchObject({
    message:
      "Reddit had a problem with it — your reply may have posted. Check the thread before you send it again.",
    retryable: false,
  });
});

it("a refusal (4xx) keeps the usual error", async () => {
  const { result } = composerWith(async () => {
    throw new NetworkError("Bad request", 400);
  });
  await submit(result);
  expect(result.current.error?.message).not.toMatch(/may have posted/);
});

it("an edit that was saved but not read back is saved, not a failure", async () => {
  const adapter = makeMockAdapter("reddit", {
    editContent: async () => {
      throw new SubmissionPendingError(
        "Saved. Reddit is slow to show the edit.",
      );
    },
  } as any);
  const onEditedComment = jest.fn();
  const { result } = renderHook(() =>
    useComposer({
      post,
      adapter,
      replyBlockedReason: null,
      requestLogin: jest.fn(),
      onPosted: jest.fn(),
      onEditedComment,
      onEditedPost: jest.fn(),
    }),
  );
  const id = "reddit:www.reddit.com:comment:t1_c";
  act(() =>
    result.current.startEditComment({ id } as Comment, { markdown: "before" }),
  );
  // Resolved, so the composer drops its draft.
  expect(await submit(result)).toBeUndefined();
  expect(onEditedComment).toHaveBeenCalledWith(id, {
    markdown: "my reply",
    text: "my reply",
  });
  expect(result.current.composer).toBeNull();
  expect(result.current.error).toBeNull();
  expect(showToast).toHaveBeenCalledWith(
    expect.objectContaining({
      message: "Saved. Reddit is slow to show the edit.",
      tone: "success",
    }),
  );
});

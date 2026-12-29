import { act, renderHook } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { useCommentActions } from "../screens/post/useCommentActions";
import { makeMockAdapter } from "./testUtils";
import type { Comment, Post } from "../../core/model";

it("Copy text keeps a comment's lines, links and spoilers, not VoiceOver's wording", async () => {
  const copied = jest
    .spyOn(Clipboard, "setStringAsync")
    .mockResolvedValue(true);
  const post = {
    id: "reddit:www.reddit.com:post:t3_a",
    source: "reddit",
    title: "T",
  } as unknown as Post;
  const { result } = renderHook(() =>
    useCommentActions({
      post,
      adapter: makeMockAdapter("reddit"),
      archived: false,
      archiveRecovery: false,
      enableArchiveRecovery: () => {},
      requestLogin: () => {},
    }),
  );
  const text =
    "See [docs](https://a.com/x).\n\n```\nbrew update\nbrew install foo\n```\n\n>!Bruce!<";
  await act(async () =>
    result.current.copy({
      id: "reddit:www.reddit.com:comment:t1_a",
      body: { text },
    } as unknown as Comment),
  );
  expect(copied).toHaveBeenCalledWith(
    "See docs (https://a.com/x).\n\nbrew update\nbrew install foo\n\nBruce",
  );
  copied.mockRestore();
});

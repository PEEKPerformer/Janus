import { useCallback, useEffect, useRef, useState } from "react";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../../types";
import { useAdapters } from "../../AdapterContext";
import { showToast } from "../../components/Toast";
import type { Comment } from "../../../core/model";

/**
 * Opens a found comment in its thread. The thread screen needs the post,
 * which a comment only names, so it's fetched first: `openingId` says which
 * row is waiting for it. Opening something else meanwhile calls it off.
 */
export function useOpenComment(
  navigation: NativeStackScreenProps<RootStackParamList>["navigation"],
): {
  open: (comment: Comment) => Promise<void>;
  openingId: string | null;
  cancel: () => void;
} {
  const { adapterForEntity } = useAdapters();
  const [openingId, setOpeningId] = useState<string | null>(null);
  const asked = useRef(0);
  const cancel = useCallback(() => {
    asked.current++;
    setOpeningId(null);
  }, []);
  useEffect(() => navigation.addListener("blur", cancel), [navigation, cancel]);
  useEffect(
    () => () => {
      asked.current++;
    },
    [],
  );

  const open = async (comment: Comment) => {
    const n = ++asked.current;
    setOpeningId(comment.id);
    try {
      const post = await adapterForEntity(comment).getPost(comment.postId);
      if (asked.current === n)
        navigation.navigate("Post", { post, focusCommentId: comment.id });
    } catch {
      if (asked.current === n)
        showToast({
          message: "Couldn't open that thread",
          tone: "warning",
          action: { label: "Retry", onPress: () => void open(comment) },
        });
    } finally {
      if (asked.current === n) setOpeningId(null);
    }
  };
  return { open, openingId, cancel };
}

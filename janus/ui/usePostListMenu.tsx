import React from "react";

import { useAdapters } from "./AdapterContext";
import { usePushCommunity } from "./communityNav";
import { useSettings } from "./SettingsContext";
import { ActionSheet } from "./components/ActionSheet";
import type { PostCardProps } from "./components/PostCard";
import { useMultiredditPicker } from "./screens/feed/useMultiredditPicker";
import { useMuteActions } from "./screens/feed/useMuteActions";
import { usePostMenu } from "./screens/feed/usePostMenu";
import type { Post } from "../core/model";
import type { RootStackParamList } from "./types";

/** The slice of a stack navigation prop a list of posts needs. */
interface PostListNav {
  navigate: <K extends "Post" | "ImageViewer">(
    name: K,
    params: RootStackParamList[K],
  ) => void;
  push: (name: "Community", params: RootStackParamList["Community"]) => void;
  isFocused?: () => boolean;
}

/**
 * What a post card does in a list that isn't a feed (search, a watch's
 * results), so it behaves like one: the picture opens in the image viewer,
 * the community on its own screen, and a long press brings up the feed's post
 * menu. Render `sheets` once on the screen.
 */
export function usePostListMenu(navigation: PostListNav): {
  cardProps: (
    post: Post,
  ) => Pick<
    PostCardProps,
    "onPress" | "onLongPress" | "onOpenCommunity" | "onOpenImage"
  >;
  sheets: React.ReactElement;
} {
  const { adapters, adapterForEntity } = useAdapters();
  const { settings, set } = useSettings();
  const pushCommunity = usePushCommunity(navigation);
  const mutes = useMuteActions({ filters: settings.filters, set });
  const multis = useMultiredditPicker(adapters.reddit);
  const menu = usePostMenu({
    adapterForEntity,
    reddit: adapters.reddit,
    muteCommunity: mutes.muteCommunity,
    muteUser: mutes.muteUser,
    openMultiPicker: multis.openMultiPicker,
    onSeriesChanged: () => {},
  });
  return {
    cardProps: (post) => ({
      onPress: () => navigation.navigate("Post", { post }),
      onLongPress: () => menu.openMenu(post),
      onOpenCommunity: pushCommunity,
      onOpenImage: (images, index, placeholders, details) =>
        navigation.navigate("ImageViewer", {
          images,
          index,
          placeholders,
          ...details,
        }),
    }),
    sheets: (
      <>
        <ActionSheet
          visible={!!menu.menuPost}
          title={menu.menuPost?.title}
          items={menu.items}
          onClose={menu.closeMenu}
        />
        <ActionSheet
          visible={!!multis.multiPick}
          title={multis.multiPick?.title}
          items={multis.multiPick?.items ?? []}
          onClose={multis.closeMultiPicker}
        />
      </>
    ),
  };
}

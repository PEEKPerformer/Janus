import React from "react";
import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import type { CommunityRef } from "../../core/model";
import type { SourceKind } from "../../core/ids";
import { radius, useTheme } from "../theme";
import { sourceTint } from "../sourceLook";
import { useCommunityIcon } from "../useCommunityIcon";

/**
 * The small community mark that leads a card header — the post card's look,
 * shared so every "community + handle" header matches: a 22pt round icon in a
 * source-coloured ring, or a source-coloured dot when the community has no
 * icon. Carries its own trailing gap (8pt after an icon, 7pt after the dot),
 * so the handle beside it needs no marginLeft.
 *
 * The icon comes from the ref, else the shared community-icon cache; with
 * `resolve` a miss is looked up through the owning adapter (see
 * app/communityIcons) — for listings that arrive without icons (Reddit's
 * profile comment rows, archived history).
 */
export function CommunityHeaderIcon({
  community,
  source,
  resolve = false,
}: {
  community: Pick<CommunityRef, "id" | "icon">;
  source: SourceKind;
  resolve?: boolean;
}) {
  const t = useTheme();
  const icon = useCommunityIcon(community, resolve);
  const sourceColor = sourceTint(t.colors, source);
  return icon ? (
    <Image
      source={{ uri: icon }}
      style={[styles.avatar, { borderColor: sourceColor }]}
      contentFit="cover"
      recyclingKey={community.id}
      testID="community-header-icon"
      accessibilityIgnoresInvertColors
    />
  ) : (
    <View
      style={[styles.dot, { backgroundColor: sourceColor }]}
      testID="community-header-dot"
    />
  );
}

const styles = StyleSheet.create({
  dot: { width: 9, height: 9, borderRadius: radius.pill, marginRight: 7 },
  avatar: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    marginRight: 8,
  },
});

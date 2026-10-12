import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { spacing, useTheme } from "../../theme";
import { PostScreen } from "../PostScreen";
import type { Post } from "../../../core/model";
import type { FeedNavigation } from "./types";

/** iPad/wide split view: the selected post, or a "select a post" placeholder. */
export function SplitDetailPane({
  navigation,
  detailPost,
  companions,
}: {
  navigation: FeedNavigation;
  detailPost: Post | null;
  /** The detail post's repost-collapse companions. */
  companions: Post[];
}) {
  const t = useTheme();
  return (
    <View style={styles.fill}>
      {detailPost ? (
        <PostScreen
          key={detailPost.id}
          {...({
            navigation,
            route: {
              key: `detail-${detailPost.id}`,
              name: "Post",
              // Embedded: no back chevron / edge-back inset inside the pane.
              params: companions.length
                ? { post: detailPost, embedded: true, companions }
                : { post: detailPost, embedded: true },
            },
          } as unknown as React.ComponentProps<typeof PostScreen>)}
        />
      ) : (
        <View style={[styles.fill, styles.splitEmpty]}>
          <Ionicons
            name="reader-outline"
            size={40}
            color={t.colors.textTertiary}
          />
          <Text
            style={[
              t.type.body,
              { color: t.colors.textTertiary, marginTop: spacing.md },
            ]}
          >
            Select a post to read it here
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  splitEmpty: { alignItems: "center", justifyContent: "center" },
});

import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { spacing, useTheme } from "../../theme";
import { Icon } from "../../components/Icon";
import { PaneWidth } from "../../layout";
import { PostScreen } from "../PostScreen";
import type { Post } from "../../../core/model";
import type { FeedNavigation } from "./types";

/**
 * iPad split view: the selected post, or a "select a post" placeholder.
 *
 * - Everything inside reads this pane's measured width from PaneWidthContext
 *   (readable insets, image renditions), not the window's.
 * - A30: the embedded PostScreen moves VoiceOver focus onto its own post
 *   title each time a post opens here (otherwise focus stays on the tapped
 *   row and the pane is silent).
 */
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
  const [paneW, setPaneW] = useState<number | undefined>(undefined);
  return (
    <View
      style={styles.fill}
      onLayout={(e) => setPaneW(Math.round(e.nativeEvent.layout.width))}
    >
      <PaneWidth width={paneW}>
        {detailPost ? (
          <PostScreen
            key={detailPost.id}
            {...({
              navigation,
              route: {
                key: `detail-${detailPost.id}`,
                name: "Post",
                // Embedded: no back chevron / edge-back inset inside the pane,
                // and the post focuses its own title for VoiceOver (A30).
                params: companions.length
                  ? { post: detailPost, embedded: true, companions }
                  : { post: detailPost, embedded: true },
              },
            } as unknown as React.ComponentProps<typeof PostScreen>)}
          />
        ) : (
          <View style={[styles.fill, styles.splitEmpty]}>
            <Icon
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
      </PaneWidth>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  splitEmpty: { alignItems: "center", justifyContent: "center" },
});

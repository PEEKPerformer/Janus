import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { spacing, useTheme } from "../../theme";
import { focusOn, visuallyHidden } from "../../a11y";
import { PaneWidth } from "../../layout";
import { PostScreen } from "../PostScreen";
import type { Post } from "../../../core/model";
import type { FeedNavigation } from "./types";

/**
 * iPad split view: the selected post, or a "select a post" placeholder.
 *
 * - Everything inside reads this pane's measured width from PaneWidthContext
 *   (readable insets, image renditions), not the window's.
 * - A30: opening a post moves VoiceOver focus into the pane, onto a heading
 *   naming it (otherwise focus stays on the tapped row and the pane is silent).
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
  const headingRef = useRef<Text>(null);
  const detailId = detailPost?.id;
  useEffect(() => {
    if (!detailId) return;
    return focusOn(headingRef, 350);
  }, [detailId]);
  return (
    <View
      style={styles.fill}
      onLayout={(e) => setPaneW(Math.round(e.nativeEvent.layout.width))}
    >
      <PaneWidth width={paneW}>
        {detailPost ? (
          <Text
            ref={headingRef}
            key={`heading-${detailPost.id}`}
            accessibilityRole="header"
            style={visuallyHidden}
            testID="split-detail-heading"
          >
            {`Post: ${detailPost.title}`}
          </Text>
        ) : null}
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
              accessible={false}
              accessibilityElementsHidden
              importantForAccessibility="no"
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

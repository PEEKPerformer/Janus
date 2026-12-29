import React, { useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../../types";
import { useTheme } from "../../theme";
import { ScreenHeader, type HeaderAction } from "../../components/ScreenHeader";
import type { SettingsPageId } from "../../settingsIndex";
import {
  SettingsHighlightProvider,
  useSettingsReveal,
} from "../../components/settingsHighlight";

/** Navigation handle every Settings page receives from its route component. */
export type SettingsNav = NativeStackNavigationProp<RootStackParamList>;

export interface SettingsPageProps {
  navigation: SettingsNav;
}

/**
 * Push a Settings sub-page. Always `push`, never `navigate`: from one
 * SettingsPage to another (Custom feeds → a feed's detail), `navigate` would
 * swap the focused page's params instead of stacking, so Back skipped the list.
 */
export function openSettingsPage(
  navigation: SettingsNav,
  page: SettingsPageId,
  groupId?: string,
  highlight?: string,
): void {
  navigation.push("SettingsPage", {
    page,
    ...(groupId ? { groupId } : null),
    ...(highlight ? { highlight } : null),
  });
}

/**
 * The sub-page being rendered (SettingsPageScreen provides it). Gives every
 * page stable ids without each one passing them: the page root is
 * `settings-page-<id>` and its Back button `settings-page-<id>-header-back`.
 */
export const SettingsPageIdContext = React.createContext<
  SettingsPageId | undefined
>(undefined);

/**
 * The `highlight` label a Settings search passed in, for the page's rows.
 * SettingsPageScreen provides it; SettingsPageLayout consumes it.
 */
export const HighlightLabelContext = React.createContext<string | undefined>(
  undefined,
);

/**
 * The frame every Settings page shares: the app's {@link ScreenHeader} (26pt
 * "Back" chevron, left-aligned title), then a scroll of inset-grouped cards
 * capped at 680pt and centred — so iPad lines stay readable — padded for the
 * home indicator and landscape notches.
 */
export function SettingsPageLayout({
  title,
  subtitle,
  navigation,
  actions,
  top,
  children,
  testID,
}: {
  title: string;
  subtitle?: string;
  navigation: SettingsNav;
  actions?: HeaderAction[];
  /** Fixed content between the header and the scroll (e.g. a search field). */
  top?: React.ReactNode;
  children: React.ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const label = React.useContext(HighlightLabelContext);
  const pageId = React.useContext(SettingsPageIdContext);
  const rootTestID = testID ?? (pageId ? `settings-page-${pageId}` : undefined);
  const scrollRef = useRef<ScrollView>(null);
  const contentRef = useRef<View>(null);
  const highlight = useSettingsReveal(label, contentRef, (y, animated) =>
    scrollRef.current?.scrollTo({ y, animated }),
  );
  return (
    <SettingsHighlightProvider value={highlight}>
      <View
        testID={rootTestID}
        style={[styles.fill, { backgroundColor: t.colors.bg }]}
      >
        <ScreenHeader
          title={title}
          subtitle={subtitle}
          back={() => navigation.goBack()}
          actions={actions}
          testID={rootTestID ? `${rootTestID}-header` : undefined}
        />
        {top ? (
          <View
            style={[
              styles.column,
              { paddingLeft: insets.left, paddingRight: insets.right },
            ]}
          >
            {top}
          </View>
        ) : null}
        <ScrollView
          ref={scrollRef}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{
            paddingTop: t.spacing.sm,
            paddingBottom: insets.bottom + t.spacing.xl,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
        >
          <View ref={contentRef} collapsable={false} style={styles.column}>
            {children}
          </View>
        </ScrollView>
      </View>
    </SettingsHighlightProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 680, alignSelf: "center" },
});

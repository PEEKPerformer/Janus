import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../../types";
import { useTheme } from "../../theme";
import { ScreenHeader, type HeaderAction } from "../../components/ScreenHeader";
import type { SettingsPageId } from "../../settingsIndex";

/** Navigation handle every Settings page receives from its route component. */
export type SettingsNav = NativeStackNavigationProp<RootStackParamList>;

export interface SettingsPageProps {
  navigation: SettingsNav;
}

/** Push a Settings sub-page. */
export function openSettingsPage(
  navigation: SettingsNav,
  page: SettingsPageId,
  groupId?: string,
): void {
  navigation.navigate("SettingsPage", groupId ? { page, groupId } : { page });
}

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
  return (
    <View
      testID={testID}
      style={[styles.fill, { backgroundColor: t.colors.bg }]}
    >
      <ScreenHeader
        title={title}
        subtitle={subtitle}
        back={() => navigation.goBack()}
        actions={actions}
        testID={testID ? `${testID}-header` : undefined}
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
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{
          paddingTop: t.spacing.sm,
          paddingBottom: insets.bottom + t.spacing.xl,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      >
        <View style={styles.column}>{children}</View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 680, alignSelf: "center" },
});

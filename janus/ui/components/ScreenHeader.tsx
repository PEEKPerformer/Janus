/**
 * ScreenHeader — the one custom header bar (replaces the five variants).
 * Left-aligned title, bgElevated, hairline bottom border, 26pt "Back" chevron,
 * `minHeight` 44 (never a fixed height, so large text grows instead of
 * clipping), and the top safe-area inset applied by default.
 *
 * API:
 *   <ScreenHeader
 *     title: string
 *     subtitle?: string                 // small tertiary line under the title
 *     subtitleLines?: number            // wrap limit for the subtitle (default 1)
 *     back?: "auto" | (() => void) | false
 *         "auto" (default) → shows when the navigator can go back; calls navigation.goBack()
 *         fn               → always shows; calls fn (use for custom close / testability)
 *         false            → no back button
 *     backLabel?: string                // VoiceOver label (default "Back")
 *     backIcon?: IoniconName            // default "chevron-back" ("close" for modal-ish pages)
 *     leading?: ReactNode               // replaces the back button slot (e.g. hamburger IconButton)
 *     onTitlePress?: () => void         // makes the title block pressable (feed switcher); it keeps the
 *                                       // header role (VoiceOver rotor) and gets `titleHint`
 *     titleHint?: string                // VoiceOver hint for a pressable title (default "Double-tap to open")
 *     titleRef?: Ref<View | Text>       // the title's accessible element, for focusOn() when an overlay opens
 *     titleAccessibilityLabel?: string
 *     titleTestID?: string              // testID of the title block (the button when onTitlePress)
 *     titleAccessory?: ReactNode        // inline after the title (e.g. a chevron-down glyph)
 *     actions?: Array<{ icon; label; onPress; badge?; selected?; selectedIcon?; tone?; disabled?; testID? }>
 *                                       // rendered as IconButtons (glyph lg/24)
 *     trailing?: ReactNode              // after the actions (e.g. a Follow <Button size="sm"/>)
 *     variant?="elevated"|"plain"       // elevated: bgElevated + hairline (default); plain: bg, no border
 *     safeArea?: boolean                // pad by insets.top (default true; false inside modals/sheets;
 *                                       // a screen opened over a modal route is known to be one)
 *     testID?, style?
 *   />
 *
 * Example:
 *   <ScreenHeader title="Read later" subtitle="12 posts"
 *     actions={[{ icon: "trash-outline", label: "Clear all", onPress: clear }]} />
 */
import React, { useContext } from "react";
import {
  Pressable,
  Text,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  NavigationContext,
  NavigationRouteContext,
} from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconButton, type IconTone, type IoniconName } from "./IconButton";
import { JText } from "./JText";
import { CHROME_MAX_FONT_SCALE, useTheme } from "../theme";
import { isStackedOnModal } from "../modalRoutes";

export interface HeaderAction {
  icon: IoniconName;
  label: string;
  onPress: () => void;
  badge?: number | boolean;
  selected?: boolean;
  selectedIcon?: IoniconName;
  tone?: IconTone;
  disabled?: boolean;
  testID?: string;
}

export interface ScreenHeaderProps {
  title: string;
  subtitle?: string;
  /** Lines the subtitle may wrap to before truncating (default 1). */
  subtitleLines?: number;
  back?: "auto" | (() => void) | false;
  backLabel?: string;
  backIcon?: IoniconName;
  leading?: React.ReactNode;
  onTitlePress?: () => void;
  /** VoiceOver hint when the title is pressable. */
  titleHint?: string;
  /** Ref to the title's accessible element (for `focusOn` on open). */
  titleRef?: React.Ref<View | Text>;
  titleAccessibilityLabel?: string;
  /** testID of the title block (the title button when `onTitlePress`). */
  titleTestID?: string;
  titleAccessory?: React.ReactNode;
  actions?: HeaderAction[];
  trailing?: React.ReactNode;
  variant?: "elevated" | "plain";
  safeArea?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/** Back chevron glyph — slightly larger than toolbar icons, per iOS. */
export const BACK_GLYPH = 26;

export function ScreenHeader({
  title,
  subtitle,
  subtitleLines = 1,
  back = "auto",
  backLabel = "Back",
  backIcon = "chevron-back",
  leading,
  onTitlePress,
  titleHint = "Double-tap to open",
  titleRef,
  titleAccessibilityLabel,
  titleTestID,
  titleAccessory,
  actions,
  trailing,
  variant = "elevated",
  safeArea = true,
  testID,
  style,
}: ScreenHeaderProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  // Read the context directly (not useNavigation) so the header also renders
  // outside a navigator — isolated screen tests, previews.
  const navigation = useContext(NavigationContext);
  const route = useContext(NavigationRouteContext);
  // In a page sheet (the comments, opened from the Reel) there's no status
  // bar over the header.
  const inSheet = isStackedOnModal(
    navigation?.getState?.()?.routes,
    route?.key,
  );

  let onBack: (() => void) | null = null;
  if (typeof back === "function") onBack = back;
  else if (back === "auto" && navigation?.canGoBack?.())
    onBack = () => navigation.goBack();

  const elevated = variant === "elevated";
  const leadingNode = leading ? (
    leading
  ) : onBack ? (
    <IconButton
      icon={backIcon}
      label={backLabel}
      glyphSize={BACK_GLYPH}
      onPress={onBack}
      testID={testID ? `${testID}-back` : undefined}
    />
  ) : null;

  const titleBlock = (
    <>
      <View style={styles.titleRow}>
        <JText
          ref={
            onTitlePress || titleAccessibilityLabel
              ? undefined
              : (titleRef as React.Ref<Text>)
          }
          variant="title"
          maxScale={CHROME_MAX_FONT_SCALE}
          numberOfLines={1}
          accessibilityRole={onTitlePress ? undefined : "header"}
          style={styles.flexShrink}
        >
          {title}
        </JText>
        {titleAccessory ? (
          <View style={{ marginLeft: t.spacing.xs }}>{titleAccessory}</View>
        ) : null}
      </View>
      {subtitle ? (
        <JText
          variant="small"
          tone="tertiary"
          maxScale={CHROME_MAX_FONT_SCALE}
          numberOfLines={subtitleLines}
        >
          {subtitle}
        </JText>
      ) : null}
    </>
  );

  return (
    <View
      testID={testID}
      style={[
        {
          paddingTop: safeArea && !inSheet ? insets.top : 0,
          backgroundColor: elevated ? t.colors.bgElevated : t.colors.bg,
          borderBottomColor: t.colors.border,
          borderBottomWidth: elevated ? StyleSheet.hairlineWidth : 0,
        },
        style,
      ]}
    >
      <View
        style={[
          styles.bar,
          {
            minHeight: t.headerHeight,
            paddingLeft: leadingNode ? t.spacing.xs : t.spacing.lg,
            paddingRight: t.spacing.xs,
          },
        ]}
      >
        {leadingNode}
        {onTitlePress ? (
          <Pressable
            ref={titleRef as React.Ref<View>}
            onPress={onTitlePress}
            // A header (so the rotor finds the screen's title) that still
            // activates on double-tap; the hint says so.
            accessibilityRole="header"
            accessibilityHint={titleHint}
            accessibilityLabel={
              titleAccessibilityLabel ??
              (subtitle ? `${title}, ${subtitle}` : title)
            }
            hitSlop={{ top: 6, bottom: 6 }}
            testID={titleTestID}
            style={({ pressed }) => [
              styles.titleBlock,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            {titleBlock}
          </Pressable>
        ) : (
          <View
            ref={
              titleAccessibilityLabel
                ? (titleRef as React.Ref<View>)
                : undefined
            }
            style={styles.titleBlock}
            testID={titleTestID}
            accessible={!!titleAccessibilityLabel}
            accessibilityRole={titleAccessibilityLabel ? "header" : undefined}
            accessibilityLabel={titleAccessibilityLabel}
          >
            {titleBlock}
          </View>
        )}
        {actions?.map((a) => (
          <IconButton
            key={a.label}
            icon={a.icon}
            label={a.label}
            onPress={a.onPress}
            badge={a.badge}
            selected={a.selected}
            selectedIcon={a.selectedIcon}
            tone={a.tone}
            disabled={a.disabled}
            testID={a.testID}
          />
        ))}
        {trailing ? (
          <View style={{ marginLeft: t.spacing.xs }}>{trailing}</View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center" },
  titleBlock: { flex: 1, justifyContent: "center", paddingVertical: 4 },
  titleRow: { flexDirection: "row", alignItems: "center" },
  flexShrink: { flexShrink: 1 },
});

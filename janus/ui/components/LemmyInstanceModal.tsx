import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
// I11: keyboard-controller's KAV tracks the real keyboard frame (floating
// iPad keyboard, Stage Manager windows); RN's adds bogus padding there.
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { isValidHost, validateLemmyInstance } from "../../app/AccountManager";
import { singleLineInputType, useTheme } from "../theme";
import { focusOn, useAnnounce } from "../a11y";
import { useSearchField } from "../useSearchField";
import { Icon } from "./Icon";
import { JText } from "./JText";
import { IconButton } from "./IconButton";
import { ListRow } from "./ListRow";
import { ScreenHeader } from "./ScreenHeader";
import { SectionHeader } from "./SectionHeader";
import {
  POPULAR_LEMMY_INSTANCES,
  normalizeInstance,
} from "../../sources/lemmy/LemmyInstance";

/**
 * Lemmy instance chooser — pick a well-known instance or type a custom one.
 * The Fediverse has no single home server, so (like Voyager) the user selects
 * which instance to browse/post on. A typed address is checked before it's
 * handed back: the caller may keep it, and a typo kept in the browse list
 * fails on every load.
 */
export function LemmyInstanceModal({
  current,
  onSelect,
  onClose,
}: {
  current: string;
  onSelect: (instance: string) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  // Uncontrolled (useSearchField): a controlled `value` lost the tail of a
  // fast typing burst on iOS.
  const custom = useSearchField();
  const customValid = isValidHost(normalizeInstance(custom.query));
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  useAnnounce(error ?? null);
  // Closing the picker, or picking a listed server, drops a check underway.
  const check = useRef<AbortController | null>(null);
  useEffect(() => () => check.current?.abort(), []);
  const submitCustom = async () => {
    const host = normalizeInstance(custom.draft.current);
    if (!host || checking) return;
    if (host === current || POPULAR_LEMMY_INSTANCES.includes(host)) {
      onSelect(host);
      return;
    }
    const ctrl = new AbortController();
    check.current = ctrl;
    setError(undefined);
    setChecking(true);
    const result = await validateLemmyInstance(
      host,
      undefined,
      undefined,
      ctrl.signal,
    );
    if (ctrl.signal.aborted) return;
    setChecking(false);
    if (result.ok) onSelect(result.instance);
    else setError(result.error);
  };
  const titleRef = useRef<View | Text>(null);
  // VoiceOver: land on the title when the overlay opens (A3).
  useEffect(() => focusOn(titleRef), []);

  return (
    // A full-screen overlay (not an RN Modal): trap VoiceOver inside it and
    // let the escape gesture (two-finger Z) close it.
    <View
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: t.colors.bg, zIndex: 110 },
      ]}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      testID="lemmy-instance-picker"
    >
      <ScreenHeader
        title="Choose instance"
        titleRef={titleRef}
        back={false}
        actions={[
          { icon: "close", label: "Close instance picker", onPress: onClose },
        ]}
      />
      <SafeAreaView style={styles.fill} edges={["bottom", "left", "right"]}>
        <KeyboardAvoidingView
          // I10: a readable column on iPad, full width on a phone.
          style={[styles.fill, styles.column]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View
            style={{
              padding: t.spacing.lg,
              paddingBottom: t.spacing.sm,
            }}
          >
            <View
              style={[
                styles.customBox,
                {
                  backgroundColor: t.colors.bgElevated,
                  borderColor: t.colors.border,
                  borderRadius: t.radius.md,
                  paddingLeft: t.spacing.md,
                },
              ]}
            >
              <Icon
                name="globe-outline"
                size={t.iconSize.sm}
                color={t.colors.textTertiary}
              />
              <TextInput
                {...custom.inputProps}
                onChangeText={(text) => {
                  setError(undefined);
                  custom.inputProps.onChangeText(text);
                }}
                editable={!checking}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="go"
                submitBehavior="submit"
                onSubmitEditing={() => void submitCustom()}
                placeholder="Custom instance (e.g. lemmy.zip)"
                placeholderTextColor={t.colors.textTertiary}
                style={[
                  singleLineInputType(t.type.body),
                  { minHeight: 41 },
                  styles.customInput,
                  { color: t.colors.text, marginLeft: t.spacing.sm },
                ]}
                accessibilityLabel="Custom instance"
              />
              {checking ? (
                <ActivityIndicator
                  color={t.colors.textSecondary}
                  style={{ width: t.hit }}
                  accessibilityLabel="Checking the server"
                />
              ) : custom.hasText ? (
                <IconButton
                  icon="arrow-forward-circle"
                  label="Use custom instance"
                  size="lg"
                  tone={customValid ? "accent" : "tertiary"}
                  disabled={!customValid}
                  onPress={() => void submitCustom()}
                />
              ) : null}
            </View>
            {error ? (
              <JText
                variant="small"
                tone="danger"
                accessibilityRole="alert"
                style={{ marginTop: t.spacing.sm }}
                testID="lemmy-instance-error"
              >
                {error}
              </JText>
            ) : null}
          </View>

          <FlatList
            data={POPULAR_LEMMY_INSTANCES}
            keyExtractor={(i) => i}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              <SectionHeader title="Popular instances" first />
            }
            renderItem={({ item, index }) => (
              <ListRow
                title={item}
                icon="planet"
                iconTint={t.colors.lemmy}
                accessory="check"
                role="radio"
                selected={item === current}
                surface="none"
                position={
                  index === POPULAR_LEMMY_INSTANCES.length - 1
                    ? "last"
                    : index === 0
                      ? "first"
                      : "middle"
                }
                accessibilityLabel={item}
                onPress={() => onSelect(item)}
              />
            )}
          />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", maxWidth: 560, alignSelf: "center" },
  customBox: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
  },
  customInput: { flex: 1, paddingVertical: 10 },
});

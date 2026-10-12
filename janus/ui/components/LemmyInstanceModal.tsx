import React, { useEffect, useRef, useState } from "react";
import {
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
import { singleLineInputType, useTheme } from "../theme";
import { focusOn } from "../a11y";
import { Icon } from "./Icon";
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
 * which instance to browse/post on.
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
  const [custom, setCustom] = useState("");
  const customHost = normalizeInstance(custom);
  const customValid = customHost.includes(".") && !customHost.includes(" ");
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
                value={custom}
                onChangeText={setCustom}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="go"
                onSubmitEditing={() => customValid && onSelect(customHost)}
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
              {custom.length > 0 ? (
                <IconButton
                  icon="arrow-forward-circle"
                  label="Use custom instance"
                  size="lg"
                  tone={customValid ? "accent" : "tertiary"}
                  disabled={!customValid}
                  onPress={() => customValid && onSelect(customHost)}
                />
              ) : null}
            </View>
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

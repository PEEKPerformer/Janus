import React, { useEffect, useRef, useState } from "react";
import {
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme";
import { JText } from "./JText";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { showToast, ToastHost } from "./Toast";

/**
 * A page sheet that presents text with native selection, so the user can copy
 * a passage out of a post or comment — or quote it into a reply (W7).
 * Source-agnostic: it shows whatever plain text/markdown the caller hands it.
 *
 * API:
 *   <SelectTextModal
 *     visible text onClose            // unchanged
 *     onQuote?: (selected: string) => void   // adds "Quote in reply"; gets the
 *                                            // selection, or all text if none.
 *                                            // The modal closes first.
 *     title?: string                  // default "Select text"
 *   />
 *
 * On iOS the text is a read-only multiline TextInput (as Hydra does), so the
 * selection is reported via onSelectionChange; elsewhere it falls back to
 * selectable Text (Copy/Quote then use the whole text).
 */
export function SelectTextModal({
  visible,
  text,
  onClose,
  onQuote,
  title = "Select text",
}: {
  visible: boolean;
  text: string;
  onClose: () => void;
  onQuote?: (selected: string) => void;
  title?: string;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [sel, setSel] = useState({ start: 0, end: 0 });
  const pendingQuote = useRef<string | null>(null);

  useEffect(() => {
    if (visible) setSel({ start: 0, end: 0 });
  }, [visible, text]);

  const selected = sel.end > sel.start ? text.slice(sel.start, sel.end) : text;
  const hasSelection = sel.end > sel.start;

  const copy = async () => {
    try {
      await Clipboard.setStringAsync(selected);
      showToast({
        message: hasSelection ? "Selection copied" : "Text copied",
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
    } catch {
      /* clipboard unavailable */
    }
  };

  const quote = () => {
    if (!onQuote) return;
    // Hand off after the sheet is gone, so the composer isn't presented under
    // a dismissing modal.
    // (Modal.onDismiss is iOS-only; elsewhere hand off immediately.)
    if (Platform.OS === "ios") pendingQuote.current = selected;
    onClose();
    if (Platform.OS !== "ios") onQuote(selected);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      onDismiss={() => {
        const q = pendingQuote.current;
        pendingQuote.current = null;
        if (q !== null) onQuote?.(q);
      }}
    >
      <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
        {/* pageSheet already sits below the status bar: no top inset. */}
        <View style={[styles.bar, { borderBottomColor: t.colors.border }]}>
          <JText variant="title" accessibilityRole="header" style={styles.flex}>
            {title}
          </JText>
          <IconButton
            icon="close"
            label="Close"
            tone="primary"
            onPress={onClose}
          />
        </View>
        <View style={styles.flex}>
          {Platform.OS === "ios" ? (
            <TextInput
              value={text}
              editable={false}
              multiline
              scrollEnabled
              onSelectionChange={(e) => setSel(e.nativeEvent.selection)}
              accessibilityLabel="Text to select"
              style={[
                t.type.body,
                styles.input,
                { color: t.colors.text, lineHeight: 24 },
              ]}
            />
          ) : (
            <ScrollView contentContainerStyle={styles.body}>
              <Text
                selectable
                style={[t.type.body, { color: t.colors.text, lineHeight: 24 }]}
              >
                {text}
              </Text>
            </ScrollView>
          )}
          {/* The app's own toasts draw underneath this sheet, so it has a layer
            of its own, above the buttons rather than over them. */}
          <ToastHost />
        </View>
        <View
          style={[
            styles.footer,
            {
              borderTopColor: t.colors.border,
              paddingBottom: Math.max(insets.bottom, t.spacing.md),
            },
          ]}
        >
          <Button
            title={hasSelection ? "Copy selection" : "Copy all"}
            variant="secondary"
            icon="copy-outline"
            onPress={() => void copy()}
          />
          <View style={styles.flex} />
          {onQuote ? (
            <Button
              title="Quote in reply"
              icon="chatbox-ellipses-outline"
              onPress={quote}
            />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 4,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    padding: 16,
    textAlignVertical: "top",
  },
  body: { padding: 16, paddingBottom: 48 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

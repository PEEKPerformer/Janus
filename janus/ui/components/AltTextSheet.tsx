import React, { useEffect, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Image } from "expo-image";
import { useTheme } from "../theme";
import { Button } from "./Button";
import { JText } from "./JText";
import { Sheet } from "./Sheet";

/** Long enough for a real description; Lemmy stores up to ~1500 characters. */
export const ALT_TEXT_MAX = 1000;

/** Reddit's cap on the caption of a gallery picture. */
export const CAPTION_MAX = 180;

const COPY = {
  alt: {
    title: "Alt text",
    a11y: "Describe this image",
    note: "Describe the image for people who use a screen reader or can't load it.",
    placeholder: "e.g. A cat asleep on a stack of books",
    max: ALT_TEXT_MAX,
  },
  caption: {
    title: "Caption",
    a11y: "Caption this image",
    note: "Everyone sees it under the image.",
    placeholder: "e.g. Day three, after the second coat",
    max: CAPTION_MAX,
  },
};

/**
 * W14: describe an image for people using a screen reader. A small keyboard-
 * aware {@link Sheet} with a thumbnail, a multiline field and Save. Used for
 * inline markdown images (`![alt](url)`) and ComposeScreen image posts (Lemmy
 * `alt_text`). Saving an empty field removes the description. With
 * `purpose="caption"` it asks for the words under a gallery picture instead
 * (Reddit).
 *
 * API:
 *   <AltTextSheet visible purpose? imageUri? initial onSave(alt) onClose onDismissed? />
 */
export function AltTextSheet({
  visible,
  purpose = "alt",
  imageUri,
  initial,
  onSave,
  onClose,
  onDismissed,
}: {
  visible: boolean;
  purpose?: keyof typeof COPY;
  imageUri?: string;
  initial: string;
  onSave: (alt: string) => void;
  onClose: () => void;
  onDismissed?: () => void;
}) {
  const t = useTheme();
  const [alt, setAlt] = useState(initial);
  const copy = COPY[purpose];

  useEffect(() => {
    if (visible) setAlt(initial);
  }, [visible, initial]);

  const save = () => {
    onSave(alt.trim());
    onClose();
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={onDismissed}
      keyboardAware
      title={copy.title}
      dismissLabel={`Close ${copy.title.toLowerCase()}`}
      accessibilityLabel={copy.a11y}
      testID="alt-text-sheet"
    >
      <View style={{ paddingHorizontal: t.spacing.lg }}>
        <View style={styles.row}>
          {imageUri ? (
            <Image
              source={{ uri: imageUri }}
              style={[
                styles.thumb,
                {
                  borderRadius: t.radius.md,
                  backgroundColor: t.colors.bgElevated,
                },
              ]}
              contentFit="cover"
              accessible={false}
            />
          ) : null}
          <JText variant="small" tone="secondary" style={styles.flex}>
            {copy.note}
          </JText>
        </View>
        <TextInput
          value={alt}
          onChangeText={setAlt}
          placeholder={copy.placeholder}
          placeholderTextColor={t.colors.textTertiary}
          autoFocus
          multiline
          maxLength={copy.max}
          submitBehavior="blurAndSubmit"
          returnKeyType="done"
          onSubmitEditing={save}
          accessibilityLabel={copy.title}
          testID="alt-text-input"
          style={[
            t.type.body,
            styles.input,
            {
              borderColor: t.colors.border,
              borderRadius: t.radius.md,
              color: t.colors.text,
              backgroundColor: t.colors.bg,
              paddingHorizontal: t.spacing.md,
              paddingVertical: t.spacing.md,
              marginTop: t.spacing.md,
            },
          ]}
        />
        <Button
          title="Save"
          fullWidth
          onPress={save}
          accessibilityLabel={`Save ${copy.title.toLowerCase()}`}
          testID="alt-text-save"
          style={{ marginTop: t.spacing.md, marginBottom: t.spacing.md }}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: 56, height: 56 },
  flex: { flex: 1 },
  input: {
    minHeight: 88,
    maxHeight: 160,
    textAlignVertical: "top",
    borderWidth: StyleSheet.hairlineWidth,
  },
});

/**
 * ComposeLink — the address of a link post. "https://" may be left out; Paste
 * takes a link off the clipboard while the field is empty. What's wrong with
 * an address is said once the field is left, not while it's being typed.
 */
import React, { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";

import { Button } from "../../components/Button";
import { JText } from "../../components/JText";
import { clipboardUrl } from "../../components/MarkdownInput";
import { singleLineInputType, useTheme } from "../../theme";
import { webAddress } from "./postCheck";

/**
 * The link on the clipboard. iOS only calls it one when it was copied as a
 * link; an address copied out of a text is a string, which is worth reading
 * once Paste has been tapped.
 */
async function copiedLink(): Promise<string | undefined> {
  const url = await clipboardUrl();
  if (url) return url;
  try {
    return webAddress(await Clipboard.getStringAsync());
  } catch {
    return undefined;
  }
}

export function ComposeLink({
  ref,
  value,
  onChange,
  onSubmit,
  editable,
  optional,
}: {
  ref?: React.Ref<TextInput>;
  value: string;
  onChange: (url: string) => void;
  /** Return: on to the next field. */
  onSubmit?: () => void;
  editable: boolean;
  /** Editing a Lemmy post, whose link may be taken away. */
  optional?: boolean;
}) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  const [nothingToPaste, setNothingToPaste] = useState(false);
  const empty = !value.trim();
  const note =
    !empty && !focused && !webAddress(value)
      ? "That isn't a web address. It should look like https://example.com."
      : empty && nothingToPaste
        ? "There's no link on your clipboard."
        : null;
  const paste = async () => {
    const url = await copiedLink();
    setNothingToPaste(!url);
    if (url) onChange(url);
  };
  return (
    <View>
      <View style={styles.row}>
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={optional ? "Link (optional)" : "Link"}
          placeholderTextColor={t.colors.textTertiary}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          textContentType="URL"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={onSubmit}
          clearButtonMode="while-editing"
          style={[
            singleLineInputType(t.type.body),
            styles.input,
            { color: t.colors.text, paddingHorizontal: t.spacing.lg },
          ]}
          accessibilityLabel="Link URL"
          editable={editable}
        />
        {empty && editable ? (
          <Button
            title="Paste"
            variant="ghost"
            size="sm"
            accessibilityLabel="Paste link"
            onPress={() => void paste()}
            style={{ marginRight: t.spacing.sm }}
          />
        ) : null}
      </View>
      {note ? (
        <JText
          variant="small"
          tone={empty ? "tertiary" : "danger"}
          style={{
            paddingHorizontal: t.spacing.lg,
            paddingBottom: t.spacing.md,
          }}
        >
          {note}
        </JText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  input: { flex: 1, minHeight: 48 },
});

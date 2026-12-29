/**
 * ComposeImages — the pictures of a new image post: a "Choose images" box, one
 * large preview for a single picture, or a strip of numbered thumbnails for
 * several. A thumbnail opens a menu (describe, move, remove, try again);
 * VoiceOver has the same as actions on the thumbnail itself.
 *
 * API:
 *   <ComposeImages
 *     pics={useComposeImages(…)}
 *     max={number}                       // 1 = one picture only
 *     words={"alt" | "caption" | null}   // what a picture can be given
 *     waitingFor={string | undefined}    // why nothing uploads yet
 *     disabled={boolean}
 *     onAdd={() => void}                 // open the photo picker
 *   />
 */
import React, { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import { a11yActionProps } from "../../a11y";
import { ActionSheet, type ActionItem } from "../../components/ActionSheet";
import { AltTextSheet } from "../../components/AltTextSheet";
import { Button } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { JText } from "../../components/JText";
import { PressableScale } from "../../components/PressableScale";
import { useTheme, withAlpha } from "../../theme";
import type { ComposeImage } from "./imageList";
import type { ComposeImages as Pics } from "./useComposeImages";

const THUMB = 112;
/** A single picture's height at most, so the text under it stays in sight. */
const ONE_MAX_HEIGHT = 260;

export function ComposeImages({
  pics,
  max,
  words,
  waitingFor,
  disabled,
  onAdd,
}: {
  pics: Pics;
  max: number;
  words: "alt" | "caption" | null;
  waitingFor?: string;
  disabled?: boolean;
  onAdd: () => void;
}) {
  const t = useTheme();
  const { images } = pics;
  /** The picture whose menu / words are open. */
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [wordsFor, setWordsFor] = useState<string | null>(null);

  const noun = words === "caption" ? "caption" : "alt text";
  const describing = images.find((i) => i.key === wordsFor);
  const room = max - images.length;

  if (!images.length)
    return (
      <Pressable
        onPress={onAdd}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={max > 1 ? "Choose images" : "Choose image"}
        accessibilityState={{ disabled: !!disabled }}
        style={({ pressed }) => [
          styles.empty,
          {
            borderColor: t.colors.border,
            borderRadius: t.radius.md,
            backgroundColor: pressed
              ? t.colors.cardPressed
              : withAlpha(t.colors.bgElevated, 0.6),
          },
        ]}
      >
        <Ionicons
          name="images-outline"
          size={t.iconSize.lg}
          color={t.colors.accentText}
        />
        <JText
          variant="label"
          tone="accent"
          style={{ marginTop: t.spacing.xs }}
        >
          {max > 1 ? "Choose images" : "Choose image"}
        </JText>
      </Pressable>
    );

  /** What can be done to a picture: the menu, and VoiceOver's actions. */
  const actionsFor = (img: ComposeImage, i: number): ActionItem[] => [
    ...(img.status === "failed" && img.retryable
      ? [
          {
            label: "Try again",
            icon: "refresh" as const,
            onPress: () => pics.retry(img.key),
          },
        ]
      : []),
    ...(words
      ? [
          {
            label: `${img.text ? "Edit" : "Add"} ${noun}`,
            icon: "chatbox-ellipses-outline" as const,
            subtitle: img.text,
            onPress: () => setWordsFor(img.key),
          },
        ]
      : []),
    ...(i > 0
      ? [
          {
            label: "Move earlier",
            icon: "arrow-back" as const,
            onPress: () => pics.move(img.key, -1),
          },
        ]
      : []),
    ...(i > 1
      ? [
          {
            label: "Make it the first",
            icon: "play-skip-back-outline" as const,
            onPress: () => pics.move(img.key, -i),
          },
        ]
      : []),
    ...(i < images.length - 1
      ? [
          {
            label: "Move later",
            icon: "arrow-forward" as const,
            onPress: () => pics.move(img.key, 1),
          },
        ]
      : []),
    {
      label: "Remove",
      icon: "trash-outline" as const,
      destructive: true,
      onPress: () => pics.remove(img.key),
    },
  ];

  const spoken = (img: ComposeImage, i: number) =>
    [
      images.length > 1
        ? `Image ${i + 1} of ${images.length}`
        : "Attached image",
      img.text,
      img.status === "uploading"
        ? "uploading"
        : img.status === "failed"
          ? "upload failed"
          : img.status === "waiting"
            ? "not uploaded yet"
            : undefined,
    ]
      .filter(Boolean)
      .join(", ");

  const failed = images.filter((i) => i.status === "failed");
  const again = failed.filter((i) => i.retryable);
  const waiting = images.some((i) => i.status === "waiting");
  const menuIndex = images.findIndex((i) => i.key === menuFor);
  const menuImage = images[menuIndex];

  return (
    <View>
      {images.length === 1 ? (
        <OnePicture
          img={images[0]}
          label={spoken(images[0], 0)}
          onRemove={() => pics.remove(images[0].key)}
        />
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          // Runs to the card's edges, past the padding around this.
          style={{ marginHorizontal: -t.spacing.lg }}
          contentContainerStyle={{
            gap: t.spacing.sm,
            paddingHorizontal: t.spacing.lg,
          }}
          testID="image-strip"
        >
          {images.map((img, i) => {
            const actions = actionsFor(img, i);
            return (
              <PressableScale
                key={img.key}
                onPress={() => setMenuFor(img.key)}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={spoken(img, i)}
                accessibilityHint={`Opens a menu to ${words ? `${words === "caption" ? "caption" : "describe"}, ` : ""}move or remove it`}
                {...a11yActionProps(
                  actions.map((a) => ({ name: a.label, label: a.label })),
                  (name) => actions.find((a) => a.label === name)?.onPress(),
                )}
                style={[styles.thumb, { borderRadius: t.radius.md }]}
                testID={`image-thumb-${i}`}
              >
                <Preview img={img} />
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: t.colors.mediaScrim,
                      borderRadius: t.radius.pill,
                    },
                  ]}
                >
                  <JText variant="micro" tone="onMedia">
                    {i + 1}
                  </JText>
                </View>
                {img.text ? (
                  <View
                    style={[
                      styles.wordsBar,
                      { backgroundColor: t.colors.mediaScrim },
                    ]}
                  >
                    <JText variant="micro" tone="onMedia" numberOfLines={1}>
                      {img.text}
                    </JText>
                  </View>
                ) : null}
                <Progress img={img} />
              </PressableScale>
            );
          })}
          {room > 0 ? (
            <Pressable
              onPress={onAdd}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel="Add images"
              style={({ pressed }) => [
                styles.thumb,
                styles.add,
                {
                  borderRadius: t.radius.md,
                  borderColor: t.colors.border,
                  backgroundColor: pressed
                    ? t.colors.cardPressed
                    : "transparent",
                },
              ]}
            >
              <Ionicons
                name="add"
                size={t.iconSize.lg}
                color={t.colors.accentText}
              />
            </Pressable>
          ) : null}
        </ScrollView>
      )}

      {failed.length ? (
        <View style={styles.row}>
          <JText variant="small" tone="danger" style={styles.flex}>
            {failed.length === 1 ||
            failed.every((f) => f.error === failed[0].error)
              ? `${failed.length > 1 ? `${failed.length} images: ` : ""}Upload failed · ${failed[0].error ?? "try again"}`
              : `${failed.length} images didn't upload`}
          </JText>
          {again.length ? (
            <Button
              title="Try again"
              variant="ghost"
              size="sm"
              accessibilityLabel="Retry upload"
              onPress={() => again.forEach((i) => pics.retry(i.key))}
            />
          ) : null}
        </View>
      ) : waiting && waitingFor ? (
        <JText variant="small" tone="tertiary" style={styles.note}>
          {waitingFor}
        </JText>
      ) : null}

      {images.length === 1 ? (
        <View style={styles.row}>
          {words ? (
            <JText
              variant="small"
              tone={images[0].text ? "secondary" : "tertiary"}
              numberOfLines={2}
              style={styles.flex}
            >
              {images[0].text ? `Alt: ${images[0].text}` : "No alt text"}
            </JText>
          ) : (
            <View style={styles.flex} />
          )}
          {words ? (
            <Button
              title={images[0].text ? "Edit alt text" : "Add alt text"}
              variant="ghost"
              size="sm"
              onPress={() => setWordsFor(images[0].key)}
              testID="image-alt-button"
            />
          ) : null}
          {room > 0 ? (
            <Button
              title="Add more"
              icon="add"
              variant="ghost"
              size="sm"
              disabled={disabled}
              accessibilityLabel="Add images"
              onPress={onAdd}
            />
          ) : null}
        </View>
      ) : (
        <JText
          variant="small"
          tone={images.length > max ? "danger" : "tertiary"}
          style={styles.note}
        >
          {images.length > max
            ? `Too many: ${max} at most here.`
            : `Up to ${max} images.`}{" "}
          Tap one to{" "}
          {words === "caption" ? "caption, " : words ? "describe, " : ""}
          move or remove it.
        </JText>
      )}

      <ActionSheet
        visible={!!menuImage}
        title={menuImage ? spoken(menuImage, menuIndex) : undefined}
        items={menuImage ? actionsFor(menuImage, menuIndex) : []}
        onClose={() => setMenuFor(null)}
      />
      <AltTextSheet
        visible={!!describing}
        purpose={words === "caption" ? "caption" : "alt"}
        imageUri={describing ? previewUri(describing) : undefined}
        initial={describing?.text ?? ""}
        onSave={(text) => wordsFor && pics.describe(wordsFor, text)}
        onClose={() => setWordsFor(null)}
      />
    </View>
  );
}

/** One picture, large, in its own shape (within reason). */
function OnePicture({
  img,
  label,
  onRemove,
}: {
  img: ComposeImage;
  label: string;
  onRemove: () => void;
}) {
  const t = useTheme();
  const { width, height } = img.file ?? {};
  const shape = Math.min(
    1.9,
    Math.max(0.5, width && height ? width / height : 1.4),
  );
  return (
    <View
      style={[
        styles.one,
        {
          aspectRatio: shape,
          // The width that goes with the most height: a tall picture is
          // narrower, not cropped.
          maxWidth: ONE_MAX_HEIGHT * shape,
          borderRadius: t.radius.md,
        },
      ]}
      testID="image-preview"
    >
      <Preview img={img} label={label} />
      <Progress img={img}>
        {img.status === "uploading" ? (
          <>
            <JText
              variant="label"
              tone="onMedia"
              style={{ marginTop: t.spacing.xs }}
            >
              Uploading…
            </JText>
            <Button
              title="Cancel"
              variant="secondary"
              size="sm"
              accessibilityLabel="Cancel upload"
              onPress={onRemove}
              style={{ marginTop: t.spacing.sm }}
            />
          </>
        ) : null}
      </Progress>
      <IconButton
        icon="close"
        label="Remove image"
        size="sm"
        tone="onMedia"
        backdrop
        onPress={onRemove}
        style={styles.remove}
      />
    </View>
  );
}

/** A scrim over a picture that isn't up yet, with what it's doing. */
function Progress({
  img,
  children,
}: {
  img: ComposeImage;
  children?: React.ReactNode;
}) {
  const t = useTheme();
  if (img.status === "done") return null;
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        styles.centered,
        { backgroundColor: t.colors.mediaScrim },
      ]}
    >
      {img.status === "uploading" ? (
        <ActivityIndicator color={t.colors.onMedia} />
      ) : (
        <Ionicons
          name={img.status === "failed" ? "alert-circle" : "time-outline"}
          size={t.iconSize.lg}
          color={t.colors.onMedia}
        />
      )}
      {children}
    </View>
  );
}

/**
 * Where to show a picture from. Reddit's uploaded copy can't be read back
 * until it's posted, so without the picked file there's nothing to show.
 */
function previewUri(img: ComposeImage, fileGone = false): string | undefined {
  if (img.file && !fileGone) return img.file.uri;
  return img.upload?.source === "reddit" ? undefined : img.upload?.url;
}

function Preview({ img, label }: { img: ComposeImage; label?: string }) {
  const t = useTheme();
  // A draft can outlive the picker's copy, which sits in the app's cache.
  const [fileGone, setFileGone] = useState(false);
  const uri = previewUri(img, fileGone);
  const a11y = label
    ? ({
        // expo-image is invisible to VoiceOver without `accessible` (A36).
        accessible: true,
        accessibilityRole: "image",
        accessibilityLabel: label,
      } as const)
    : { accessible: false };
  return uri ? (
    <Image
      source={{ uri }}
      onError={() => setFileGone(true)}
      style={styles.fill}
      contentFit="cover"
      {...a11y}
    />
  ) : (
    <View
      {...a11y}
      style={[
        styles.fill,
        styles.centered,
        { backgroundColor: t.colors.bgElevated },
      ]}
    >
      <Ionicons
        name="image-outline"
        size={t.iconSize.lg}
        color={t.colors.textTertiary}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  empty: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 120,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
  },
  one: {
    width: "100%",
    maxHeight: ONE_MAX_HEIGHT,
    alignSelf: "center",
    overflow: "hidden",
  },
  thumb: { width: THUMB, height: THUMB, overflow: "hidden" },
  add: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: "dashed",
  },
  fill: { width: "100%", height: "100%" },
  centered: { alignItems: "center", justifyContent: "center" },
  badge: {
    position: "absolute",
    top: 6,
    left: 6,
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: "center",
  },
  wordsBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  remove: { position: "absolute", top: 0, right: 0 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 44 },
  note: { marginTop: 6 },
  flex: { flex: 1 },
});

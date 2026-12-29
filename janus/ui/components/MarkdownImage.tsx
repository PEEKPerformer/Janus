import React, { useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Image as ExpoImage } from "expo-image";
import { isPictrsUrl, pictrsSized } from "../../core/mediaRenditions";
import { radius, useTheme } from "../theme";
import { openExternal, openLink } from "../links";
import { openImageViewer } from "../imageViewer";
import { peekImageAspect, rememberImageAspect } from "../imageAspectCache";
import { aspectFromUrl, isAnimatedImage, widthFromUrl } from "../imageUrls";
import { useReduceMotion } from "../motion";
import { Icon } from "./Icon";
import { showLinkMenu } from "./LinkMenu";

/** Inline pictures are never taller than this share of the window. */
const MAX_WINDOW_SHARE = 0.55;
/** A reaction GIF is part of the conversation, not a page of its own. */
const GIF_MAX_HEIGHT = 220;
/** Drawn no wider than they are; below this an upscale is just a blur. */
const SMALL_PX = 240;
/** Wide enough for a phone at 3x; the viewer loads the original. */
const INLINE_PX = 1080;

/**
 * How wide the pictures under SMALL_PX turned out to be, by address. Their
 * shape alone (imageAspectCache) would lay them out full width again, and
 * the thread would jump as each one shrank back. The oldest goes first.
 */
const smallWidths = new Map<string, number>();
const SMALL_WIDTHS_CAP = 500;

function rememberSmallWidth(uri: string, width: number): void {
  smallWidths.delete(uri);
  smallWidths.set(uri, width);
  if (smallWidths.size > SMALL_WIDTHS_CAP)
    smallWidths.delete(smallWidths.keys().next().value as string);
}

/** The drawn width of a picture known to be small, before it has loaded. */
function peekSmallWidth(uri: string): number | undefined {
  const width = smallWidths.get(uri) ?? widthFromUrl(uri);
  return width && width < SMALL_PX ? width : undefined;
}

/**
 * A picture in a post's or comment's text: capped in height, laid out at its
 * own size (remembered, so scrolling back doesn't jump), and opened in the
 * image viewer by a tap. A still has a header that names it and folds it
 * away. A GIF is just the GIF, and holds still under Reduce Motion.
 *
 * `href`: the picture is itself a link, and a tap follows that instead.
 */
export function MarkdownImage({
  uri,
  alt,
  href,
}: {
  uri: string;
  alt: string;
  href?: string;
}) {
  const t = useTheme();
  const window = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const [collapsed, setCollapsed] = useState(false);
  const [ratio, setRatio] = useState(
    () => peekImageAspect(uri) ?? aspectFromUrl(uri),
  );
  const [smallWidth, setSmallWidth] = useState(() => peekSmallWidth(uri));
  const gif = isAnimatedImage(uri) || /^gif$/i.test(alt.trim());
  // pictrs resizes on request (a still only: a resized GIF stops moving).
  const [source, setSource] = useState<string | null>(() =>
    !gif && isPictrsUrl(uri) ? pictrsSized(uri, INLINE_PX) : uri,
  );
  const named = /^gif$/i.test(alt.trim()) ? "" : alt.trim();
  const label = named || (gif ? "GIF" : "Image");

  if (!source)
    return (
      <Pressable
        onPress={() => void openExternal(href ?? uri)}
        onLongPress={() => showLinkMenu(href ?? uri)}
        accessibilityRole="link"
        accessibilityLabel={`${label} didn't load. Open in browser`}
        style={[
          styles.failed,
          {
            minHeight: t.hit,
            marginVertical: t.spacing.sm,
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
          },
        ]}
      >
        <Icon
          name="image-outline"
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
        />
        <Text
          style={[
            t.type.small,
            styles.label,
            { color: t.colors.textSecondary },
          ]}
        >
          {`${label} didn't load. `}
          <Text style={{ color: t.colors.accentText }}>Open in browser</Text>
        </Text>
      </Pressable>
    );

  const shape = Math.min(Math.max(ratio ?? 1.6, 0.45), 6);
  const maxHeight = gif
    ? GIF_MAX_HEIGHT
    : Math.max(240, window.height * MAX_WINDOW_SHARE);
  const maxWidth = Math.min(maxHeight * shape, smallWidth ?? Infinity);
  const picture = (
    <Pressable
      onPress={() =>
        href
          ? void openLink(href)
          : openImageViewer([uri], 0, [source], named ? [named] : undefined)
      }
      onLongPress={() => showLinkMenu(href ?? uri)}
      accessibilityRole={href ? "link" : "imagebutton"}
      accessibilityLabel={href ? `Open link: ${label}` : `Open image: ${label}`}
      style={{ width: "100%", maxWidth }}
    >
      <ExpoImage
        source={{ uri: source }}
        style={{
          width: "100%",
          aspectRatio: shape,
          borderRadius: gif ? t.radius.sm : 0,
          borderBottomLeftRadius: t.radius.sm,
          borderBottomRightRadius: t.radius.sm,
          backgroundColor: t.colors.skeleton,
        }}
        contentFit="contain"
        transition={120}
        autoplay={!reduceMotion}
        onLoad={(e) => {
          const { width, height } = e.source ?? {};
          if (!width || !height) return;
          rememberImageAspect(uri, width, height);
          setRatio(width / height);
          if (width < SMALL_PX) rememberSmallWidth(uri, width);
          setSmallWidth(width < SMALL_PX ? width : undefined);
        }}
        onError={() => setSource(source === uri ? null : uri)}
      />
    </Pressable>
  );
  if (gif)
    return <View style={{ marginVertical: t.spacing.xs }}>{picture}</View>;

  return (
    <View style={{ marginVertical: t.spacing.sm }}>
      <Pressable
        onPress={() => setCollapsed((c) => !c)}
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={
          collapsed ? `Show image: ${label}` : `Hide image: ${label}`
        }
        style={[
          styles.header,
          {
            // As wide as the picture under it, but always wide enough to read.
            maxWidth: Math.max(maxWidth, SMALL_PX),
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
          },
        ]}
      >
        <Icon
          name="image-outline"
          size={t.iconSize.xs}
          color={t.colors.textTertiary}
        />
        <Text
          style={[
            t.type.small,
            styles.label,
            { color: t.colors.textSecondary },
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Icon
          name={collapsed ? "chevron-down" : "chevron-up"}
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
        />
      </Pressable>
      {collapsed ? null : picture}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.sm,
    borderTopRightRadius: radius.sm,
  },
  label: { flex: 1, marginLeft: 6 },
  failed: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
  },
});

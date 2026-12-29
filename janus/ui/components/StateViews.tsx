/**
 * Loading / error / empty states, shared by every list screen.
 *
 * API:
 *   <LoadingView label? />
 *   <ErrorView error onRetry? sourceLabel? />          // human copy per JanusError code; "Try again" Button
 *   <EmptyView title detail? icon? action?={{ label, onPress }} />
 *   <ListSkeleton variant?="post"|"row"|"grid" count? />
 *
 * VoiceOver: ErrorView announces "title. detail" when it appears (iOS ignores
 * the alert role); Error/Empty titles are headers; their glyphs are decorative.
 *        post = PostCard-shaped cards (feeds)          — label "Loading posts"
 *        row  = avatar + two lines (inbox, messages, lists) — label "Loading"
 *        grid = 2-column masonry blocks (gallery)      — label "Loading media"
 *   <SkeletonFeed count? />                            // legacy alias of ListSkeleton variant="post"
 *
 * The skeleton pulse is static when iOS Reduce Motion is on.
 */
import React, { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Animated,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../theme";
import { useAnnounce } from "../a11y";
import { Icon } from "./Icon";
import { useReduceMotion } from "../motion";
import { JanusError, NetworkError } from "../../core/errors";
import { openExternal } from "../links";
import { Button } from "./Button";

export function LoadingView({ label }: { label?: string }) {
  const t = useTheme();
  return (
    <View
      style={styles.center}
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? "Loading"}
    >
      <ActivityIndicator color={t.colors.accentText} />
      {label ? (
        <Text
          style={[
            t.type.meta,
            { color: t.colors.textSecondary, marginTop: t.spacing.md },
          ]}
        >
          {label}
        </Text>
      ) : null}
    </View>
  );
}

/** A server that answers badly, or too late, isn't a connection to check. */
function networkCopy(
  error: JanusError,
  sourceLabel?: string,
): { title: string; detail: string } {
  const who = sourceLabel ?? "The server";
  const status = error instanceof NetworkError ? (error.status ?? 0) : 0;
  if (status >= 500)
    return {
      title: "Server trouble",
      detail: `${who} is having trouble (error ${status}). Try again in a moment.`,
    };
  if (/timed? ?out/i.test(error.message))
    return {
      title: "No answer",
      detail: `${who} took too long to answer. Try again in a moment.`,
    };
  return {
    title: "Connection problem",
    detail: `Couldn't reach ${sourceLabel ?? "the server"}. Check your connection and retry.`,
  };
}

function humanError(
  error: Error,
  sourceLabel?: string,
): { title: string; detail: string } {
  if (error instanceof JanusError) {
    if (error.advice) return error.advice;
    switch (error.code) {
      case "NOT_AUTHENTICATED":
        return {
          title: "Sign in required",
          detail: "Log in to an account to do that.",
        };
      case "RATE_LIMITED":
        return {
          title: "Slow down",
          detail: "Requests are being rate-limited. Try again shortly.",
        };
      case "GATED_CONTENT":
        return {
          title: "Gated content",
          detail: "This community needs to be accepted before viewing.",
        };
      case "NOT_FOUND":
        return { title: "Not found", detail: "We couldn't find that." };
      case "FORBIDDEN":
        return {
          title: "Access blocked",
          detail: `${sourceLabel ?? "This source"} refused the request. Try again in a moment.`,
        };
      case "SESSION_SWITCH":
        return {
          title: "Switching accounts",
          detail: "Janus was changing Reddit accounts. Try again.",
        };
      case "NETWORK":
        return networkCopy(error, sourceLabel);
      default:
        return { title: "Something went wrong", detail: error.message };
    }
  }
  return {
    title: "Something went wrong",
    detail: error.message || "Unexpected error.",
  };
}

export function ErrorView({
  error,
  onRetry,
  sourceLabel,
  title: titleOverride,
  detail: detailOverride,
  action,
}: {
  error: Error;
  onRetry?: () => void;
  sourceLabel?: string;
  /** Replace the copy derived from `error` (e.g. a per-source breakdown). */
  title?: string;
  detail?: string;
  /** A secondary action under Retry (e.g. "Sign in to Reddit"). */
  action?: { label: string; onPress: () => void };
}) {
  const t = useTheme();
  const human = humanError(error, sourceLabel);
  const title = titleOverride ?? human.title;
  const detail = detailOverride ?? human.detail;
  const link = error instanceof JanusError ? error.advice?.link : undefined;
  const second =
    action ??
    (link && { label: link.label, onPress: () => void openExternal(link.url) });
  useAnnounce(`${title}. ${detail}`);
  return (
    <View style={styles.center} accessibilityRole="alert" testID="error-view">
      <Icon
        name="cloud-offline-outline"
        size={40}
        color={t.colors.textTertiary}
      />
      <Text
        accessibilityRole="header"
        style={[
          t.type.title,
          {
            color: t.colors.text,
            marginTop: t.spacing.md,
            textAlign: "center",
          },
        ]}
      >
        {title}
      </Text>
      <Text
        style={[
          t.type.body,
          {
            color: t.colors.textSecondary,
            marginTop: t.spacing.xs,
            textAlign: "center",
            maxWidth: 300,
          },
        ]}
      >
        {detail}
      </Text>
      {onRetry ? (
        <Button
          title="Try again"
          icon="refresh"
          accessibilityLabel="Retry"
          onPress={onRetry}
          style={{ marginTop: t.spacing.xl }}
        />
      ) : null}
      {second ? (
        <Button
          title={second.label}
          variant="ghost"
          onPress={second.onPress}
          style={{ marginTop: onRetry ? t.spacing.sm : t.spacing.xl }}
        />
      ) : null}
    </View>
  );
}

export function EmptyView({
  title,
  detail,
  icon = "documents-outline",
  action,
}: {
  title: string;
  detail?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  /** Optional call to action ("Show as list", "Edit filters"). */
  action?: { label: string; onPress: () => void };
}) {
  const t = useTheme();
  return (
    <View style={styles.center}>
      <Icon name={icon} size={40} color={t.colors.textTertiary} />
      <Text
        accessibilityRole="header"
        style={[
          t.type.title,
          {
            color: t.colors.text,
            marginTop: t.spacing.md,
            textAlign: "center",
          },
        ]}
      >
        {title}
      </Text>
      {detail ? (
        <Text
          style={[
            t.type.body,
            {
              color: t.colors.textSecondary,
              marginTop: t.spacing.xs,
              textAlign: "center",
              maxWidth: 300,
            },
          ]}
        >
          {detail}
        </Text>
      ) : null}
      {action ? (
        <Button
          title={action.label}
          variant="secondary"
          onPress={action.onPress}
          style={{ marginTop: t.spacing.xl }}
        />
      ) : null}
    </View>
  );
}

/** Opacity pulse shared by every skeleton block; static under Reduce Motion. */
function usePulse(): Animated.Value | number {
  const reduced = useReduceMotion();
  const pulse = useRef(new Animated.Value(0.5)).current;
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.5,
          duration: 700,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);
  return reduced ? 0.7 : pulse;
}

function Block({
  w,
  h,
  mt = 0,
  ml = 0,
  br = 4,
  opacity,
}: {
  w: DimensionValue;
  h: number;
  mt?: number;
  ml?: number;
  br?: number;
  opacity: Animated.Value | number;
}) {
  const t = useTheme();
  return (
    <Animated.View
      style={{
        width: w,
        height: h,
        marginTop: mt,
        marginLeft: ml,
        borderRadius: br,
        backgroundColor: t.colors.skeleton,
        opacity,
      }}
    />
  );
}

function PostSkeleton({ opacity }: { opacity: Animated.Value | number }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.skelCard,
        {
          backgroundColor: t.colors.card,
          borderColor: t.colors.border,
          borderRadius: t.radius.lg,
          marginHorizontal: t.spacing.md,
          marginVertical: t.spacing.xs,
          padding: t.spacing.lg,
        },
      ]}
    >
      <View style={styles.rowCenter}>
        <Block w={16} h={16} br={8} opacity={opacity} />
        <Block w={120} h={11} ml={t.spacing.sm} opacity={opacity} />
      </View>
      <Block w="86%" h={15} mt={t.spacing.md} opacity={opacity} />
      <Block w="55%" h={15} mt={t.spacing.sm} opacity={opacity} />
      <Block
        w="100%"
        h={150}
        mt={t.spacing.md}
        br={t.radius.md}
        opacity={opacity}
      />
      <View style={[styles.rowCenter, { marginTop: t.spacing.md }]}>
        <Block w={40} h={11} opacity={opacity} />
        <Block w={40} h={11} ml={t.spacing.lg} opacity={opacity} />
      </View>
    </View>
  );
}

function RowSkeleton({ opacity }: { opacity: Animated.Value | number }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.rowCenter,
        {
          paddingHorizontal: t.spacing.lg,
          paddingVertical: t.spacing.md,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: t.colors.border,
        },
      ]}
    >
      <Block w={36} h={36} br={18} opacity={opacity} />
      <View style={[styles.flex, { marginLeft: t.spacing.md }]}>
        <Block w="45%" h={12} opacity={opacity} />
        <Block w="80%" h={12} mt={t.spacing.sm} opacity={opacity} />
      </View>
    </View>
  );
}

// Varied heights so the grid reads as masonry, not a table.
const GRID_HEIGHTS = [180, 130, 150, 210, 120, 170, 200, 140];

function GridSkeleton({
  count,
  opacity,
}: {
  count: number;
  opacity: Animated.Value | number;
}) {
  const t = useTheme();
  const gutter = t.spacing.xs;
  const cols: number[][] = [[], []];
  for (let i = 0; i < count; i++) cols[i % 2].push(i);
  return (
    <View style={[styles.gridRow, { padding: gutter / 2 }]}>
      {cols.map((col, ci) => (
        <View key={ci} style={[styles.flex, { paddingHorizontal: gutter / 2 }]}>
          {col.map((i) => (
            <Block
              key={i}
              w="100%"
              h={GRID_HEIGHTS[i % GRID_HEIGHTS.length]}
              mt={gutter}
              br={t.radius.sm}
              opacity={opacity}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

export type SkeletonVariant = "post" | "row" | "grid";

const SKELETON_LABEL: Record<SkeletonVariant, string> = {
  post: "Loading posts",
  row: "Loading",
  grid: "Loading media",
};

/** Placeholder list shaped like the content that's loading. */
export function ListSkeleton({
  variant = "post",
  count,
}: {
  variant?: SkeletonVariant;
  count?: number;
}) {
  const opacity = usePulse();
  const n = count ?? (variant === "row" ? 10 : variant === "grid" ? 8 : 6);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={SKELETON_LABEL[variant]}
      testID={`skeleton-${variant}`}
    >
      {variant === "grid" ? (
        <GridSkeleton count={n} opacity={opacity} />
      ) : (
        Array.from({ length: n }).map((_, i) =>
          variant === "row" ? (
            <RowSkeleton key={i} opacity={opacity} />
          ) : (
            <PostSkeleton key={i} opacity={opacity} />
          ),
        )
      )}
    </View>
  );
}

/** Shimmer placeholders matching PostCard geometry (alias of ListSkeleton "post"). */
export function SkeletonFeed({ count = 6 }: { count?: number }) {
  return <ListSkeleton variant="post" count={count} />;
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  skelCard: { borderWidth: StyleSheet.hairlineWidth },
  rowCenter: { flexDirection: "row", alignItems: "center" },
  flex: { flex: 1 },
  gridRow: { flexDirection: "row" },
});

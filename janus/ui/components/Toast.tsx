/**
 * Toast — transient confirmation at the bottom of the screen ("Link copied",
 * "Muted r/foo · Undo"). One at a time: a new toast replaces the current one.
 * `<ToastProvider>` is mounted once in JanusApp; anything can call the
 * module-level `showToast` (no hook / context needed — same pattern as
 * links.setLinkPreferences). Without a mounted provider (unit tests) it's a
 * silent no-op.
 *
 * API:
 *   showToast({
 *     message: string,
 *     action?: { label: string; onPress: () => void },   // e.g. Undo
 *     haptic?: Haptic,          // played on show (global Haptics setting gates it)
 *     durationMs?: number,      // default DURATION.toast (3s), DURATION.toastWithAction (5s) with an action
 *     icon?: IoniconName,       // leading glyph
 *     tone?: "default"|"success"|"warning"|"danger",   // tints the icon
 *   })
 *   hideToast()                 // dismiss early
 *   <ToastProvider>{app}</ToastProvider>   // already mounted in JanusApp — don't add another
 *
 * Example:
 *   showToast({ message: `Muted ${handle}`, haptic: "warning",
 *               action: { label: "Undo", onPress: () => unmute(id) } });
 *
 * VoiceOver: the message is announced on show; the toast is non-modal and the
 * action button is focusable while it's up. Note native-stack modals (Compose,
 * Reel) and RN <Modal>s present above the root, so a toast fired while one is
 * open shows after it closes — fire toasts after dismissal (ActionSheet item
 * actions already run post-dismiss).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, View } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { useTheme } from "../theme";
import { DURATION, SPRING } from "../motion";
import { playHaptic, type Haptic } from "../haptics";

export interface ToastOptions {
  message: string;
  action?: { label: string; onPress: () => void };
  haptic?: Haptic;
  durationMs?: number;
  icon?: IoniconName;
  tone?: "default" | "success" | "warning" | "danger";
}

type Shown = ToastOptions & { id: number };

let showImpl: ((o: ToastOptions) => void) | null = null;
let hideImpl: (() => void) | null = null;

/** Show a toast (replacing any current one). No-op without a ToastProvider. */
export function showToast(options: ToastOptions): void {
  showImpl?.(options);
}

/** Dismiss the current toast early. */
export function hideToast(): void {
  hideImpl?.();
}

// How far the toast travels in from below.
const RISE = 24;

function ToastHost() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<Shown | null>(null);
  const progress = useSharedValue(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const currentId = useRef<number | null>(null);

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const finishHide = useCallback((id: number) => {
    // A newer toast may have replaced this one mid-fade; keep that one.
    if (currentId.current === id) {
      currentId.current = null;
      setToast(null);
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    const id = currentId.current;
    if (id == null) return;
    progress.value = withTiming(0, { duration: DURATION.fade }, (done) => {
      if (done) runOnJS(finishHide)(id);
    });
  }, [progress, finishHide]);

  const show = useCallback(
    (o: ToastOptions) => {
      clearTimer();
      const id = ++seq.current;
      currentId.current = id;
      setToast({ ...o, id });
      progress.value = withSpring(1, SPRING.snappy);
      if (o.haptic) playHaptic(o.haptic);
      AccessibilityInfo.announceForAccessibility?.(
        o.action ? `${o.message}. ${o.action.label} available.` : o.message,
      );
      const ms =
        o.durationMs ?? (o.action ? DURATION.toastWithAction : DURATION.toast);
      timer.current = setTimeout(hide, ms);
    },
    [progress, hide],
  );

  // Register once; route through a ref so the module-level entry points
  // always reach the latest closures without re-registering (re-registering
  // would also cancel a pending auto-hide).
  const api = useRef({ show, hide });
  api.current = { show, hide };
  useEffect(() => {
    const s = (o: ToastOptions) => api.current.show(o);
    const h = () => api.current.hide();
    showImpl = s;
    hideImpl = h;
    return () => {
      if (showImpl === s) showImpl = null;
      if (hideImpl === h) hideImpl = null;
      clearTimer();
    };
  }, []);

  const animStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * RISE }],
  }));

  if (!toast) return null;
  const c = t.colors;
  const iconColor =
    toast.tone === "success"
      ? c.success
      : toast.tone === "warning"
        ? c.warning
        : toast.tone === "danger"
          ? c.danger
          : c.textSecondary;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.layer, { bottom: insets.bottom + t.spacing.lg }]}
    >
      <Animated.View
        testID="toast"
        accessibilityLiveRegion="polite"
        style={[
          styles.toast,
          {
            backgroundColor: c.bgElevated,
            borderColor: c.border,
            borderRadius: t.radius.lg,
            marginHorizontal: t.spacing.lg,
            paddingLeft: t.spacing.lg,
            paddingRight: toast.action ? t.spacing.xs : t.spacing.lg,
            minHeight: t.hit + 4,
          },
          animStyle,
        ]}
      >
        {toast.icon ? (
          <Ionicons
            name={toast.icon}
            size={t.iconSize.md}
            color={iconColor}
            style={{ marginRight: t.spacing.sm }}
          />
        ) : null}
        <JText
          variant="meta"
          numberOfLines={2}
          style={[styles.message, { paddingVertical: t.spacing.sm }]}
        >
          {toast.message}
        </JText>
        {toast.action ? (
          <Pressable
            onPress={() => {
              const act = toast.action;
              hide();
              act?.onPress();
            }}
            accessibilityRole="button"
            accessibilityLabel={toast.action.label}
            style={({ pressed }) => [
              styles.action,
              {
                minHeight: t.hit,
                paddingHorizontal: t.spacing.md,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <JText variant="label" tone="accent">
              {toast.action.label}
            </JText>
          </Pressable>
        ) : null}
      </Animated.View>
    </View>
  );
}

/** Mount once near the app root (JanusApp does). Renders children + the toast layer. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <ToastHost />
    </>
  );
}

const styles = StyleSheet.create({
  layer: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  message: { flex: 1 },
  action: { alignItems: "center", justifyContent: "center" },
});

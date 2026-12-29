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
 *     secondaryAction?: { label: string; onPress: () => void }, // e.g. Review (shown before action)
 *     haptic?: Haptic,          // played on show (global Haptics setting gates it)
 *     durationMs?: number,      // default DURATION.toast (3s), DURATION.toastWithAction (5s) with an action
 *     icon?: IoniconName,       // leading glyph
 *     tone?: "default"|"success"|"warning"|"danger",   // tints the icon
 *   })
 *   hideToast()                 // dismiss early
 *   hideToast(options)          // …only if it's still the one shown with them
 *   <ToastProvider>{app}</ToastProvider>   // already mounted in JanusApp — don't add another
 *   <ToastHost />               // a local layer inside a native modal (see below)
 *   <View onLayout={useToastsAbove(focused)}>   // a bar toasts mustn't cover (a message box)
 *
 * Example:
 *   showToast({ message: `Muted ${handle}`, haptic: "warning",
 *               action: { label: "Undo", onPress: () => unmute(id) } });
 *
 * It sits above the keyboard while that's up (and above the message box on it,
 * if the screen has one), and a drag or a flick down puts it away (holding it
 * keeps it).
 *
 * VoiceOver: the message is announced on show (queued, so a toast fired as a
 * sheet closes isn't cut off); the toast is non-modal and the action button is
 * focusable while it's up. With VoiceOver running, a toast with an action
 * stays at least 10 s so the action can be reached, and the magic tap
 * (two-finger double-tap) runs the action. Native-stack modals (Compose,
 * Reel) and RN <Modal>s present above the root, so the root layer is hidden
 * while one is open. A screen that toasts while presented mounts its own
 * `<ToastHost />` (the Reel does): hosts stack, `showToast` always reaches the
 * most recently mounted one, and unmounting it hands back to the one below.
 * Otherwise fire toasts after dismissal (ActionSheet item actions already run
 * post-dismiss).
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Pressable, StyleSheet, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { JText } from "./JText";
import { Icon } from "./Icon";
import type { IoniconName } from "./IconButton";
import { useTheme } from "../theme";
import { SHADOW_COLOR } from "../mediaColors";
import { DURATION, SPRING, rubberBand } from "../motion";
import { playHaptic, type Haptic } from "../haptics";
import { announce, isScreenReaderOn } from "../a11y";
import { useKeyboardOffset } from "../useKeyboardHeight";

/** Minimum on-screen time for an actionable toast while VoiceOver runs. */
export const SCREEN_READER_ACTION_MS = 10000;

export interface ToastOptions {
  message: string;
  action?: { label: string; onPress: () => void };
  /** A second, quieter button before `action` ("Undo · Review"). The magic
   * tap still runs the primary `action`. */
  secondaryAction?: { label: string; onPress: () => void };
  haptic?: Haptic;
  durationMs?: number;
  icon?: IoniconName;
  tone?: "default" | "success" | "warning" | "danger";
}

type Shown = ToastOptions & { id: number };

interface HostApi {
  show: (o: ToastOptions) => void;
  hide: (only?: ToastOptions) => boolean;
}

/** Mounted hosts, oldest first; the last one is on top and gets every toast. */
const hosts: HostApi[] = [];
const topHost = (): HostApi | undefined => hosts[hosts.length - 1];

/** Show a toast (replacing any current one). No-op without a ToastProvider. */
export function showToast(options: ToastOptions): void {
  topHost()?.show(options);
}

/**
 * Dismiss the current toast early. Given the options one was shown with, only
 * that one, if it's still up: a "working on it" toast can then take itself
 * down without taking a newer one with it. Returns whether there was one.
 */
export function hideToast(only?: ToastOptions): boolean {
  // It may be under a modal's host that mounted since.
  if (only) return hosts.some((h) => h.hide(only));
  return topHost()?.hide() ?? false;
}

/** The bar along the bottom of the screen in front, if it has one. */
let bar: { height: number } | null = null;
const barWatchers = new Set<() => void>();
const barHeight = () => bar?.height ?? 0;
const watchBar = (changed: () => void) => {
  barWatchers.add(changed);
  return () => void barWatchers.delete(changed);
};
function setBar(next: typeof bar) {
  bar = next;
  barWatchers.forEach((changed) => changed());
}

/**
 * For a screen with a bar of its own along the bottom that rides the keyboard:
 * a toast there would cover what you're typing and the Send button. Give the
 * bar the `onLayout` this returns, and toasts sit above it while `on`: while
 * the screen is in front.
 */
export function useToastsAbove(on: boolean): (e: LayoutChangeEvent) => void {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!on || !height) return;
    const own = { height };
    setBar(own);
    return () => {
      // The next screen's may be up by now.
      if (bar === own) setBar(null);
    };
  }, [on, height]);
  return useCallback((e) => setHeight(e.nativeEvent.layout.height), []);
}

// How far the toast travels in from below.
const RISE = 24;
// Where one that takes over from another starts from: a dip, so the same
// words twice still look like two toasts.
const TAKEOVER = 0.5;
// Dragged down this far, or flicked faster than this, it goes.
const DISMISS_DY = 20;
const DISMISS_VY = 400;

/**
 * One toast layer. `ToastProvider` mounts the app's; a native modal screen
 * mounts its own so its toasts aren't hidden underneath it. Only the most
 * recently mounted host receives toasts. `above`: how much of the bottom edge
 * is taken (the app's layer; a modal covers the screen's bar).
 */
export function ToastHost({ above = 0 }: { above?: number }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<Shown | null>(null);
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);
  const keyboard = useKeyboardOffset();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const life = useRef(0);
  const seq = useRef(0);
  const currentId = useRef<number | null>(null);
  const currentOptions = useRef<ToastOptions | null>(null);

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
      if (currentId.current !== null) progress.value = TAKEOVER;
      drag.value = 0;
      const id = ++seq.current;
      currentId.current = id;
      currentOptions.current = o;
      setToast({ ...o, id });
      progress.value = withSpring(1, SPRING.snappy);
      if (o.haptic) playHaptic(o.haptic);
      const actions = [o.action?.label, o.secondaryAction?.label].filter(
        Boolean,
      );
      announce(
        actions.length
          ? `${o.message}. ${actions.join(" and ")} available.`
          : o.message,
      );
      const actionable = !!(o.action || o.secondaryAction);
      let ms =
        o.durationMs ??
        (actionable ? DURATION.toastWithAction : DURATION.toast);
      if (actionable && isScreenReaderOn())
        ms = Math.max(ms, SCREEN_READER_ACTION_MS);
      life.current = ms;
      timer.current = setTimeout(hide, ms);
    },
    [progress, drag, hide],
  );
  const letGo = useCallback(() => {
    clearTimer();
    timer.current = setTimeout(hide, life.current);
  }, [hide]);

  // Register once; route through a ref so the module-level entry points
  // always reach the latest closures without re-registering (re-registering
  // would also cancel a pending auto-hide).
  const api = useRef({ show, hide });
  api.current = { show, hide };
  useEffect(() => {
    const entry: HostApi = {
      show: (o) => api.current.show(o),
      hide: (only) => {
        if (currentId.current == null) return false;
        if (only && currentOptions.current !== only) return false;
        api.current.hide();
        return true;
      },
    };
    hosts.push(entry);
    return () => {
      const i = hosts.indexOf(entry);
      if (i >= 0) hosts.splice(i, 1);
      clearTimer();
    };
  }, []);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .withTestId("toast-drag")
        .activeOffsetY([-8, 8])
        // From the moment it's touched, not once it's dragged: a finger
        // resting on it keeps it up to read.
        .onBegin(() => {
          runOnJS(clearTimer)();
        })
        .onUpdate((e) => {
          const y = e.translationY;
          drag.value = y > 0 ? y : rubberBand(y, RISE);
        })
        .onEnd((e, finished) => {
          if (
            finished &&
            (e.translationY > DISMISS_DY || e.velocityY > DISMISS_VY)
          ) {
            runOnJS(hide)();
            return;
          }
          drag.value = withSpring(0, {
            ...SPRING.snappy,
            velocity: e.velocityY,
          });
        })
        // Also when it was only ever a touch. (On one that's already going,
        // this times a toast that isn't there.)
        .onFinalize(() => {
          runOnJS(letGo)();
        }),
    [drag, hide, letGo],
  );

  const animStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * RISE + drag.value }],
  }));
  // Over the keyboard, not under it: a message that wouldn't send says so
  // while you're still typing.
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.max(0, keyboard.value - insets.bottom) }],
  }));

  if (!toast) return null;
  const c = t.colors;
  const runAction = () => {
    const act = toast.action;
    hide();
    act?.onPress();
  };
  const runSecondary = () => {
    const act = toast.secondaryAction;
    hide();
    act?.onPress();
  };
  const iconColor =
    toast.tone === "success"
      ? c.success
      : toast.tone === "warning"
        ? c.warning
        : toast.tone === "danger"
          ? c.danger
          : c.textSecondary;

  return (
    <Animated.View
      testID="toast-layer"
      pointerEvents="box-none"
      style={[
        styles.layer,
        {
          bottom: above ? above + t.spacing.sm : insets.bottom + t.spacing.lg,
        },
        liftStyle,
      ]}
    >
      <GestureDetector gesture={pan}>
        <Animated.View
          testID="toast"
          accessibilityLiveRegion="polite"
          onMagicTap={toast.action ? runAction : undefined}
          style={[
            styles.toast,
            {
              backgroundColor: c.bgElevated,
              borderColor: c.border,
              borderRadius: t.radius.lg,
              marginHorizontal: t.spacing.lg,
              paddingLeft: t.spacing.lg,
              paddingRight:
                toast.action || toast.secondaryAction
                  ? t.spacing.xs
                  : t.spacing.lg,
              minHeight: t.hit + 4,
            },
            animStyle,
          ]}
        >
          {toast.icon ? (
            <Icon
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
          {toast.secondaryAction ? (
            <Pressable
              onPress={runSecondary}
              accessibilityRole="button"
              accessibilityLabel={toast.secondaryAction.label}
              testID="toast-secondary"
              style={({ pressed }) => [
                styles.action,
                {
                  minHeight: t.hit,
                  paddingHorizontal: t.spacing.sm,
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              <JText variant="label" tone="secondary">
                {toast.secondaryAction.label}
              </JText>
            </Pressable>
          ) : null}
          {toast.action ? (
            <Pressable
              onPress={runAction}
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
      </GestureDetector>
    </Animated.View>
  );
}

/** Mount once near the app root (JanusApp does). Renders children + the toast layer. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const above = useSyncExternalStore(watchBar, barHeight);
  return (
    <>
      {children}
      <ToastHost above={above} />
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
    shadowColor: SHADOW_COLOR,
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  message: { flex: 1 },
  action: { alignItems: "center", justifyContent: "center" },
});

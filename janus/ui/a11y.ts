/**
 * VoiceOver helpers. iOS ignores `accessibilityLiveRegion` and gives
 * `accessibilityRole="alert"` no speech of its own, so status and error text
 * that appears on screen is silent unless we post an announcement. Focus moves
 * likewise need an explicit call.
 *
 * API:
 *   announce(message, { delayMs?, queue? })   // post now (or after delayMs); queued behind current speech
 *   useAnnounce(message, { delayMs?, enabled? })
 *       // announce whenever `message` changes to a new non-empty string
 *       // (null/""/false clears it, so the same error re-announces when it recurs)
 *   useScreenReader(): boolean                // live "VoiceOver is running"
 *   isScreenReaderOn(): boolean               // same, for non-hook code (last known value)
 *   focusOn(refOrInstance, delayMs = 300): () => void   // move VO focus; returns a cancel fn
 *   useFocusWhen(ref, condition, delayMs?)     // focusOn(ref) each time `condition` turns true
 *   visuallyHidden                             // style for text that only VoiceOver reads (e.g. a screen heading)
 *   a11yActionProps(actions, onAction)          // custom actions VoiceOver can actually speak (see below)
 *
 * Example:
 *   useAnnounce(error ? `Couldn't sign in. ${error}` : null);
 *   announce(`${n} results`, { delayMs: 400 });
 *   const ref = useRef<View>(null);
 *   useFocusWhen(ref, focused);
 *   <JText style={visuallyHidden} accessibilityRole="header">Search</JText>
 *
 * Announcements are queued (`queue: true`), so an announcement fired as a
 * sheet closes or a screen changes isn't cut off by VoiceOver reading the new
 * focus. The same message posted twice within DEDUPE_MS is dropped.
 *
 * Custom actions: RN 0.83 Fabric on iOS builds each UIAccessibilityCustomAction
 * from the action's `name` and ignores `label`, so VoiceOver's Actions rotor
 * reads "openCommunity" instead of "Open c/linux". Never spread a raw
 * `accessibilityActions` list; use
 *   <Pressable {...a11yActionProps(
 *       [{ name: "upvote", label: "Upvote" }, { name: "more", label: "More actions" }],
 *       (name) => { if (name === "upvote") vote(); else openMenu(); })} />
 * The native name becomes the label (what VoiceOver speaks); `onAction`
 * receives the internal `name` (an event carrying either is accepted, so tests
 * can fire `{ actionName: "upvote" }`). Standard names (activate, increment,
 * decrement, longpress, magicTap, escape) are listed as custom actions too, so
 * they also get spoken names ("Increase", "More options") unless labelled.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type ViewStyle,
} from "react-native";

const DEDUPE_MS = 800;
let lastMessage = "";
let lastAt = 0;

function post(message: string, queue: boolean): void {
  const now = Date.now();
  if (message === lastMessage && now - lastAt < DEDUPE_MS) return;
  lastMessage = message;
  lastAt = now;
  try {
    const withOptions = AccessibilityInfo.announceForAccessibilityWithOptions;
    if (typeof withOptions === "function") {
      withOptions.call(AccessibilityInfo, message, { queue });
    } else {
      AccessibilityInfo.announceForAccessibility?.(message);
    }
  } catch {
    /* best effort: an announcement must never crash a screen */
  }
}

// Pending delayed announcements / focus moves, so tests can drop them at
// teardown (a timer firing after the environment is gone would throw).
const pending = new Set<ReturnType<typeof setTimeout>>();
function later(fn: () => void, ms: number): () => void {
  const id = setTimeout(() => {
    pending.delete(id);
    fn();
  }, ms);
  pending.add(id);
  return () => {
    clearTimeout(id);
    pending.delete(id);
  };
}

/** Test hook: cancel pending timers, forget the dedupe window and reader state. */
export function __resetA11y(): void {
  for (const id of pending) clearTimeout(id);
  pending.clear();
  lastMessage = "";
  lastAt = 0;
  screenReaderOn = false;
}

/**
 * Speak `message` through VoiceOver. A no-op for empty strings. With
 * `delayMs`, posts later (returns a cancel function either way).
 */
export function announce(
  message: string | null | undefined,
  opts: { delayMs?: number; queue?: boolean } = {},
): () => void {
  const text = (message ?? "").trim();
  if (!text) return () => {};
  const queue = opts.queue ?? true;
  if (!opts.delayMs) {
    post(text, queue);
    return () => {};
  }
  return later(() => post(text, queue), opts.delayMs);
}

/**
 * Announce `message` each time it changes to a new non-empty value. Pass
 * null/""/false while there is nothing to say; the next non-empty value is
 * spoken even if it equals the one before the gap. With `delayMs`, a change
 * that is superseded within the delay is never spoken (a debounce).
 */
export function useAnnounce(
  message: string | null | undefined | false,
  opts: { delayMs?: number; enabled?: boolean } = {},
): void {
  const { delayMs = 0, enabled = true } = opts;
  const prev = useRef<string | null>(null);
  const text = enabled && message ? message.trim() : "";
  useEffect(() => {
    if (!text) {
      prev.current = null;
      return;
    }
    if (prev.current === text) return;
    prev.current = text;
    return announce(text, { delayMs });
  }, [text, delayMs]);
}

// Last known screen-reader state, shared by every hook instance so
// non-React callers (Toast timing) can read it synchronously.
let screenReaderOn = false;
let primed = false;
const readerListeners = new Set<(on: boolean) => void>();

function primeScreenReader(): void {
  if (primed) return;
  primed = true;
  void Promise.resolve(AccessibilityInfo.isScreenReaderEnabled?.())
    .then((v) => setReader(!!v))
    .catch(() => {});
  AccessibilityInfo.addEventListener?.("screenReaderChanged", (v: boolean) =>
    setReader(!!v),
  );
}

function setReader(on: boolean): void {
  if (on === screenReaderOn) return;
  screenReaderOn = on;
  for (const l of readerListeners) l(on);
}

/** Last known VoiceOver state (false until the first native answer). */
export function isScreenReaderOn(): boolean {
  primeScreenReader();
  return screenReaderOn;
}

/** Test hook: set the cached screen-reader state. */
export function __setScreenReader(on: boolean): void {
  primed = true;
  setReader(on);
}

/** Live "VoiceOver is running" flag. */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(screenReaderOn);
  useEffect(() => {
    primeScreenReader();
    setOn(screenReaderOn);
    readerListeners.add(setOn);
    return () => {
      readerListeners.delete(setOn);
    };
  }, []);
  return on;
}

type Focusable =
  | RefObject<unknown>
  | { current: unknown }
  | object
  | null
  | undefined;

function sendFocus(target: unknown): void {
  if (!target) return;
  try {
    // Fabric-aware path: routes the host instance through the renderer.
    if (typeof AccessibilityInfo.sendAccessibilityEvent === "function") {
      AccessibilityInfo.sendAccessibilityEvent(
        target as Parameters<
          typeof AccessibilityInfo.sendAccessibilityEvent
        >[0],
        "focus",
      );
      return;
    }
  } catch {
    /* fall through to the legacy tag path */
  }
  try {
    const node = findNodeHandle(target as Parameters<typeof findNodeHandle>[0]);
    if (node) AccessibilityInfo.setAccessibilityFocus?.(node);
  } catch {
    /* unmounted target: nothing to focus */
  }
}

/**
 * Move VoiceOver focus to a ref's view after `delayMs` (default 300 ms, so a
 * transition or scroll can settle first). Accepts a ref or a host instance.
 * Returns a cancel function, suitable as an effect cleanup.
 */
export function focusOn(target: Focusable, delayMs = 300): () => void {
  const resolve = () =>
    target && typeof target === "object" && "current" in target
      ? (target as { current: unknown }).current
      : target;
  if (delayMs <= 0) {
    sendFocus(resolve());
    return () => {};
  }
  return later(() => sendFocus(resolve()), delayMs);
}

/** Focus `ref` each time `when` turns true (and on mount if already true). */
export function useFocusWhen(
  ref: Focusable,
  when: boolean,
  delayMs = 300,
): void {
  useEffect(() => {
    if (!when) return;
    return focusOn(ref, delayMs);
  }, [ref, when, delayMs]);
}

/**
 * Off-screen but still in the accessibility tree — for a heading or status
 * line that sighted users get from layout alone.
 */
export const visuallyHidden: ViewStyle = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  // No opacity: VoiceOver skips alpha-0 views. A 1pt clipped box is invisible.
  left: 0,
  top: 0,
};

// Fabric lists EVERY entry as a custom action, standard names included (AXe
// shows "longpress", "increment"), so they get spoken names too. The UIKit
// paths (adjustable swipe -> "increment", escape, magic tap) still deliver the
// internal name, which onAccessibilityAction accepts.
const STANDARD_LABELS: Record<string, string> = {
  activate: "Activate",
  increment: "Increase",
  decrement: "Decrease",
  longpress: "More options",
  magicTap: "Magic tap",
  escape: "Dismiss",
};

/**
 * Props for a list of custom actions that VoiceOver speaks by their labels
 * (works around RN Fabric naming them by `name`). `onAction` gets the
 * internal name. Returns empty props for an empty list.
 */
export function a11yActionProps(
  actions: readonly AccessibilityActionInfo[],
  onAction: (name: string) => void,
): {
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
} {
  if (!actions.length) return {};
  // Spoken names must be unique (the native name IS the label): two links
  // both read "Open link: github.com" become "…github.com" and
  // "…github.com 2" instead of the second one silently vanishing.
  const used = new Set<string>();
  const spoken: AccessibilityActionInfo[] = [];
  const byName = new Map<string, string>();
  const internal = new Set<string>();
  for (const a of actions) {
    if (internal.has(a.name)) continue; // the same action listed twice
    internal.add(a.name);
    const base = a.label ?? STANDARD_LABELS[a.name] ?? a.name;
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    used.add(name);
    spoken.push({ name, label: name });
    byName.set(name, a.name);
    if (!byName.has(a.name)) byName.set(a.name, a.name);
  }
  return {
    accessibilityActions: spoken,
    onAccessibilityAction: (e) => {
      const hit = byName.get(e.nativeEvent.actionName);
      if (hit !== undefined) onAction(hit);
    },
  };
}

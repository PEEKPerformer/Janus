/**
 * The Theme setting, told to iOS. React-drawn surfaces read the setting
 * through ThemeProvider; the keyboard, alerts, menus and the share sheet are
 * drawn by iOS in the window's own scheme, so a forced Light or Dark has to
 * be set on the window too ({@link applyAppearance}).
 */
import { useEffect } from "react";
import {
  AppState,
  Appearance as DeviceAppearance,
  useColorScheme,
} from "react-native";

import type { Appearance } from "../app/settingsStore";

type Scheme = "light" | "dark";

/** What this module last forced on the window; null while it follows iOS. */
let forced: Scheme | null = null;
/** The window's scheme when it was let go, until iOS says it's another one. */
let released: Scheme | null = null;

/**
 * Make the window follow the setting. On "system" it only undoes an earlier
 * override: React Native stores the value it's given, so setting
 * "unspecified" on a window that already follows iOS would lose the real
 * scheme for good (no change event comes when nothing changes).
 */
export function applyAppearance(appearance: Appearance): void {
  if (appearance === "system") {
    if (!forced) return;
    released = forced;
    forced = null;
    DeviceAppearance.setColorScheme("unspecified");
    return;
  }
  if (forced === appearance) return;
  forced = appearance;
  DeviceAppearance.setColorScheme(appearance);
}

/**
 * {@link applyAppearance}, kept up: iOS can throw the window away while
 * Janus is in the background, and the one it makes on return
 * (plugins/SceneDelegate.swift) follows iOS until it's told again.
 */
export function useAppliedAppearance(appearance: Appearance): void {
  useEffect(() => {
    applyAppearance(appearance);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && forced) DeviceAppearance.setColorScheme(forced);
    });
    return () => sub.remove();
  }, [appearance]);
}

/**
 * iOS's scheme, for a setting of "system". Just after an override is undone
 * React Native reports "unspecified": the window is then still in the scheme
 * it was forced to, or iOS is about to say otherwise.
 */
export function useSystemScheme(): Scheme {
  const raw = useColorScheme();
  if (raw === "unspecified" && released) return released;
  return raw === "light" ? "light" : "dark";
}

/** Test seam. */
export function __resetAppearance(): void {
  forced = null;
  released = null;
}

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  DEFAULT_SETTINGS,
  coerceSettings,
  dropLegacySettingsBackup,
  migrateSettings,
  readSettingsSync,
  saveSettingsSync,
  type JanusSettings,
} from "../app/settingsStore";
import { setLinkPreferences } from "./links";
import { setHapticsEnabled } from "./haptics";
import { setAnalyticsEnabled } from "../app/analytics";

/**
 * App-wide preferences, read synchronously at boot (MMKV) and persisted on
 * every change. This is the single source of truth both source adapters'
 * screens read from — feed defaults, swipe mapping, NSFW handling, link
 * behaviour — so unification lives here, not duplicated per source.
 *
 * `set` computes the next value from the LATEST settings (a ref, not the
 * render's closure), applies it in memory and writes it straight through —
 * MMKV writes are synchronous, so two quick changes can never land out of
 * order or overwrite each other. Pass a function to derive the patch from the
 * current value (`set((s) => ({ filters: { ...s.filters, … } }))`) when the
 * caller's own `settings` might be stale.
 */
export type SettingsPatch =
  | Partial<JanusSettings>
  | ((current: JanusSettings) => Partial<JanusSettings>);

interface SettingsContextValue {
  settings: JanusSettings;
  set: (patch: SettingsPatch) => void;
  /**
   * False only on the first launch after the MMKV move, while the legacy
   * Keychain blob is read; render with defaults meanwhile.
   */
  ready: boolean;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({
  children,
  initial,
}: {
  children: React.ReactNode;
  /** Test seam: skip the persisted load and start from a known value. */
  initial?: JanusSettings;
}) {
  // Read once, synchronously: null means the one-time migration is pending.
  const [boot] = useState(() => (initial ? null : readSettingsSync()));
  const [settings, setSettings] = useState<JanusSettings>(
    initial ?? boot ?? DEFAULT_SETTINGS,
  );
  const [ready, setReady] = useState(!!initial || !!boot);
  const latest = useRef(settings);
  // Patches applied before the migration resolved, replayed over its result.
  const early = useRef<Partial<JanusSettings>>({});
  const readyRef = useRef(ready);

  useEffect(() => {
    if (readyRef.current) {
      // Migrated under the old keep-a-backup behaviour: drop the Keychain copy
      // so a reinstall can't resurrect it (no-op once done, or with `initial`).
      if (!initial) void dropLegacySettingsBackup();
      return;
    }
    let alive = true;
    void migrateSettings().then((loaded) => {
      if (!alive) return;
      const pending = early.current;
      early.current = {};
      const next = coerceSettings({ ...loaded, ...pending });
      latest.current = next;
      readyRef.current = true;
      if (Object.keys(pending).length) saveSettingsSync(next);
      setSettings(next);
      setReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Push link behaviour down to the plain links module so openExternal() needn't
  // be threaded with settings at every call site.
  useEffect(() => {
    setLinkPreferences({
      linkHandling: settings.linkHandling,
      readerMode: settings.readerMode,
      externalBrowser: settings.externalBrowser,
    });
  }, [settings.linkHandling, settings.readerMode, settings.externalBrowser]);

  // Same for the haptics gate, so every playHaptic() honours the setting.
  useEffect(() => {
    setHapticsEnabled(settings.haptics);
  }, [settings.haptics]);

  // Consent gate: analytics only run while the user has opted in. Waits for
  // `ready` so the persisted choice — not the default — drives the gate.
  useEffect(() => {
    if (ready) setAnalyticsEnabled(settings.shareUsageData);
  }, [ready, settings.shareUsageData]);

  const set = useCallback((patch: SettingsPatch) => {
    const delta = typeof patch === "function" ? patch(latest.current) : patch;
    const next = { ...latest.current, ...delta };
    latest.current = next;
    setSettings(next);
    if (readyRef.current) saveSettingsSync(next);
    else early.current = { ...early.current, ...delta };
  }, []);

  const value = useMemo(
    () => ({ settings, set, ready }),
    [settings, set, ready],
  );
  return (
    <SettingsContext.Provider value={value}>
      {children}
    </SettingsContext.Provider>
  );
}

/**
 * Read settings. Outside a provider (isolated unit tests) this returns defaults
 * with a no-op setter, so components that only *read* a preference stay
 * testable without wrapping.
 */
export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (ctx) return ctx;
  return { settings: DEFAULT_SETTINGS, set: () => {}, ready: true };
}

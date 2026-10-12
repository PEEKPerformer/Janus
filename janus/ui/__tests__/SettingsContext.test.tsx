import React from "react";
import { Text, Pressable } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { SettingsProvider, useSettings } from "../SettingsContext";
import {
  DEFAULT_SETTINGS,
  migrateSettings,
  readSettingsSync,
  saveSettingsSync,
} from "../../app/settingsStore";
import { hapticsAllowed, setHapticsEnabled } from "../haptics";

const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

beforeEach(() => mockStore.clear());

function Probe() {
  const { settings, set } = useSettings();
  return (
    <>
      <Text testID="layout">{settings.postLayout}</Text>
      <Pressable
        accessibilityLabel="go-comfortable"
        onPress={() => set({ postLayout: "comfortable" })}
      >
        <Text>set</Text>
      </Pressable>
    </>
  );
}

describe("SettingsProvider", () => {
  it("provides the initial settings and applies a patch optimistically", () => {
    render(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <Probe />
      </SettingsProvider>,
    );
    expect(screen.getByTestId("layout").props.children).toBe("compact");
    fireEvent.press(screen.getByLabelText("go-comfortable"));
    expect(screen.getByTestId("layout").props.children).toBe("comfortable");
  });

  it("persists patches through to the store", async () => {
    render(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <Probe />
      </SettingsProvider>,
    );
    fireEvent.press(screen.getByLabelText("go-comfortable"));
    await migrateSettings(); // mark the (empty) Keychain as migrated
    // MMKV writes are synchronous: persisted by the time press returns.
    expect(readSettingsSync()?.postLayout).toBe("comfortable");
  });

  it("never loses one of two quick changes (S6)", async () => {
    let api: ReturnType<typeof useSettings> | null = null;
    function Grab() {
      api = useSettings();
      return null;
    }
    render(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <Grab />
      </SettingsProvider>,
    );
    act(() => {
      // Two writes in one tick, each from a stale render-time closure.
      api!.set({ hideNsfw: true });
      api!.set({ oledBlack: true });
      // A functional patch sees the latest value, not the render's.
      api!.set((s) => ({
        filters: { ...s.filters, keywords: [...s.filters.keywords, "a"] },
      }));
      api!.set((s) => ({
        filters: { ...s.filters, keywords: [...s.filters.keywords, "b"] },
      }));
    });
    await migrateSettings();
    const stored = readSettingsSync()!;
    expect(stored.hideNsfw).toBe(true);
    expect(stored.oledBlack).toBe(true);
    expect(stored.filters.keywords).toEqual(["a", "b"]);
  });

  it("boots synchronously from MMKV once migrated", async () => {
    await migrateSettings();
    saveSettingsSync({ ...DEFAULT_SETTINGS, postLayout: "comfortable" });
    let ready: boolean | null = null;
    function Ready() {
      ready = useSettings().ready;
      return null;
    }
    render(
      <SettingsProvider>
        <Probe />
        <Ready />
      </SettingsProvider>,
    );
    expect(ready).toBe(true);
    expect(screen.getByTestId("layout").props.children).toBe("comfortable");
  });

  it("migrates the Keychain blob on first launch, keeping early changes", async () => {
    mockStore.set(
      "janus.settings.v1",
      JSON.stringify({ ...DEFAULT_SETTINGS, appearance: "dark" }),
    );
    let ctx: ReturnType<typeof useSettings> | null = null;
    function Grab() {
      ctx = useSettings();
      return null;
    }
    render(
      <SettingsProvider>
        <Grab />
      </SettingsProvider>,
    );
    expect(ctx!.ready).toBe(false);
    act(() => ctx!.set({ hideNsfw: true })); // before the migration resolves
    await waitFor(() => expect(ctx!.ready).toBe(true));
    expect(ctx!.settings.appearance).toBe("dark");
    expect(ctx!.settings.hideNsfw).toBe(true);
    expect(readSettingsSync()?.hideNsfw).toBe(true);
  });
});

describe("useSettings outside a provider", () => {
  it("returns defaults with a no-op setter", () => {
    render(<Probe />);
    expect(screen.getByTestId("layout").props.children).toBe("compact");
    // set() is a no-op here; pressing must not throw.
    fireEvent.press(screen.getByLabelText("go-comfortable"));
    expect(screen.getByTestId("layout").props.children).toBe("compact");
  });
});

describe("haptics gate sync", () => {
  afterEach(() => setHapticsEnabled(true));

  it("pushes settings.haptics into the haptics module", () => {
    const { rerender } = render(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, haptics: false }}>
        <Probe />
      </SettingsProvider>,
    );
    expect(hapticsAllowed()).toBe(false);
    rerender(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, haptics: true }}>
        <Probe />
      </SettingsProvider>,
    );
    // `initial` is only a seed — the provider keeps its own state.
    expect(hapticsAllowed()).toBe(false);
  });

  it("enables haptics with the default settings", () => {
    setHapticsEnabled(false);
    render(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <Probe />
      </SettingsProvider>,
    );
    expect(hapticsAllowed()).toBe(true);
  });
});

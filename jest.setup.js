/* Jest setup: mock the few native-only UI deps so the component tree renders in
 * node. Domain/adapter logic is already covered without these. */
/* eslint-disable @typescript-eslint/no-require-imports */

// react-native-gesture-handler: install its jest mock so the handler components
// (used by the image viewer) render as plain views in node.
require("react-native-gesture-handler/jestSetup");

// react-native-reanimated: Reanimated 4's shipped mock eagerly inits the native
// worklets module (which throws in node), so we hand-roll the small surface the
// app uses. Shared values are plain refs, animation helpers resolve to their
// target, and runOnJS calls straight through — enough to render animated trees.
// Motion itself is verified on-device, never in unit tests.
jest.mock("react-native-reanimated", () => {
  const { View, Text, ScrollView } = require("react-native");
  const Animated = {
    View,
    Text,
    ScrollView,
    createAnimatedComponent: (C) => C,
  };
  return {
    __esModule: true,
    default: Animated,
    View,
    Text,
    ScrollView,
    useSharedValue: (init) => ({ value: init }),
    useAnimatedStyle: () => ({}),
    useAnimatedReaction: () => {},
    // Derived values compute once from the (static) inputs.
    useDerivedValue: (fn) => ({ value: fn() }),
    // Animations "complete" instantly: the optional completion callback fires
    // synchronously with finished=true, so code that defers work until an
    // exit animation ends (Sheet's onDismissed, ActionSheet item actions)
    // still runs in tests.
    withSpring: (to, _config, cb) => {
      if (cb) cb(true);
      return to;
    },
    withTiming: (to, _config, cb) => {
      if (cb) cb(true);
      return to;
    },
    withDelay: (_d, v) => v,
    withDecay: () => 0,
    cancelAnimation: () => {},
    runOnJS:
      (fn) =>
      (...args) =>
        fn(...args),
    runOnUI: (fn) => fn,
    interpolate: (x) => x,
    interpolateColor: (_x, _from, to) => to[0],
    Extrapolation: { CLAMP: "clamp" },
    // react-native-gesture-handler's GestureDetector wires its callbacks through
    // these when reanimated is present; inert stubs keep it rendering in node.
    useEvent: () => () => {},
    useHandler: () => ({ context: {}, doDependenciesDiffer: false }),
    setGestureState: () => {},
  };
});

// react-native-keyboard-controller: the library's shipped jest mock (views as
// plain Views/ScrollViews, the provider as a passthrough host), with the hooks
// the app reads re-stubbed as plain functions — the shipped ones are jest.fn()
// with mockReturnValue, which a suite's restoreAllMocks() would wipe.
jest.mock("react-native-keyboard-controller", () => {
  const mock = jest.requireActual("react-native-keyboard-controller/jest");
  const reanimated = {
    height: { value: 0, get: () => 0, set: () => {} },
    progress: { value: 0, get: () => 0, set: () => {} },
  };
  const state = {
    height: 0,
    duration: 0,
    timestamp: 0,
    target: 0,
    type: "default",
    appearance: "default",
    isVisible: false,
  };
  return {
    ...mock,
    useReanimatedKeyboardAnimation: () => reanimated,
    useKeyboardHandler: () => {},
    useKeyboardState: (selector) => (selector ? selector(state) : state),
  };
});

// FlashList -> a plain View that renders header, items (or empty), footer.
jest.mock("@shopify/flash-list", () => {
  const React = require("react");
  const { View } = require("react-native");
  const resolve = (C) =>
    typeof C === "function" ? React.createElement(C) : (C ?? null);
  const FlashList = ({
    data = [],
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListEmptyComponent,
    ListFooterComponent,
  }) =>
    React.createElement(
      View,
      null,
      resolve(ListHeaderComponent),
      data.length === 0
        ? resolve(ListEmptyComponent)
        : data.map((item, index) =>
            React.createElement(
              React.Fragment,
              { key: keyExtractor ? keyExtractor(item, index) : index },
              renderItem({ item, index }),
            ),
          ),
      resolve(ListFooterComponent),
    );
  return { FlashList };
});

// expo-image -> a View (we only assert structure/labels, not pixels), plus the
// static cache + share helpers the Settings/viewer actions call.
jest.mock("expo-image", () => {
  const { View } = require("react-native");
  const Image = (props) => require("react").createElement(View, props);
  Image.clearMemoryCache = jest.fn(async () => true);
  Image.clearDiskCache = jest.fn(async () => true);
  Image.prefetch = jest.fn(async () => true);
  Image.getCachePathAsync = jest.fn(async () => "/tmp/cache/img");
  return { Image };
});

// expo-glass-effect -> no Liquid Glass, so floating controls draw their plain
// fallback (ui/components/Glass.tsx); Glass.test.tsx turns it on.
jest.mock("expo-glass-effect", () => ({
  GlassView: require("react-native").View,
  isLiquidGlassAvailable: jest.fn(() => false),
  isGlassEffectAPIAvailable: jest.fn(() => false),
}));

// expo-video -> VideoView is a View; useVideoPlayer returns a stub player,
// one per hook instance and source (like the real hook), with the setup
// callback applied and release() spied on unmount. `__players` lists every
// player created (newest last) so tests can assert mute/mixing/release;
// `__resetPlayers()` clears it.
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  const players = [];
  const makePlayer = (source) => ({
    source,
    play: jest.fn(),
    pause: jest.fn(),
    replace: jest.fn(),
    replaceAsync: jest.fn(async () => {}),
    release: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    muted: false,
    loop: false,
    volume: 1,
    audioMixingMode: "auto",
    currentTime: 0,
    duration: 0,
  });
  return {
    VideoView: (props) => React.createElement(View, props),
    useVideoPlayer: (source, setup) => {
      const key = JSON.stringify(source ?? null);
      const player = React.useMemo(() => {
        const p = makePlayer(source);
        if (setup) setup(p);
        players.push(p);
        return p;
      }, [key]);
      React.useEffect(() => () => player.release(), [player]);
      return player;
    },
    __players: players,
    __resetPlayers: () => {
      players.length = 0;
    },
  };
});

// expo-sharing -> available, share is a spy-able no-op; nothing shared in.
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => {}),
  getSharedPayloads: jest.fn(() => []),
  clearSharedPayloads: jest.fn(),
}));

// expo-notifications -> permission undetermined until requested; posting,
// the badge and listeners are spy-able no-ops (janus/app/notify/present.ts).
jest.mock("expo-notifications", () => ({
  getPermissionsAsync: jest.fn(async () => ({
    granted: false,
    status: "undetermined",
    canAskAgain: true,
  })),
  requestPermissionsAsync: jest.fn(async () => ({
    granted: true,
    status: "granted",
    canAskAgain: true,
  })),
  scheduleNotificationAsync: jest.fn(async () => "id"),
  setBadgeCountAsync: jest.fn(async () => true),
  dismissAllNotificationsAsync: jest.fn(async () => {}),
  setNotificationHandler: jest.fn(),
  getLastNotificationResponse: jest.fn(() => null),
  clearLastNotificationResponse: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(() => ({
    remove: jest.fn(),
  })),
}));

// expo-task-manager / expo-background-fetch (janus/app/notify/background.ts):
// defineTask records the executor so tests can run it.
jest.mock("expo-task-manager", () => {
  const tasks = (globalThis.__definedTasks = globalThis.__definedTasks || {});
  return {
    defineTask: jest.fn((name, fn) => {
      tasks[name] = fn;
    }),
    isTaskRegisteredAsync: jest.fn(async () => false),
    unregisterTaskAsync: jest.fn(async () => {}),
  };
});
jest.mock("expo-background-fetch", () => ({
  registerTaskAsync: jest.fn(async () => {}),
  unregisterTaskAsync: jest.fn(async () => {}),
  getStatusAsync: jest.fn(async () => 3),
  BackgroundFetchResult: { NoData: 1, NewData: 2, Failed: 3 },
  BackgroundFetchStatus: { Denied: 1, Restricted: 2, Available: 3 },
}));

// expo-media-library -> granted permission, save is a spy-able no-op.
jest.mock("expo-media-library", () => ({
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  saveToLibraryAsync: jest.fn(async () => {}),
}));

// react-native-mmkv (v4 Nitro: createMMKV factory) -> in-memory store so the
// emoji disk cache works in node.
jest.mock("react-native-mmkv", () => {
  // Track every store so tests can be isolated (see jest.afterEach.js) — a
  // module-level SwrCache would otherwise leak entries across test cases.
  const stores = (globalThis.__mmkvStores = globalThis.__mmkvStores || []);
  // Faithful to real MMKV: the same `id` is backed by the same storage, so a
  // test and the module under test can reach one store by id (the contents
  // are still cleared between tests by jest.afterEach.js).
  const byId = (globalThis.__mmkvById = globalThis.__mmkvById || new Map());
  const wrap = (m) => ({
    set: (k, v) => m.set(k, v),
    getString: (k) => m.get(k),
    delete: (k) => m.delete(k),
    remove: (k) => m.delete(k),
    getAllKeys: () => [...m.keys()],
    clearAll: () => m.clear(),
    trim: () => {},
    // Approximates the on-disk size: the stored strings' lengths.
    get byteSize() {
      let n = 0;
      for (const [k, v] of m) n += k.length + String(v).length;
      return n;
    },
  });
  const makeStore = (opts) => {
    const id = opts && opts.id;
    if (id && byId.has(id)) return wrap(byId.get(id));
    const m = new Map();
    stores.push(m);
    if (id) byId.set(id, m);
    return wrap(m);
  };
  return { createMMKV: (opts) => makeStore(opts) };
});

// NetInfo (plane-mode offline detection) -> connected; tests flip state via
// the offline store's __setOffline instead of simulating NetInfo events.
jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  default: {
    addEventListener: jest.fn(() => () => {}),
    fetch: jest.fn(async () => ({ isConnected: true })),
  },
}));

// expo-keep-awake (held during plane-mode packing) -> inert async stubs.
jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
}));

// @expo/vector-icons -> render nothing (icons are decorative in assertions).
// Proxy so ANY icon family (Ionicons, MaterialCommunityIcons, …) resolves to a
// no-op component without enumerating them.
jest.mock("@expo/vector-icons", () => new Proxy({}, { get: () => () => null }));

// Native cookie manager (Reddit session jar) -> inert async stubs, so screens
// that import RedditCookies render in node without the native ESM module.
jest.mock("@preeternal/react-native-cookie-manager", () => ({
  __esModule: true,
  default: {
    get: jest.fn(async () => ({})),
    set: jest.fn(async () => {}),
    clearAll: jest.fn(async () => {}),
  },
}));

// safe-area-context -> zero insets + passthrough provider (no native frame in node).
jest.mock("react-native-safe-area-context", () => {
  const actual = jest.requireActual("react-native-safe-area-context");
  return {
    ...actual,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    SafeAreaProvider: ({ children }) => children,
  };
});

// expo-secure-store -> in-memory map (HF token for AI Lens, emoji prefs).
jest.mock("expo-secure-store", () => {
  const m = new Map();
  return {
    getItemAsync: jest.fn(async (k) => m.get(k) ?? null),
    setItemAsync: jest.fn(async (k, v) => void m.set(k, v)),
    deleteItemAsync: jest.fn(async (k) => void m.delete(k)),
  };
});

// expo-file-system (AI Lens model storage) -> inert stubs; modules that do
// real IO take a PangramFs dependency and are tested with in-memory fakes.
jest.mock("expo-file-system", () => {
  class FileHandle {
    offset = 0;
    readBytes() {
      return new Uint8Array(0);
    }
    writeBytes() {}
    close() {}
  }
  class File {
    exists = false;
    uri = "file:///tmp/janus-test";
    size = 0;
    create() {}
    delete() {}
    open() {
      return new FileHandle();
    }
    text() {
      return "";
    }
  }
  class Directory {
    exists = false;
    create() {}
    delete() {}
  }
  return { File, Directory, Paths: { document: "/tmp/janus-test" } };
});
jest.mock("expo-file-system/legacy", () => ({
  copyAsync: jest.fn(async () => {}),
  createDownloadResumable: jest.fn(() => ({
    downloadAsync: jest.fn(async () => ({ status: 200 })),
  })),
}));

// onnxruntime-react-native: native runtime absent in node — sessions reject,
// so aiLens code paths exercise their "engine unavailable" handling.
jest.mock("onnxruntime-react-native", () => ({
  InferenceSession: {
    create: jest.fn(async () => {
      throw new Error("onnxruntime native module not available in tests");
    }),
  },
  Tensor: function Tensor() {},
}));

// expo-alternate-app-icons: native module absent in node — stub it.
jest.mock("expo-alternate-app-icons", () => ({
  supportsAlternateIcons: false,
  setAlternateAppIcon: jest.fn(async () => null),
  getAppIconName: jest.fn(() => null),
}));

// AccessibilityInfo: RN's preset already stubs it with jest.fn()s. Pin the
// announce/focus entry points to recording implementations (immune to a
// suite's mockReset) so tests can assert what VoiceOver would have spoken:
//   expect(globalThis.__announcements).toContain("3 results")
// or spy on AccessibilityInfo.announceForAccessibilityWithOptions directly.
// The list is cleared after every test (jest.afterEach.js).
{
  const { AccessibilityInfo } = require("react-native");
  const spoken = (globalThis.__announcements =
    globalThis.__announcements || []);
  const focused = (globalThis.__a11yFocus = globalThis.__a11yFocus || []);
  AccessibilityInfo.announceForAccessibility = jest.fn((msg) => {
    spoken.push(msg);
  });
  AccessibilityInfo.announceForAccessibilityWithOptions = jest.fn((msg) => {
    spoken.push(msg);
  });
  AccessibilityInfo.setAccessibilityFocus = jest.fn((tag) => {
    focused.push(tag);
  });
  AccessibilityInfo.sendAccessibilityEvent = jest.fn((target, type) => {
    if (type === "focus") focused.push(target);
  });
  AccessibilityInfo.isScreenReaderEnabled = jest.fn(async () => false);
}

// The sign-in pages' web view, which has no native side here. A test that
// drives one mocks its own.
jest.mock("react-native-webview", () => {
  const { View } = jest.requireActual("react-native");
  return { WebView: View, default: View };
});

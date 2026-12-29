import React from "react";
import * as Clipboard from "expo-clipboard";
import * as SecureStore from "expo-secure-store";
import * as Sharing from "expo-sharing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { AdapterProvider, useAdapters } from "../AdapterContext";
import { openRestore } from "../backupFlow";
import { RestoreBackupHost } from "../components/RestoreBackupSheet";
import { ToastProvider } from "../components/Toast";
import { DeepLinkHandler, __resetInitialUrlForTests } from "../DeepLinkHandler";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { PrivacyPage } from "../screens/settings/PrivacyPage";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { planShare } from "../../app/shareInto";
import { makeAdapters, mockNavigation } from "./testUtils";

const mockInitialUrl: { current: string | null } = { current: null };
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(async () => mockInitialUrl.current),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  openURL: jest.fn(async () => true),
  canOpenURL: jest.fn(async () => true),
}));

jest.mock("expo-clipboard", () => ({
  getStringAsync: jest.fn(async () => ""),
}));

/** What's on the phone, by URI, and what the picker hands back. */
const mockFiles = new Map<string, string>();
const mockPick = jest.fn();
jest.mock("expo-file-system", () => {
  class File {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    get size() {
      return mockFiles.get(this.uri)?.length ?? 0;
    }
    write(text: string) {
      mockFiles.set(this.uri, text);
    }
    async text() {
      const text = mockFiles.get(this.uri);
      if (text === undefined) throw new Error("no such file");
      return text;
    }
    static pickFileAsync = () => mockPick();
  }
  return { File, Directory: class {}, Paths: { cache: "file:///cache" } };
});

let settings: JanusSettings = DEFAULT_SETTINGS;
let groups: string[] = [];
function Spy() {
  settings = useSettings().settings;
  groups = useAdapters().groups.map((g) => g.name);
  return null;
}

const navRef = {
  isReady: () => true,
  navigate: jest.fn(),
  dispatch: jest.fn(),
  addListener: jest.fn(() => () => {}),
};

async function renderApp(initial: Partial<JanusSettings> = {}) {
  render(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...initial }}>
      <AdapterProvider manager={AccountManager.fromAdapters(makeAdapters())}>
        <ToastProvider>
          <Spy />
          <PrivacyPage navigation={mockNavigation as any} />
          <DeepLinkHandler navRef={navRef as any} />
          <RestoreBackupHost />
        </ToastProvider>
      </AdapterProvider>
    </SettingsProvider>,
  );
  await act(async () => {});
}

const BACKUP = JSON.stringify({
  janusBackup: 1,
  made: "2026-12-01T12:00:00Z",
  madeWith: "0.8.1",
  contents: {
    settings: { oledBlack: true, fontScale: 1.2 },
    filters: { keywords: ["spoiler"], mutedUsers: ["junk"] },
    customFeeds: [
      { id: "g", name: "Tech", members: [{ source: "reddit", name: "tech" }] },
    ],
  },
});

const press = (id: string) =>
  act(async () => {
    fireEvent.press(screen.getByTestId(id));
  });

/** Outside the sheet, which hides what's behind it from VoiceOver. */
const tapScrim = () =>
  act(async () => {
    fireEvent.press(
      screen.getByTestId("restore-backup-scrim", {
        includeHiddenElements: true,
      }),
    );
  });

beforeEach(() => {
  mockFiles.clear();
  mockPick.mockReset();
  mockInitialUrl.current = null;
  __resetInitialUrlForTests();
  navRef.navigate.mockClear();
});

describe("Back up Janus", () => {
  it("hands a dated file to the share sheet", async () => {
    await renderApp({ oledBlack: true });
    await press("back-up");
    const [uri, options] = (Sharing.shareAsync as jest.Mock).mock.calls.at(-1)!;
    expect(uri).toMatch(/janus-backup-\d{4}-\d\d-\d\d\.json$/);
    expect(options).toMatchObject({ UTI: "public.json" });
    expect(JSON.parse(mockFiles.get(uri)!).contents.settings.oledBlack).toBe(
      true,
    );
  });

  it("says so when it can't", async () => {
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    await renderApp();
    await press("back-up");
    expect(screen.getByText("Couldn't make a backup. Try again.")).toBeTruthy();
  });

  it("says what isn't in it", async () => {
    await renderApp();
    expect(
      screen.getByText(/Accounts, drafts, history and caches aren't in it/),
    ).toBeTruthy();
  });
});

describe("Restore from a backup", () => {
  it("shows what a picked file holds, and applies nothing until told", async () => {
    mockFiles.set("file:///picked.json", BACKUP);
    mockPick.mockResolvedValue({ uri: "file:///picked.json" });
    await renderApp({ fontScale: 1.4 });
    await press("restore-from-backup");
    await press("restore-file");
    await screen.findByText("Custom feeds", {}, { timeout: 3000 });
    expect(
      screen.getByText(
        /^Made .*2026 with Janus 0\.8\.1\. 1 damaged entry will be left out\.$/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("1 keyword")).toBeTruthy();
    expect(screen.getByText("2 changed")).toBeTruthy();
    expect(settings.oledBlack).toBe(false);

    // Merging is what it offers first.
    expect(
      screen.getByLabelText("How to restore: Merge").props.accessibilityState
        .selected,
    ).toBe(true);
    await press("restore-confirm");
    expect(await screen.findByText("Backup restored")).toBeTruthy();
    expect(settings.oledBlack).toBe(true);
    expect(settings.fontScale).toBe(1.4); // changed here, so it stays
    expect(settings.filters.keywords).toEqual(["spoiler"]);
    expect(groups).toEqual(["Tech"]);
    expect(screen.queryByText("Custom feeds")).toBeNull();
  });

  it("Replace takes the file's word for it", async () => {
    await renderApp({ fontScale: 1.4 });
    act(() => openRestore(BACKUP));
    fireEvent.press(screen.getByLabelText("How to restore: Replace"));
    expect(screen.getByText(/what you have there now is gone/)).toBeTruthy();
    await press("restore-confirm");
    expect(settings.fontScale).toBe(1.2);
  });

  it("stays up while it's restoring, and then says how it went", async () => {
    const put = SecureStore.setItemAsync as jest.Mock;
    const real = put.getMockImplementation()!;
    let stored = () => {};
    put.mockImplementation(async (k: string, v: string) => {
      await new Promise<void>((resolve) => (stored = resolve));
      return real(k, v);
    });
    await renderApp();
    act(() => openRestore(BACKUP));
    await press("restore-confirm");
    await tapScrim();
    expect(screen.getByText("Custom feeds")).toBeTruthy();

    put.mockImplementation(real);
    await act(async () => stored());
    expect(await screen.findByText("Backup restored")).toBeTruthy();
    expect(screen.queryByText("Custom feeds")).toBeNull();
    // Nothing is running now, so the next one closes.
    act(() => openRestore(BACKUP));
    await tapScrim();
    expect(screen.queryByText("Custom feeds")).toBeNull();
  });

  it("Cancel changes nothing", async () => {
    await renderApp();
    act(() => openRestore(BACKUP));
    await press("restore-cancel");
    expect(settings.oledBlack).toBe(false);
    expect(screen.queryByText("Backup restored")).toBeNull();
  });

  it("closing the picker says nothing; a wrong or cut-off file does", async () => {
    await renderApp();
    mockPick.mockRejectedValueOnce(
      new Error("File picking was cancelled by the user"),
    );
    await press("restore-from-backup");
    await press("restore-file");
    expect(screen.queryByTestId("toast")).toBeNull();

    mockFiles.set("file:///x", "hello");
    mockPick.mockResolvedValueOnce({ uri: "file:///x" });
    await press("restore-from-backup");
    await press("restore-file");
    expect(
      await screen.findByText(
        "That file isn't a Janus backup",
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();

    act(() => openRestore(BACKUP.slice(0, 90)));
    expect(
      screen.getByText("That backup is damaged and can't be read"),
    ).toBeTruthy();
  });

  it("reads one off the clipboard, or says there's none", async () => {
    await renderApp();
    await press("restore-from-backup");
    await press("restore-paste");
    expect(
      screen.getByText("There's no Janus backup on the clipboard"),
    ).toBeTruthy();

    (Clipboard.getStringAsync as jest.Mock).mockResolvedValueOnce(BACKUP);
    await press("restore-from-backup");
    await press("restore-paste");
    expect(screen.getByText("Custom feeds")).toBeTruthy();
  });

  it.each([
    ["text", BACKUP],
    ["file", "file:///shared.json"],
  ])("a backup shared into Janus as %s opens it", async (shareType, value) => {
    mockFiles.set("file:///shared.json", BACKUP);
    (Sharing.getSharedPayloads as jest.Mock).mockReturnValueOnce([
      { value, shareType },
    ]);
    mockInitialUrl.current = "janus://expo-sharing";
    await renderApp();
    await waitFor(() => expect(screen.getByText("Custom feeds")).toBeTruthy());
    expect(navRef.navigate).not.toHaveBeenCalled();
  });

  it("text about a backup is still a post", () => {
    expect(
      planShare([{ value: 'My "janusBackup": broke', shareType: "text" }]),
    ).toEqual({ kind: "compose", text: 'My "janusBackup": broke' });
  });
});

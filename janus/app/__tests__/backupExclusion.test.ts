/**
 * Big re-downloadable data in Documents (pack images, the AI Lens model) is
 * kept out of iCloud backups through the native module's
 * setExcludedFromBackup — guarded for builds whose binary predates it.
 */
type Native = Record<string, unknown>;

function load(native: Native | null) {
  jest.resetModules();
  jest.doMock("expo-modules-core", () => ({
    requireNativeModule: () => {
      if (!native) throw new Error("no native module");
      return native;
    },
  }));
  jest.doMock("expo-file-system", () => {
    class Directory {
      uri: string;
      exists = true;
      constructor(...parts: string[]) {
        this.uri = `file://${parts.join("/")}/`;
      }
      create() {}
      delete() {}
    }
    class File {
      exists = false;
      uri = "file:///tmp/x";
      size = 0;
    }
    return { Directory, File, Paths: { document: "/docs" } };
  });
  /* eslint-disable @typescript-eslint/no-require-imports */
  const mod: typeof import("../coremlEngine") = require("../coremlEngine");
  const pack: typeof import("../packImages") = require("../packImages");
  const pangram: typeof import("../pangramFs") = require("../pangramFs");
  /* eslint-enable @typescript-eslint/no-require-imports */
  return { mod, pack, pangram };
}

afterEach(() => {
  jest.dontMock("expo-modules-core");
  jest.dontMock("expo-file-system");
});

it("an older native build without the function is a quiet no-op", () => {
  const { mod, pack } = load({ unload: () => {} });
  expect(mod.setExcludedFromBackup("/docs/pack-images")).toBe(false);
  expect(() => pack.excludePackImagesFromBackup()).not.toThrow();
});

it("no native module at all (Jest, Android) is a quiet no-op", () => {
  const { mod } = load(null);
  expect(mod.setExcludedFromBackup("/docs/pack-images")).toBe(false);
});

it("marks the pack-images and model folders (a folder's flag covers its files)", () => {
  const calls: [string, boolean][] = [];
  const { pack, pangram } = load({
    setExcludedFromBackup: (p: string, e: boolean) => {
      calls.push([p, e]);
      return true;
    },
  });
  pack.excludePackImagesFromBackup();
  pack.excludePackImagesFromBackup(); // once per folder, not per call
  expect(pangram.createPangramFs().excludeFromBackup?.()).toBe(true);
  expect(calls).toEqual([
    ["file:///docs/pack-images/", true],
    ["file:///docs/pangram/", true],
  ]);
});

it("a native failure is swallowed (retried next time)", () => {
  let n = 0;
  const { mod } = load({
    setExcludedFromBackup: () => {
      n++;
      throw new Error("EPERM");
    },
  });
  expect(mod.setExcludedFromBackup("/docs/x")).toBe(false);
  expect(mod.setExcludedFromBackup("/docs/x")).toBe(false);
  expect(n).toBe(2);
});

import {
  parseCommunityAddress,
  addressLabel,
  loadGroups,
  saveGroup,
  removeGroup,
  updateGroup,
} from "../feedGroups";
import * as SecureStore from "expo-secure-store";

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

describe("parseCommunityAddress", () => {
  it("parses Reddit forms", () => {
    expect(parseCommunityAddress("r/privacy")).toEqual({
      source: "reddit",
      name: "privacy",
    });
    expect(parseCommunityAddress("/r/aww")).toEqual({
      source: "reddit",
      name: "aww",
    });
    expect(parseCommunityAddress("https://www.reddit.com/r/linux")).toEqual({
      source: "reddit",
      name: "linux",
    });
  });

  it("parses Lemmy remote handle and URLs", () => {
    expect(parseCommunityAddress("privacy@lemmy.ml")).toEqual({
      source: "lemmy",
      instance: "lemmy.ml",
      name: "privacy",
    });
    expect(parseCommunityAddress("https://hexbear.net/c/technology")).toEqual({
      source: "lemmy",
      instance: "hexbear.net",
      name: "technology",
    });
    expect(parseCommunityAddress("https://lemmy.ml/c/privacy")).toEqual({
      source: "lemmy",
      instance: "lemmy.ml",
      name: "privacy",
    });
  });

  it("uses the default instance for a bare c/name", () => {
    expect(parseCommunityAddress("c/linux", "lemmy.ml")).toEqual({
      source: "lemmy",
      instance: "lemmy.ml",
      name: "linux",
    });
    // …but only if a default is supplied
    expect(parseCommunityAddress("c/linux")).toBeNull();
  });

  it("rejects ambiguous bare words and junk", () => {
    expect(parseCommunityAddress("privacy")).toBeNull();
    expect(parseCommunityAddress("")).toBeNull();
    expect(parseCommunityAddress("https://example.com/about")).toBeNull();
  });

  it("labels addresses for display", () => {
    expect(addressLabel({ source: "reddit", name: "privacy" })).toBe(
      "r/privacy",
    );
    expect(
      addressLabel({ source: "lemmy", instance: "lemmy.ml", name: "privacy" }),
    ).toBe("privacy@lemmy.ml");
  });
});

describe("group persistence", () => {
  const group = {
    id: "g1",
    name: "Privacy",
    members: [
      { source: "reddit" as const, name: "privacy" },
      { source: "lemmy" as const, instance: "lemmy.ml", name: "privacy" },
      { source: "lemmy" as const, instance: "hexbear.net", name: "technology" },
    ],
  };

  it("saves, loads, replaces by id, and removes", async () => {
    await saveGroup(group);
    let list = await loadGroups();
    expect(list).toHaveLength(1);
    expect(list[0].members).toHaveLength(3);

    await saveGroup({ ...group, name: "Privacy & Tech" }); // replace by id
    list = await loadGroups();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("Privacy & Tech");

    list = await removeGroup("g1");
    expect(list).toHaveLength(0);
  });

  it("filters out corrupt stored groups", async () => {
    const SecureStore = require("expo-secure-store");
    await SecureStore.setItemAsync(
      "janus.feedGroups.v1",
      JSON.stringify([{ bogus: true }, group]),
    );
    const list = await loadGroups();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("g1");
  });
  it("editing a group keeps its place in the list", async () => {
    await saveGroup({ ...group, id: "a", name: "A" });
    await saveGroup({ ...group, id: "b", name: "B" });
    await saveGroup({ ...group, id: "c", name: "C" });
    await saveGroup({ ...group, id: "a", name: "A renamed" });
    expect((await loadGroups()).map((g) => g.name)).toEqual([
      "A renamed",
      "B",
      "C",
    ]);
    await updateGroup("b", (g) => ({ ...g, members: [] }));
    expect((await loadGroups()).map((g) => g.id)).toEqual(["a", "b", "c"]);
  });

  it("overlapping edits apply in order (remove, then a quick Undo)", async () => {
    await saveGroup(group);
    const drop = group.members[0];
    const remove = updateGroup("g1", (g) => ({
      ...g,
      members: g.members.filter(
        (m) => m.name !== drop.name || m.source !== drop.source,
      ),
    }));
    const undo = updateGroup("g1", (g) => ({
      ...g,
      members: [...g.members, drop],
    }));
    const rename = updateGroup("g1", (g) => ({ ...g, name: "Renamed" }));
    await Promise.all([remove, undo, rename]);
    const [g] = await loadGroups();
    expect(g.name).toBe("Renamed");
    expect(g.members).toHaveLength(3); // removed, then restored — not lost or duplicated
    expect(g.members[2]).toEqual(drop);
  });

  it("a Keychain read error on the write path throws instead of wiping other groups", async () => {
    await saveGroup({ ...group, id: "keep" });
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("keychain locked"),
    );
    await expect(saveGroup({ ...group, id: "new" })).rejects.toThrow();
    expect((await loadGroups()).map((g) => g.id)).toEqual(["keep"]);
    // The chain survives a failed write.
    await saveGroup({ ...group, id: "new" });
    expect((await loadGroups()).map((g) => g.id)).toEqual(["keep", "new"]);
  });

  it("updateGroup reports a missing group and no-op edits", async () => {
    expect(await updateGroup("nope", (g) => g)).toBe("missing");
    await saveGroup(group);
    expect(await updateGroup("g1", () => null)).toBe("unchanged");
    expect(await updateGroup("g1", (g) => ({ ...g, name: "X" }))).toBe("saved");
  });
});

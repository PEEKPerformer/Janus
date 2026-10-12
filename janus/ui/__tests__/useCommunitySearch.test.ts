import { mergeSearchResults } from "../useCommunitySearch";
import type { Community } from "../../core/model";

function com(
  id: string,
  dedupKey: string,
  source: "reddit" | "lemmy",
  instance: string,
  handle: string,
): Community {
  return {
    id,
    dedupKey,
    source,
    instance,
    name: handle.split("@")[0],
    handle,
  } as unknown as Community;
}

describe("mergeSearchResults", () => {
  it("round-robins sources and collapses federated copies by dedupKey", () => {
    const reddit = [com("r1", "t5_a", "reddit", "www.reddit.com", "r/linux")];
    // lemmy.ml's own copy, and lemmy.world's mirror of the same community.
    const ml = [
      com("m1", "https://lemmy.ml/c/linux", "lemmy", "lemmy.ml", "linux"),
    ];
    const world = [
      com(
        "w1",
        "https://lemmy.ml/c/linux",
        "lemmy",
        "lemmy.world",
        "linux@lemmy.ml",
      ),
      com("w2", "https://lemmy.world/c/tech", "lemmy", "lemmy.world", "tech"),
    ];
    const out = mergeSearchResults([reddit, world, ml]);
    expect(out.map((c) => c.id)).toEqual(["r1", "m1", "w2"]);
  });

  it("prefers the copy fetched through a signed-in instance", () => {
    const ml = [com("m1", "k", "lemmy", "lemmy.ml", "linux")];
    const world = [com("w1", "k", "lemmy", "lemmy.world", "linux@lemmy.ml")];
    const out = mergeSearchResults([ml, world], new Set(["lemmy.world"]));
    expect(out.map((c) => c.id)).toEqual(["w1"]);
  });
});

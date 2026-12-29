import { localMatches, returnTarget } from "../drawerSearch";
import type { FavoriteEntry } from "../../app/communityAffinity";
import type { Community } from "../../core/model";

const lemmy = (handle: string, title?: string) =>
  ({
    id: `lemmy:lemmy.world:community:${handle}`,
    source: "lemmy",
    instance: "lemmy.world",
    name: handle.split("@")[0],
    handle,
    title,
  }) as unknown as Community;
const reddit = (name: string, title?: string) =>
  ({
    id: `reddit:www.reddit.com:community:${name}`,
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
    title,
  }) as unknown as Community;
const fav = (c: Community) =>
  ({ ...c, pinned: true, count: 0, lastTs: 0 }) as unknown as FavoriteEntry;
const names = (m: { row: { handle: string } }[]) => m.map((x) => x.row.handle);

describe("localMatches", () => {
  it("puts the exact name first, then prefixes, then the rest", () => {
    const subs = [
      reddit("arstechnica", "News for linux people"),
      reddit("gnulinux"),
      reddit("linux"),
      reddit("linux_gaming"),
    ];
    expect(names(localMatches(subs, [], "linux"))).toEqual([
      "r/linux",
      "r/linux_gaming",
      "r/arstechnica",
      "r/gnulinux",
    ]);
  });

  it("lists a pinned subscription once, as the subscription", () => {
    const sub = reddit("pics");
    const [m, ...rest] = localMatches([sub], [fav(sub)], "pics");
    expect(m).toMatchObject({ full: sub, tier: 0 });
    expect(m.fav).toBeUndefined();
    expect(rest).toEqual([]);
  });

  it("reads a name however it's written", () => {
    const subs = [reddit("linux"), lemmy("linux@lemmy.ml"), lemmy("linux")];
    expect(localMatches(subs, [], "r/linux")[0].row.handle).toBe("r/linux");
    expect(localMatches(subs, [], "/r/lin").map((m) => m.row.handle)).toEqual([
      "r/linux",
    ]);
    // lemmy.world's own community has a bare handle.
    expect(names(localMatches(subs, [], "linux@lemmy.world"))).toEqual([
      "linux",
    ]);
    expect(localMatches(subs, [], "!linux@lemmy.ml")[0].row.handle).toBe(
      "linux@lemmy.ml",
    );
  });
});

describe("returnTarget", () => {
  const go = (subs: Community[], q: string) =>
    returnTarget(localMatches(subs, [], q))?.row.handle ?? null;

  it("opens an exact name over the communities that only contain it", () => {
    expect(go([reddit("linux"), reddit("linuxmasterrace")], "linux")).toBe(
      "r/linux",
    );
  });
  it("opens the only match, or the only one that starts that way", () => {
    expect(go([reddit("privacyguides")], "guides")).toBe("r/privacyguides");
    expect(go([reddit("linux"), reddit("berlin")], "lin")).toBe("r/linux");
  });
  it("doesn't guess between the same name on two networks", () => {
    const both = [reddit("linux"), lemmy("linux@lemmy.ml")];
    expect(go(both, "linux")).toBeNull();
    expect(go(both, "r/linux")).toBe("r/linux");
  });
  it("can be held to exact names only", () => {
    const loose = [{ tier: 1 as const }, { tier: 2 as const }];
    expect(returnTarget(loose)).toBe(loose[0]);
    expect(returnTarget(loose, 0)).toBeNull();
  });
});

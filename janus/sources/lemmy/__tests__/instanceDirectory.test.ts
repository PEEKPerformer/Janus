import {
  compactCount,
  directoryEntry,
  directorySections,
  LEGACY_DEFAULT_LEMMY_INSTANCE,
  LEMMY_DIRECTORY,
  RECOMMENDED_LEMMY_INSTANCE,
  searchDirectory,
  spokenCount,
} from "../instanceDirectory";
import { POPULAR_LEMMY_INSTANCES } from "../LemmyInstance";
import { DEFAULT_LEMMY_INSTANCE } from "../index";
import { isValidHost } from "../../../app/AccountManager";
import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";

describe("LEMMY_DIRECTORY", () => {
  it("has valid, unique, lowercase hosts", () => {
    const hosts = LEMMY_DIRECTORY.map((e) => e.host);
    expect(new Set(hosts).size).toBe(hosts.length);
    for (const h of hosts) {
      expect(isValidHost(h)).toBe(true);
      expect(h).toBe(h.toLowerCase());
    }
  });

  it("recommends hexbear.net (and it's the fresh-install default)", () => {
    expect(RECOMMENDED_LEMMY_INSTANCE).toBe("hexbear.net");
    expect(DEFAULT_LEMMY_INSTANCE).toBe(RECOMMENDED_LEMMY_INSTANCE);
    expect(directoryEntry("HexBear.net")?.category).toBe("recommended");
    expect(
      LEMMY_DIRECTORY.filter((e) => e.category === "recommended"),
    ).toHaveLength(1);
    expect(directorySections()[0].entries[0].host).toBe("hexbear.net");
  });

  it("keeps the legacy default and the big general instances", () => {
    expect(LEGACY_DEFAULT_LEMMY_INSTANCE).toBe("lemmy.ml");
    for (const h of ["lemmy.ml", "lemmy.world", "lemmy.zip", "sh.itjust.works"])
      expect(directoryEntry(h)).toBeTruthy();
  });

  it("drops dead or unverified instances", () => {
    for (const h of ["lemm.ee", "aussie.zone", "piefed.social"]) {
      expect(directoryEntry(h)).toBeUndefined();
      expect(POPULAR_LEMMY_INSTANCES).not.toContain(h);
    }
  });

  it("marks instances that disable downvotes", () => {
    for (const h of ["hexbear.net", "beehaw.org", "lemmy.blahaj.zone"])
      expect(directoryEntry(h)?.downvotes).toBe(false);
    expect(directoryEntry("lemmy.world")?.downvotes).toBe(true);
  });

  it("derives the picker's popular list from the directory", () => {
    expect(POPULAR_LEMMY_INSTANCES[0]).toBe("hexbear.net");
    for (const h of POPULAR_LEMMY_INSTANCES)
      expect(directoryEntry(h)).toBeTruthy();
  });

  it("searches host and name", () => {
    expect(searchDirectory("blåhaj").map((e) => e.host)).toEqual([
      "lemmy.blahaj.zone",
    ]);
    expect(
      searchDirectory("FEDDIT")
        .map((e) => e.host)
        .sort(),
    ).toEqual(["feddit.org", "feddit.uk"]);
    expect(searchDirectory("")).toHaveLength(LEMMY_DIRECTORY.length);
  });

  it("formats counts compactly and for VoiceOver", () => {
    expect(compactCount(12628)).toBe("12.6k");
    expect(compactCount(2000)).toBe("2k");
    expect(compactCount(913)).toBe("913");
    expect(spokenCount(14600)).toBe("14.6 thousand");
  });
});

describe("getTrendingCommunities", () => {
  it("asks 0.19 for TopMonth across All, never NSFW", async () => {
    const urls: string[] = [];
    const fetchJson: FetchJson = async (url) => {
      urls.push(url);
      return { communities: [] };
    };
    await new LemmyAdapter({
      instance: "hexbear.net",
      fetchJson,
    }).getTrendingCommunities();
    const q = new URL(urls[0]).searchParams;
    expect(urls[0]).toContain("https://hexbear.net/api/v3/community/list?");
    expect(q.get("type_")).toBe("All");
    expect(q.get("sort")).toBe("TopMonth");
    expect(q.get("show_nsfw")).toBe("false");
    expect(q.get("sort")).not.toBe("ActiveMonthly");
  });
});

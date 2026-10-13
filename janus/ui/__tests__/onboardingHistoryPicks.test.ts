import {
  HISTORY_PICKS,
  communityFromHistory,
  historyFirstSuggestions,
  suggestionKey,
} from "../screens/onboarding/onboardingLogic";
import type { HistoryCommunity } from "../../app/historyAffinity";
import type { Community } from "../../core/model";

const hist = (
  name: string,
  over: Partial<HistoryCommunity> = {},
): HistoryCommunity => ({
  key: `reddit:community:${name}`,
  id: `reddit:www.reddit.com:community:${name}`,
  source: "reddit",
  instance: "www.reddit.com",
  name,
  handle: `r/${name}`,
  score: 1,
  posts: 1,
  comments: 0,
  votes: 0,
  lastTs: 0,
  ...over,
});

const trend = (name: string, isNSFW = false) =>
  ({
    id: `reddit:www.reddit.com:community:${name}`,
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
    subscriberCount: 100,
    isNSFW,
  }) as unknown as Community;

describe("onboarding picks from your history", () => {
  it("leads with your active communities, then trending, de-duplicated", () => {
    const out = historyFirstSuggestions(
      [hist("rust"), hist("golang")],
      [trend("news"), trend("rust"), trend("pics")],
    );
    expect(out.map((c) => c.name)).toEqual(["rust", "golang", "news", "pics"]);
  });

  it("never suggests NSFW, and caps the history block", () => {
    const many = Array.from({ length: HISTORY_PICKS + 3 }, (_, i) =>
      hist(`c${i}`),
    );
    const out = historyFirstSuggestions(
      [hist("lewd", { nsfw: true }), ...many],
      [trend("spicy", true), trend("news")],
    );
    expect(out.map((c) => c.name)).not.toContain("lewd");
    expect(out.map((c) => c.name)).not.toContain("spicy");
    expect(out).toHaveLength(HISTORY_PICKS + 1);
    expect(out.at(-1)?.name).toBe("news");
  });

  it("a learned community converts to a pickable Community with the same key", () => {
    const lemmy = hist("technology", {
      key: "lemmy:community:technology@lemmy.ml",
      id: "lemmy:lemmy.world:community:42",
      source: "lemmy",
      instance: "lemmy.world",
      handle: "technology@lemmy.ml",
    });
    const c = communityFromHistory(lemmy);
    expect(c.id).toBe(lemmy.id);
    expect(c.permalinkRoute.params).toEqual({ id: "42" });
    expect(c.isNSFW).toBe(false);
    expect(suggestionKey(c)).toBe("lemmy:lemmy.ml:technology");
  });
});

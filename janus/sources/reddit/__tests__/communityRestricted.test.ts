import { mapRedditCommunity } from "../mappers/community";

const about = (data: object) =>
  mapRedditCommunity({ kind: "t5", data: { display_name: "x", ...data } });

describe("a restricted community on the JSON route", () => {
  it("is read from subreddit_type, not the kind of posts allowed", () => {
    expect(
      about({ subreddit_type: "restricted", submission_type: "any" })
        .postingRestrictedToMods,
    ).toBe(true);
    for (const data of [
      { subreddit_type: "public", submission_type: "self" },
      { subreddit_type: "public", submission_type: "restricted" },
      {},
    ])
      expect([data, about(data).postingRestrictedToMods]).toEqual([
        data,
        false,
      ]);
  });
});

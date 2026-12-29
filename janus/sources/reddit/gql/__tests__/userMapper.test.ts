import { NotFoundError } from "../../../../core/errors";
import { rid } from "../../mappers/shared";
import { mapRedditUser } from "../../mappers/user";
import type { GqlRedditorNode } from "../context";
import { mapGqlUser } from "../mappers/user";
import { loadGqlFixture } from "../testing/fixtures";

const profile = (name: string): GqlRedditorNode | null =>
  JSON.parse(loadGqlFixture(name)).data.redditorInfoByName;

describe("mapGqlUser", () => {
  it("maps spez as the JSON route maps his /about", () => {
    // /user/spez/about as JSON has it, for the same account.
    const json = mapRedditUser({
      kind: "t2",
      data: {
        name: "spez",
        id: "1w72",
        icon_img:
          "https://styles.redditmedia.com/t5_3k30p/styles/profileIcon_uj015iwx9s7g1.png?width=256&height=256&frame=1",
        snoovatar_img: "",
        subreddit: {
          title: "spez",
          public_description: "Reddit CEO",
          banner_img: "",
        },
        created_utc: 1118030400,
        is_employee: true,
        link_karma: 184586,
        comment_karma: 756538,
      },
    });
    const user = mapGqlUser(profile("UserProfile-spez"), "SPEZ");
    expect(user).toEqual(json);
    expect(user).toMatchObject({
      id: rid("user", "spez"),
      // gql's id is the fullname already: no second prefix.
      dedupKey: "t2_1w72",
      handle: "u/spez",
      displayName: "spez",
      avatar:
        "https://styles.redditmedia.com/t5_3k30p/styles/profileIcon_uj015iwx9s7g1.png",
      banner: undefined,
      bio: { markdown: "Reddit CEO", text: "Reddit CEO" },
      createdAt: 1118030400000,
      isAdmin: true,
      postScore: 184586,
      commentScore: 756538,
    });
  });

  it("says when you've blocked them", () => {
    const node = profile("UserProfile-spez");
    expect(mapGqlUser(node, "spez").blocked).toBeUndefined();
    expect(
      mapGqlUser({ ...node, isBlocked: true } as typeof node, "spez").blocked,
    ).toBe(true);
    expect(mapRedditUser({ name: "spez", is_blocked: true }).blocked).toBe(
      true,
    );
  });

  it("maps an old account with no profile: no date, avatar or bio", () => {
    const user = mapGqlUser(profile("UserProfile-noprofile"), "unidan");
    expect(user).toEqual({
      id: rid("user", "Unidan"),
      dedupKey: "t2_3n71t",
      source: "reddit",
      instance: "www.reddit.com",
      username: "Unidan",
      handle: "u/Unidan",
      displayName: undefined,
      avatar: undefined,
      banner: undefined,
      bio: {},
      createdAt: 0,
      isBot: false,
      isAdmin: false,
      postScore: 164836,
      // Sent as 2338471.0.
      commentScore: 2338471,
      ext: { source: "reddit" },
    });
  });

  it("stubs a suspended account from the asked name, as JSON's is_suspended stub", () => {
    const user = mapGqlUser(profile("UserProfile-suspended"), "deepfakes");
    expect(user).toEqual(
      mapRedditUser({
        kind: "t2",
        data: { name: "deepfakes", is_suspended: true },
      }),
    );
    expect(user).toMatchObject({
      username: "deepfakes",
      dedupKey: "t2_deepfakes",
      createdAt: 0,
      postScore: undefined,
      commentScore: undefined,
    });
    // A type Reddit adds later is treated the same.
    expect(mapGqlUser({ __typename: "SomeNewRedditor" }, "deepfakes")).toEqual(
      user,
    );
  });

  it("is not found for a deleted account or none", () => {
    for (const [file, name] of [
      ["UserProfile-deleted", "violentacrez"],
      ["UserProfile-nonexistent", "zq9x7k_no_such_user_janus"],
    ]) {
      expect(() => mapGqlUser(profile(file), name)).toThrow(NotFoundError);
      expect(() => mapGqlUser(profile(file), name)).toThrow("User not found.");
    }
  });

  it("prefers the snoovatar, and takes a banner as a string or {url}", () => {
    const base = profile("UserProfile-spez") as any;
    const withArt = (banner: unknown) =>
      mapGqlUser(
        {
          ...base,
          snoovatarIcon: {
            url: "https://i.redd.it/snoovatar/avatars/x.png?s=1",
          },
          profile: {
            ...base.profile,
            styles: { ...base.profile.styles, profileBanner: banner },
          },
        },
        "spez",
      );
    const user = withArt("https://styles.redditmedia.com/b.png?width=1");
    expect(user.avatar).toBe("https://i.redd.it/snoovatar/avatars/x.png");
    expect(user.banner).toBe("https://styles.redditmedia.com/b.png");
    expect(
      withArt({ url: "https://styles.redditmedia.com/c.png?x" }).banner,
    ).toBe("https://styles.redditmedia.com/c.png");
  });

  it("falls back to the legacy icon when there's no small one", () => {
    const base = profile("UserProfile-spez") as any;
    const user = mapGqlUser(
      {
        ...base,
        profile: {
          ...base.profile,
          styles: { ...base.profile.styles, icon: null },
        },
      },
      "spez",
    );
    expect(user.avatar).toBe(
      "https://styles.redditmedia.com/t5_3k30p/styles/profileIcon_uj015iwx9s7g1.png",
    );
  });
});

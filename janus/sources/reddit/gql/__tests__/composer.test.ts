import { __resetGqlRegistryForTests } from "../operations";
import { gqlPostRequirements } from "../reads/composer";
import { fakeGqlCtx, type FakeRoute } from "../testing/fakeCtx";

beforeEach(() => __resetGqlRegistryForTests());

const community = (info: unknown): FakeRoute => ({
  body: { data: { subredditInfoByName: info } },
});

const read = (route: FakeRoute | string) =>
  gqlPostRequirements(
    fakeGqlCtx({ responses: { PostComposerCommunity: route } }),
    "pics",
  );

describe("gqlPostRequirements", () => {
  it("asks the way Reddit's own composer does, by name", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComposerCommunity: "PostComposerCommunity-synthetic" },
    });
    await expect(gqlPostRequirements(ctx, "pics")).resolves.toEqual({
      flairRequired: true,
      body: "optional",
      maxImages: 10,
      minGalleryImages: 2,
    });
    expect(ctx.calls).toEqual([
      {
        op: "PostComposerCommunity",
        vars: {
          name: "pics",
          includeAllowedPostCapabilities: false,
          includePostingEligibilityCriteria: false,
        },
      },
    ]);
  });

  it("reads the body policy", async () => {
    for (const [policy, body] of [
      ["REQUIRED", "required"],
      ["NOT_ALLOWED", "not_allowed"],
      ["NONE", "optional"],
      ["SOMETHING_NEW", "optional"],
      [null, "optional"],
    ])
      expect(
        await read(
          community({ postRequirements: { bodyRestrictionPolicy: policy } }),
        ),
      ).toMatchObject({ body });
  });

  it("allows one picture where galleries aren't listed, and Reddit's 20 where no limit is", async () => {
    const maxImages = async (info: object) =>
      (await read(community({ postRequirements: {}, ...info })))?.maxImages;
    expect(await maxImages({ allAllowedPostTypes: ["TEXT", "IMAGE"] })).toBe(1);
    expect(await maxImages({ allAllowedPostTypes: ["GALLERY"] })).toBe(20);
    // Reddit left the list out: not a reason to refuse a gallery.
    expect(await maxImages({})).toBe(20);
  });

  it("is null when Reddit says nothing", async () => {
    await expect(read(community(null))).resolves.toBeNull();
    await expect(
      read(community({ postRequirements: null })),
    ).resolves.toBeNull();
  });
});

import { pickLibraryImage, pickLibraryImages } from "../imagePicker";
import { imageTypeProblem } from "../imageTypes";
import { REDDIT_CAPABILITIES } from "../../sources/reddit/capabilities";
import { LEMMY_CAPABILITIES } from "../../sources/lemmy/capabilities";

const mockLaunch = jest.fn();
const mockAsk = jest.fn();
jest.mock("expo-image-picker", () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: "compatible" },
  launchImageLibraryAsync: (o: unknown) => mockLaunch(o),
  requestMediaLibraryPermissionsAsync: () => mockAsk(),
}));

const asset = (n: number, over: object = {}) => ({
  uri: `file:///${n}.jpg`,
  fileName: `IMG_${n}.jpg`,
  mimeType: "image/jpeg",
  width: 40,
  height: 30,
  ...over,
});

beforeEach(() => {
  mockLaunch.mockReset();
  mockAsk.mockReset();
});

describe("picking one image", () => {
  it("asks iOS for a JPEG, since quality alone leaves HEIC as it is", async () => {
    mockLaunch.mockResolvedValue({ canceled: false, assets: [asset(1)] });
    await expect(pickLibraryImage()).resolves.toEqual({
      kind: "picked",
      file: {
        uri: "file:///1.jpg",
        name: "IMG_1.jpg",
        mimeType: "image/jpeg",
        width: 40,
        height: 30,
      },
    });
    const options = mockLaunch.mock.calls[0][0];
    expect(options.preferredAssetRepresentationMode).toBe("compatible");
    expect(options.quality).toBeLessThan(1);
    expect(options.allowsMultipleSelection).toBeUndefined();
  });

  it("never asks for photo access: the system picker needs none", async () => {
    mockLaunch.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickLibraryImage()).resolves.toEqual({ kind: "canceled" });
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it("names a file after its type when iOS gives no name", async () => {
    mockLaunch.mockResolvedValue({
      canceled: false,
      assets: [asset(1, { fileName: null, mimeType: "image/png" })],
    });
    const pick = await pickLibraryImage();
    expect(pick).toMatchObject({ file: { name: "image.png" } });
  });
});

describe("picking several", () => {
  it("keeps the order they were tapped in, and the limit", async () => {
    mockLaunch.mockResolvedValue({
      canceled: false,
      assets: [asset(3), asset(1), asset(2)],
    });
    const files = await pickLibraryImages(2);
    expect(files.map((f) => f.name)).toEqual(["IMG_3.jpg", "IMG_1.jpg"]);
    expect(mockLaunch.mock.calls[0][0]).toMatchObject({
      allowsMultipleSelection: true,
      selectionLimit: 2,
      orderedSelection: true,
    });
  });

  it("is empty when cancelled", async () => {
    mockLaunch.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickLibraryImages(5)).resolves.toEqual([]);
  });
});

describe("imageTypeProblem", () => {
  const file = (mimeType: string) => ({ uri: "f", name: "f", mimeType });

  it("says which type Reddit won't take", () => {
    const types = REDDIT_CAPABILITIES.imageTypes;
    expect(imageTypeProblem(file("image/heic"), types, "Reddit")).toMatch(
      /^Reddit doesn't take HEIC pictures\./,
    );
    for (const ok of ["image/jpeg", "image/PNG", "image/gif", "image/webp"])
      expect(imageTypeProblem(file(ok), types, "Reddit")).toBeUndefined();
  });

  it("leaves it to the instance on Lemmy", () => {
    expect(
      imageTypeProblem(
        file("image/avif"),
        LEMMY_CAPABILITIES.imageTypes,
        "lemmy.world",
      ),
    ).toBeUndefined();
  });
});

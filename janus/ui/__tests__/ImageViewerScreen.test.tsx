import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { ImageViewerScreen } from "../screens/ImageViewerScreen";
import * as Sharing from "expo-sharing";

function renderViewer(images: string[], index = 0) {
  const navigation = { goBack: jest.fn() } as never;
  const route = { params: { images, index } } as never;
  render(<ImageViewerScreen navigation={navigation} route={route} />);
  return { navigation };
}

describe("ImageViewerScreen", () => {
  beforeEach(() => jest.clearAllMocks());

  it("shows a page counter for a gallery", () => {
    renderViewer(["https://a/1.jpg", "https://a/2.jpg", "https://a/3.jpg"], 0);
    expect(screen.getByText("1 / 3")).toBeTruthy();
    // Spoken as "Image 1 of 3", never "1 slash 3".
    expect(screen.getAllByLabelText("Image 1 of 3").length).toBeGreaterThan(0);
  });

  it("shares the current image as a file", async () => {
    renderViewer(["https://a/1.jpg"]);
    fireEvent.press(screen.getByLabelText("Share image"));
    await waitFor(() =>
      expect(Sharing.shareAsync).toHaveBeenCalledWith(
        expect.stringMatching(/^file:\/\//),
        expect.objectContaining({ UTI: "public.image" }),
      ),
    );
  });

  it("says so when the image can't be shared", async () => {
    const { Image } = jest.requireMock("expo-image");
    Image.getCachePathAsync.mockResolvedValueOnce(null);
    renderViewer(["https://a/1.jpg"]);
    fireEvent.press(screen.getByLabelText("Share image"));
    expect(await screen.findByText("Couldn't share the image.")).toBeTruthy();
  });

  it("closes via the close button", () => {
    const { navigation } = renderViewer(["https://a/1.jpg"]);
    fireEvent.press(screen.getByLabelText("Close image viewer"));
    expect((navigation as { goBack: jest.Mock }).goBack).toHaveBeenCalled();
  });

  it("shows the cached feed thumbnail as each page's placeholder", () => {
    const navigation = { goBack: jest.fn() } as never;
    const route = {
      params: {
        images: ["https://a/full.jpg"],
        placeholders: ["https://a/thumb.jpg"],
      },
    } as never;
    render(<ImageViewerScreen navigation={navigation} route={route} />);
    const img = screen.getByLabelText("Image");
    expect(img.props.accessible).toBe(true);
    expect(img.props.accessibilityRole).toBe("image");
    expect(img.props.placeholder).toEqual({ uri: "https://a/thumb.jpg" });
  });

  it("labels pages with alt text when given (A14)", () => {
    const navigation = { goBack: jest.fn() } as never;
    const route = {
      params: { images: ["https://a/1.jpg"], labels: ["A red bicycle"] },
    } as never;
    render(<ImageViewerScreen navigation={navigation} route={route} />);
    expect(screen.getByLabelText("A red bicycle")).toBeTruthy();
  });

  it("the escape gesture closes the viewer", () => {
    const { navigation } = renderViewer(["https://a/1.jpg"]);
    const root = screen.UNSAFE_root.findAll(
      (n: { props: Record<string, unknown> }) =>
        typeof n.props.onAccessibilityEscape === "function",
    )[0];
    root.props.onAccessibilityEscape();
    expect((navigation as { goBack: jest.Mock }).goBack).toHaveBeenCalled();
  });

  it("Save reports success, and a denial with a Settings action (A15)", async () => {
    const MediaLibrary = jest.requireMock("expo-media-library");
    renderViewer(["https://a/1.jpg"]);
    fireEvent.press(screen.getByLabelText("Save image to Photos"));
    expect(await screen.findByText("Saved to Photos")).toBeTruthy();
    expect(screen.getByLabelText("Saved to Photos")).toBeTruthy();
    MediaLibrary.requestPermissionsAsync.mockResolvedValueOnce({
      granted: false,
    });
    fireEvent.press(screen.getByLabelText("Saved to Photos"));
    expect(
      await screen.findByText(
        "Allow Photos access in Settings to save images.",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Settings")).toBeTruthy();
  });
});

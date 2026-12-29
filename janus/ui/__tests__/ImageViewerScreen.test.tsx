import React from "react";
import { Platform } from "react-native";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { ImageViewerScreen } from "../screens/ImageViewerScreen";
import { __setScreenReader } from "../a11y";
import * as links from "../links";
import * as Sharing from "expo-sharing";
import { StatusBar } from "expo-status-bar";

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

  describe("what the poster wrote about the picture", () => {
    const LONG = "Step 3 of 8. " + "Sand along the grain. ".repeat(12);
    function renderWith(details: object, images = ["https://a/1.jpg"]) {
      render(
        <ImageViewerScreen
          navigation={{ goBack: jest.fn() } as never}
          route={{ params: { images, ...details } } as never}
        />,
      );
    }

    it("shows a caption, all of it on a tap", () => {
      renderWith({ captions: [LONG] });
      const caption = () => screen.getByText(LONG.trim());
      expect(caption().props.numberOfLines).toBe(3);
      fireEvent.press(caption());
      expect(caption().props.numberOfLines).toBeUndefined();
    });

    it("opens the link it came with", () => {
      const open = jest.spyOn(links, "openExternal").mockResolvedValue(true);
      renderWith({ links: ["https://shop.example.com/lamp"] });
      fireEvent.press(screen.getByLabelText("Open link: shop.example.com"));
      expect(open).toHaveBeenCalledWith("https://shop.example.com/lamp");
      open.mockRestore();
    });

    it("keeps alt text behind its chip", () => {
      renderWith({ alts: ["A red bicycle"] });
      expect(screen.getByRole("image", { name: "A red bicycle" })).toBeTruthy();
      expect(screen.queryByText("A red bicycle")).toBeNull();
      fireEvent.press(screen.getByText("ALT"));
      expect(screen.getByText("A red bicycle")).toBeTruthy();
    });

    it("words written with a picture in a comment are its caption", () => {
      renderWith({ labels: ["Before the storm"] });
      expect(
        screen.getByText("Before the storm", { includeHiddenElements: true }),
      ).toBeTruthy();
      expect(screen.queryByText("ALT")).toBeNull();
      // VoiceOver hears it once, as the picture's name.
      expect(screen.getAllByLabelText("Before the storm")).toHaveLength(1);
    });

    it.each([
      "gif",
      "emote",
      "img",
      "Image",
      "image 2",
      "IMG_2041",
      "Screenshot_20260114-093000.png",
      "https://i.imgur.com/abc.jpg",
    ])("%s isn't one", (label) => {
      renderWith({ labels: [label] });
      expect(screen.getByLabelText(label)).toBeTruthy();
      expect(
        screen.queryByTestId("media-caption", { includeHiddenElements: true }),
      ).toBeNull();
      expect(screen.queryByText("ALT")).toBeNull();
    });

    it("draws nothing for a page without any", () => {
      renderWith({ captions: ["", "Second"], alts: ["", ""] }, [
        "https://a/1.jpg",
        "https://a/2.jpg",
      ]);
      expect(screen.queryByTestId("media-caption")).toBeNull();
      expect(screen.queryByText("ALT")).toBeNull();
    });
  });

  describe("tapping the picture", () => {
    const tap = () =>
      act(() => fireGestureHandler(getByGestureTestId("zoom-tap"), [{}]));
    const bar = () => screen.getByTestId("image-viewer-bar");

    describe("the status bar", () => {
      afterEach(() => jest.restoreAllMocks());
      const safeTop = (top: number) =>
        jest
          .spyOn(
            jest.requireMock("react-native-safe-area-context"),
            "useSafeAreaInsets",
          )
          .mockReturnValue({ top, bottom: 0, left: 0, right: 0 });
      const status = () => screen.UNSAFE_getByType(StatusBar).props;

      it("goes with the buttons; it's white on the black", () => {
        safeTop(59);
        renderViewer(["https://a/1.jpg"]);
        expect(status()).toMatchObject({ style: "light", hidden: false });
        tap();
        expect(status().hidden).toBe(true);
        tap();
        expect(status().hidden).toBe(false);
      });

      // Hiding it there takes its space away, and the screens move up.
      it.each([
        ["an iPhone without a notch", 20, false],
        ["the same in a call", 40, false],
        ["an iPad", 24, true],
        ["an iPad with more up there", 50, true],
      ])("stays on %s", (_name, top, isPad) => {
        safeTop(top);
        jest
          .spyOn(Platform as unknown as { isPad: boolean }, "isPad", "get")
          .mockReturnValue(isPad);
        renderViewer(["https://a/1.jpg"]);
        tap();
        expect(bar().props.pointerEvents).toBe("none");
        expect(status()).toMatchObject({ style: "light", hidden: false });
      });
    });

    it("puts the buttons away, and back", () => {
      renderViewer(["https://a/1.jpg"]);
      expect(bar().props.pointerEvents).toBe("box-none");
      tap();
      expect(bar().props.pointerEvents).toBe("none");
      tap();
      expect(bar().props.pointerEvents).toBe("box-none");
    });

    it("leaves them alone under VoiceOver", () => {
      renderViewer(["https://a/1.jpg"]);
      act(() => __setScreenReader(true));
      tap();
      expect(bar().props.pointerEvents).toBe("box-none");
    });
  });
});

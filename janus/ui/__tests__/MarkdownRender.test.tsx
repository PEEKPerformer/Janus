/** What the shared markdown renderer draws, beyond the parser's own tests. */
import React from "react";
import { ActionSheetIOS, ScrollView, StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Markdown, displayUrl } from "../components/Markdown";
import * as links from "../links";
import { setImageViewerOpener } from "../imageViewer";
import { __setReduceMotion } from "../motion";

const styleOf = (text: string | RegExp) =>
  StyleSheet.flatten(screen.getByText(text).props.style);

describe("spoilers", () => {
  it("a comment that starts with >! hides it until tapped", () => {
    render(<Markdown source=">!Snape **dies**!< at the end" />);
    expect(screen.queryByText(/Snape/)).toBeNull();
    fireEvent.press(
      screen.getByLabelText("Spoiler, double-tap to reveal", { exact: true }),
    );
    expect(screen.getByText(/Snape/)).toBeTruthy();
    expect(styleOf("dies").fontWeight).toBe("700");
  });

  it("a Lemmy spoiler block shows its title, and opens and closes", () => {
    render(<Markdown source={"::: spoiler The end\n- he dies\n:::\nafter"} />);
    expect(screen.queryByText("he dies")).toBeNull();
    expect(screen.getByText("after")).toBeTruthy();
    const header = screen.getByLabelText("Spoiler: The end");
    expect(header.props.accessibilityState).toEqual({ expanded: false });
    fireEvent.press(header);
    expect(screen.getByText("he dies")).toBeTruthy();
    fireEvent.press(header);
    expect(screen.queryByText("he dies")).toBeNull();
  });

  it("stay hidden in a clamped preview", () => {
    render(
      <Markdown
        source={">!Snape dies!<\n\n::: spoiler T\nsecret\n:::"}
        numberOfLines={3}
      />,
    );
    expect(screen.queryByText(/Snape|secret/)).toBeNull();
  });
});

describe("text", () => {
  it("nests styles: a link in bold is bold and still opens", () => {
    const open = jest.spyOn(links, "openLink").mockResolvedValue(true);
    render(<Markdown source="**see [the docs](https://a.com/x)**" />);
    fireEvent.press(screen.getByText("the docs"));
    expect(open).toHaveBeenCalledWith("https://a.com/x");
    open.mockRestore();
  });

  it("numbers a list from where it starts and nests sub-lists", () => {
    render(<Markdown source={"3. three\n   - sub\n\n4. four"} />);
    expect(screen.getByText("3.")).toBeTruthy();
    expect(screen.getByText("4.")).toBeTruthy();
    expect(screen.getByText("•")).toBeTruthy();
    expect(screen.getByText("sub")).toBeTruthy();
  });

  it("a quote keeps its paragraphs, upright", () => {
    render(<Markdown source={"> one\n>\n> *two*"} />);
    expect(styleOf("one").fontStyle).toBeUndefined();
    expect(styleOf("two").fontStyle).toBe("italic");
  });

  it("cuts a long bare URL down, but not a short one", () => {
    expect(displayUrl("https://a.com/x")).toBe("https://a.com/x");
    const long = `https://www.example.com/${"a".repeat(80)}?b=1`;
    expect(displayUrl(long)).toHaveLength(60);
    expect(displayUrl(long)).toMatch(/^example\.com\/a+…$/);
    // A link's own words are never cut.
    const words =
      "a link whose text goes on for rather longer than sixty characters";
    render(<Markdown source={`[${words}](https://a.com)`} />);
    expect(screen.getByText(words)).toBeTruthy();
  });
});

describe("the long-press menu", () => {
  it("opens in Janus or, if you ask, in the browser", () => {
    const sheet = jest
      .spyOn(ActionSheetIOS, "showActionSheetWithOptions")
      .mockImplementation(() => {});
    const open = jest.spyOn(links, "openLink").mockResolvedValue(true);
    const browser = jest.spyOn(links, "openExternal").mockResolvedValue(true);
    render(<Markdown source="r/pics" />);
    fireEvent(screen.getByText("r/pics"), "longPress");
    const [{ options }, choose] = sheet.mock.calls[0];
    expect(options).toEqual([
      "Open link",
      "Open in browser",
      "Copy link",
      "Share link",
      "Cancel",
    ]);
    const url = "https://www.reddit.com/r/pics";
    choose(0);
    expect(open).toHaveBeenCalledWith(url);
    choose(1);
    expect(browser).toHaveBeenCalledWith(url);
    choose(4); // Cancel
    for (const spy of [sheet, open, browser]) spy.mockRestore();
  });
});

describe("pictures in the text", () => {
  const viewer = jest.fn();
  beforeEach(() => {
    viewer.mockClear();
    setImageViewerOpener(viewer);
  });
  afterEach(() => setImageViewerOpener(null));

  it("a bare image URL on its own line is the picture, and opens in the viewer", () => {
    const url = "https://preview.redd.it/a.png?width=640&s=x";
    render(<Markdown source={`before\n\n${url}\n\nafter`} />);
    expect(screen.queryByText(/preview\.redd/)).toBeNull();
    fireEvent.press(screen.getByLabelText("Open image: Image"));
    expect(viewer.mock.calls[0][0]).toEqual([url]);
  });

  it("so is one inside a quote or a list item", () => {
    render(
      <Markdown
        source={"> ![a](https://a.com/a.png)\n\n- ![b](https://a.com/b.png)"}
      />,
    );
    expect(screen.getByLabelText("Open image: a")).toBeTruthy();
    expect(screen.getByLabelText("Open image: b")).toBeTruthy();
  });

  it("a GIF has no header, just the GIF", () => {
    render(<Markdown source="lol ![gif](https://i.giphy.com/a.webp)" />);
    expect(screen.getByText("lol")).toBeTruthy();
    expect(screen.getByLabelText("Open image: GIF")).toBeTruthy();
    expect(screen.queryByLabelText(/Hide image/)).toBeNull();
  });

  it("an emote sits in the line, larger when it's the whole comment", () => {
    const sob = "![emote](https://a.com/sob.gif)";
    const width = () =>
      StyleSheet.flatten(screen.getByLabelText("sob emoji").props.style).width;
    render(<Markdown source={`no ${sob}`} />);
    const inline = width();
    screen.rerender(<Markdown source={sob} />);
    expect(width()).toBeGreaterThan(inline * 1.5);
  });

  it("nothing moves under Reduce Motion, emotes included", () => {
    __setReduceMotion(true);
    render(
      <Markdown
        source={
          "![gif](https://i.giphy.com/a.webp)\n\n![emote](https://a.com/sob.gif)"
        }
      />,
    );
    const gif = screen.getByLabelText("Open image: GIF").children[0] as any;
    expect(gif.props.autoplay).toBe(false);
    expect(screen.getByLabelText("sob emoji").props.autoplay).toBe(false);
    screen.unmount();
    __setReduceMotion(undefined);
  });

  it("a linked picture follows its link", () => {
    const open = jest.spyOn(links, "openLink").mockResolvedValue(true);
    render(
      <Markdown source="[![cat](https://a.com/s.png)](https://a.com/story)" />,
    );
    fireEvent.press(screen.getByLabelText("Open link: cat"));
    expect(open).toHaveBeenCalledWith("https://a.com/story");
    open.mockRestore();
  });

  it("one that won't load says so and offers the browser", () => {
    const browser = jest.spyOn(links, "openExternal").mockResolvedValue(true);
    render(<Markdown source="![cat](https://a.com/gone.png)" />);
    const picture = screen.getByLabelText("Open image: cat");
    fireEvent(picture.children[0] as never, "error");
    fireEvent.press(screen.getByText(/cat didn't load/));
    expect(browser).toHaveBeenCalledWith("https://a.com/gone.png");
    browser.mockRestore();
  });

  it("a pictrs copy that won't resize falls back to the original", () => {
    const url = "https://hexbear.net/pictrs/image/abc.png";
    render(<Markdown source={`![cat](${url})`} />);
    const src = () =>
      (screen.getByLabelText("Open image: cat").children[0] as any).props.source
        .uri;
    expect(src()).toContain("thumbnail=");
    fireEvent(
      screen.getByLabelText("Open image: cat").children[0] as never,
      "error",
    );
    expect(src()).toBe(url);
  });

  it("remembers a picture's shape for the next time it's drawn", () => {
    const url = "https://a.com/tall.png";
    const ratio = () =>
      StyleSheet.flatten(
        (screen.getByLabelText("Open image: t").children[0] as any).props.style,
      ).aspectRatio;
    const first = render(<Markdown source={`![t](${url})`} />);
    fireEvent(
      screen.getByLabelText("Open image: t").children[0] as never,
      "load",
      { source: { width: 600, height: 800 } },
    );
    expect(ratio()).toBe(0.75);
    first.unmount();
    render(<Markdown source={`![t](${url})`} />);
    expect(ratio()).toBe(0.75);
  });

  it("draws a small GIF at its own size from the start the next time", () => {
    const gif = "https://i.giphy.com/small.webp";
    const maxWidth = () =>
      StyleSheet.flatten(screen.getByLabelText("Open image: GIF").props.style)
        .maxWidth;
    const first = render(<Markdown source={`![gif](${gif})`} />);
    expect(maxWidth()).toBeGreaterThan(200);
    fireEvent(
      screen.getByLabelText("Open image: GIF").children[0] as never,
      "load",
      { source: { width: 200, height: 113 } },
    );
    expect(maxWidth()).toBe(200);
    first.unmount();
    render(<Markdown source={`![gif](${gif})`} />);
    expect(maxWidth()).toBe(200);
  });

  it("believes a small width in the address before anything has loaded", () => {
    const url = "https://preview.redd.it/s.gif?width=146&height=110&s=x";
    render(<Markdown source={`![gif](${url})`} />);
    expect(
      StyleSheet.flatten(screen.getByLabelText("Open image: GIF").props.style)
        .maxWidth,
    ).toBe(146);
  });

  it("an unresolved media id is a quiet word, not a dead link", () => {
    render(<Markdown source="![img](abc123)" />);
    const chip = screen.getByLabelText("Image: unavailable");
    expect(chip.props.accessibilityRole).toBeUndefined();
  });
});

describe("code and wide tables, which scroll sideways", () => {
  it.each([
    ["code", "```\nnpm test\n```"],
    ["a wide table", "|a|b|c|d|\n|-|-|-|-|\n|1|2|3|4|"],
  ])("%s leaves the status bar tap to the list it's in", (_name, source) => {
    render(<Markdown source={source} />);
    expect(screen.UNSAFE_getByType(ScrollView).props).toMatchObject({
      horizontal: true,
      scrollsToTop: false,
      // Nothing to scroll: a drag on it is the comment's swipe.
      alwaysBounceHorizontal: false,
    });
  });
});

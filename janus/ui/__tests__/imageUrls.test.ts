import {
  aspectFromUrl,
  directImageUrl,
  isAnimatedImage,
  isRedditImage,
} from "../imageUrls";

describe("directImageUrl", () => {
  it.each([
    "https://i.redd.it/abc.jpeg",
    "https://preview.redd.it/abc.png?width=1080&format=png&auto=webp&s=f00",
    "https://cf.preview.redd.it/abc.jpg?s=1",
    "https://media.redd.it/v1/abc",
    "https://i.imgur.com/abc.PNG",
    "https://hexbear.net/pictrs/image/1b2c.webp",
    "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fa.b%2Fc.png",
    "https://pbs.twimg.com/media/Abc?format=jpg&name=large",
    "http://example.com/a/b.gif#frame",
  ])("%s is a picture, query and all", (url) => {
    expect(directImageUrl(url)).toBe(url);
  });

  it.each([
    "https://example.com/story",
    "https://example.com/view?file=cat.png",
    "https://v.redd.it/abc123",
    "https://i.imgur.com/abc.gifv",
    "https://example.com/clip.mp4",
    "https://preview.redd.it/abc.gif?format=mp4&s=1",
    "https://en.wikipedia.org/wiki/File:Cat.jpg",
    "https://github.com/a/b/blob/main/logo.png",
    "https://www.dropbox.com/s/abc/cat.png?dl=0",
    "https://www.reddit.com/r/pics/comments/abc/cat.png",
    "https://i.redd.it/",
    "cat.png",
    "https://example.com/a b.png",
  ])("%s is not", (url) => {
    expect(directImageUrl(url)).toBeNull();
  });

  it("unwraps Reddit's media page and Giphy's pages", () => {
    expect(
      directImageUrl(
        "https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fabc.jpg",
      ),
    ).toBe("https://i.redd.it/abc.jpg");
    expect(directImageUrl("https://giphy.com/gifs/happy-cat-3oEjI6S")).toBe(
      "https://i.giphy.com/3oEjI6S.webp",
    );
    expect(directImageUrl("https://giphy.com/gifs/3oEjI6S")).toBe(
      "https://i.giphy.com/3oEjI6S.webp",
    );
  });
});

describe("image URL facts", () => {
  it("knows which pictures move and which are Reddit's", () => {
    expect(isAnimatedImage("https://i.redd.it/a.gif?s=1")).toBe(true);
    expect(isAnimatedImage("https://i.giphy.com/a.webp")).toBe(true);
    expect(isAnimatedImage("https://i.redd.it/a.jpg")).toBe(false);
    expect(isRedditImage("https://preview.redd.it/a.jpg?s=1")).toBe(true);
    expect(isRedditImage("https://i.imgur.com/a.jpg")).toBe(false);
  });

  it("reads the shape Reddit puts in the query", () => {
    expect(
      aspectFromUrl("https://preview.redd.it/a.jpg?width=200&height=100&s=1"),
    ).toBe(2);
    expect(aspectFromUrl("https://preview.redd.it/a.jpg?width=200")).toBe(
      undefined,
    );
  });
});

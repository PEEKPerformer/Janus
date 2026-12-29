import {
  commentShareUrl,
  postShareUrl,
  hostname,
  isHttpUrl,
  openLink,
  setInAppUrlRouter,
} from "../links";
import { setImageViewerOpener } from "../imageViewer";
import * as Toast from "../components/Toast";
import { mapLemmyPost, mapLemmyComment } from "../../sources/lemmy/mappers";
import {
  lemmyListFixture,
  lemmyCommentsFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { Comment } from "../../core/model";
import { mapPost } from "../../sources/reddit/mappers/post";
import { listingFixture } from "../../sources/reddit/__fixtures__/redditSamples";

describe("isHttpUrl / hostname", () => {
  it("validates http(s) urls and extracts the host", () => {
    expect(isHttpUrl("https://example.com/x")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(hostname("https://www.reddit.com/r/aww")).toBe("reddit.com");
  });
});

describe("postShareUrl", () => {
  it("builds a reddit permalink URL", () => {
    const redditPost = mapPost(listingFixture.data.children[0]);
    const url = postShareUrl(redditPost);
    expect(url.startsWith("https://www.reddit.com/")).toBe(true);
  });

  it("uses the Lemmy ap_id as the canonical share URL", () => {
    const lemmyPost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
    const apId = lemmyPost.ext.source === "lemmy" ? lemmyPost.ext.apId : "";
    expect(postShareUrl(lemmyPost)).toBe(apId);
  });
});

describe("openLink (in-app routing before the browser)", () => {
  afterEach(() => setInAppUrlRouter(null));

  it("a URL the registered router handles never reaches the browser", async () => {
    const router = jest.fn(async () => true);
    setInAppUrlRouter(router);
    await expect(
      openLink("https://reddit.com/r/churning/comments/abc/x/"),
    ).resolves.toBe(true);
    expect(router).toHaveBeenCalledTimes(1);
  });

  it("router declining falls through to normal link handling", async () => {
    setInAppUrlRouter(jest.fn(async () => false));
    // ftp is outside the allowed schemes, so openExternal refuses → false:
    // proves the fall-through happened rather than the router swallowing it.
    await expect(openLink("ftp://example.com")).resolves.toBe(false);
  });

  it("a throwing router is treated as a decline, not an error", async () => {
    setInAppUrlRouter(
      jest.fn(async () => {
        throw new Error("nav not ready");
      }),
    );
    await expect(openLink("ftp://example.com")).resolves.toBe(false);
  });
});

describe("openLink: pictures, relative paths, dead ends", () => {
  afterEach(() => {
    setInAppUrlRouter(null);
    setImageViewerOpener(null);
  });

  it("a link to a picture opens the image viewer, not the browser", async () => {
    const viewer = jest.fn();
    const router = jest.fn(async () => false);
    setImageViewerOpener(viewer);
    setInAppUrlRouter(router);
    const url = "https://preview.redd.it/a.png?width=640&s=abc";
    await expect(openLink(url)).resolves.toBe(true);
    expect(viewer.mock.calls[0][0]).toEqual([url]);
    expect(router).not.toHaveBeenCalled();
  });

  it("a relative Reddit path is routed as the address it means", async () => {
    const router = jest.fn(async () => true);
    setInAppUrlRouter(router);
    await openLink("/r/pics/wiki/index");
    expect(router).toHaveBeenCalledWith(
      "https://www.reddit.com/r/pics/wiki/index",
    );
  });

  it("says so when nothing can open it", async () => {
    const toast = jest.spyOn(Toast, "showToast");
    await expect(openLink("tel:123")).resolves.toBe(false);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Couldn't open that link" }),
    );
    toast.mockRestore();
  });
});

describe("commentShareUrl (T6)", () => {
  it("builds the Reddit comment permalink", () => {
    const c = {
      source: "reddit",
      instance: "www.reddit.com",
      id: "reddit:www.reddit.com:comment:c1",
      permalinkRoute: {
        kind: "post",
        params: { permalink: "/r/aww/comments/abc/x/c1/" },
      },
      ext: { source: "reddit" },
    } as unknown as Comment;
    expect(commentShareUrl(c)).toBe(
      "https://www.reddit.com/r/aww/comments/abc/x/c1/",
    );
  });

  it("uses the Lemmy comment ap_id, else the home-instance comment page", () => {
    const c = mapLemmyComment(
      lemmyCommentsFixture.comments[0],
      "lemmy:lemmy.world:post:1" as never,
      "lemmy.world",
    );
    const apId = c.ext.source === "lemmy" ? c.ext.apId : "";
    expect(commentShareUrl(c)).toBe(apId);
    const noAp = { ...c, ext: { ...c.ext, apId: "" } } as Comment;
    expect(commentShareUrl(noAp)).toMatch(
      /^https:\/\/lemmy\.world\/comment\/\d+$/,
    );
  });
});

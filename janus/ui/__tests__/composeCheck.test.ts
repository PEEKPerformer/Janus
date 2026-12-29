/** What stands between a new post and Post, and the pictures' own data. */
import type { PostRequirements } from "../../core/model";
import type { PostDraft } from "../../app/drafts";
import {
  bodyWithImages,
  draftImages,
  imagesFromDraft,
  moveImage,
  uploadStatusText,
  type ComposeImage,
} from "../screens/compose/imageList";
import {
  postProblem,
  webAddress,
  type PostFacts,
} from "../screens/compose/postCheck";

const image = (over: Partial<ComposeImage> = {}): ComposeImage => ({
  key: `k${Math.random()}`,
  status: "done",
  upload: { url: "https://i/1", source: "reddit", instance: "www.reddit.com" },
  ...over,
});

const facts = (over: Partial<PostFacts> = {}): PostFacts => ({
  community: "r/pics",
  kind: "self",
  title: "A title",
  body: "",
  link: "",
  images: [],
  maxImages: 20,
  bodyBusy: false,
  limits: {
    title: 300,
    postBody: 100,
    comment: 1,
    message: 1,
    reportReason: 1,
  },
  flair: { count: 0 },
  ...over,
});

const asks = (over: Partial<PostRequirements>): PostRequirements => ({
  flairRequired: false,
  body: "optional",
  maxImages: 20,
  minGalleryImages: 2,
  ...over,
});

describe("webAddress", () => {
  it("takes an address with or without its https://", () => {
    expect(webAddress(" https://example.com/a?b ")).toBe(
      "https://example.com/a?b",
    );
    expect(webAddress("example.com")).toBe("https://example.com");
    expect(webAddress("news.example.co.uk/x-y?z=1#t")).toBe(
      "https://news.example.co.uk/x-y?z=1#t",
    );
  });

  it("turns down what no browser would open", () => {
    for (const no of [
      "",
      "not-a-url",
      "two words.com",
      "javascript:alert(1)",
      "mailto:a@b.com",
      "3.14",
      "https://",
    ])
      expect([no, webAddress(no)]).toEqual([no, undefined]);
  });
});

describe("postProblem: a post that isn't finished keeps Post off", () => {
  const message = (over: Partial<PostFacts>) => {
    const p = postProblem(facts(over));
    expect(p?.unfinished).toBe(true);
    return p?.message;
  };

  it("names the first thing missing", () => {
    expect(message({ community: undefined, title: "" })).toBe(
      "Choose a community to post to.",
    );
    expect(message({ title: "  " })).toBe("Add a title to post.");
    expect(message({ kind: "link" })).toBe("Add the link to post.");
    expect(message({ kind: "link", link: "nope" })).toBe(
      "That link isn't a web address.",
    );
    expect(message({ kind: "image" })).toBe("Choose an image to post.");
    expect(message({ title: "x".repeat(301) })).toBe(
      "The title is 1 character too long.",
    );
    expect(message({ body: "x".repeat(102) })).toBe(
      "The text is 2 characters too long.",
    );
    expect(message({ bodyBusy: true })).toMatch(/image in your text/);
  });

  it("waits for uploads, and says which way they went wrong", () => {
    const kind = "image" as const;
    const up = image({ status: "uploading", upload: undefined });
    const bad = image({ status: "failed", upload: undefined });
    expect(message({ kind, images: [image(), up, up] })).toBe(
      "Waiting for 2 images to upload.",
    );
    expect(message({ kind, images: [image(), up, bad] })).toBe(
      "1 image didn't upload. Try again, or remove it.",
    );
    expect(postProblem(facts({ kind, images: [image()] }))).toBeNull();
  });

  it("only what the kind of post uses can hold it up", () => {
    expect(
      postProblem(
        facts({ link: "nope", images: [image({ status: "failed" })] }),
      ),
    ).toBeNull();
  });
});

describe("postProblem: what the community asks is said when Post is pressed", () => {
  const asked = (over: Partial<PostFacts>) => {
    const p = postProblem(facts(over));
    expect(p?.unfinished ?? false).toBe(false);
    return p && [p.about, p.message];
  };

  it("a flair, when there's one to pick", () => {
    const need = asks({ flairRequired: true });
    expect(asked({ asks: need, flair: { count: 3 } })).toEqual([
      "flair",
      "r/pics needs a flair on every post. Choose one.",
    ]);
    expect(asked({ asks: need, flair: { count: 3, id: "f" } })).toBeNull();
    // Only its moderators may set one: nothing the author can do.
    expect(asked({ asks: need, flair: { count: 0 } })).toBeNull();
  });

  it("text, or none", () => {
    expect(
      asked({ asks: asks({ body: "not_allowed" }), body: "Some" }),
    ).toEqual([
      "body",
      "r/pics doesn't allow text in posts. Remove it to post.",
    ]);
    expect(asked({ asks: asks({ body: "required" }) })).toEqual([
      "body",
      "r/pics wants some text in a text post.",
    ]);
    // About text posts only.
    expect(
      asked({
        asks: asks({ body: "required" }),
        kind: "link",
        link: "https://a.b/c",
      }),
    ).toBeNull();
  });

  it("how many images", () => {
    const kind = "image" as const;
    const three = [image(), image(), image()];
    expect(asked({ kind, images: three, maxImages: 1 })).toEqual([
      "images",
      "r/pics takes one image per post. Remove the others.",
    ]);
    expect(asked({ kind, images: three, maxImages: 2 })).toEqual([
      "images",
      "r/pics takes up to 2 images. Remove 1.",
    ]);
    const least = asks({ minGalleryImages: 4 });
    expect(asked({ kind, images: three, asks: least })).toEqual([
      "images",
      "r/pics wants at least 4 images in a gallery.",
    ]);
    // One image isn't a gallery.
    expect(asked({ kind, images: [image()], asks: least })).toBeNull();
  });
});

describe("the pictures of a draft", () => {
  const file = { uri: "file:///a.jpg", name: "a.jpg", mimeType: "image/jpeg" };

  it("come back as they were: uploaded, or to be uploaded", () => {
    const kept = draftImages([
      image({ file, text: "One" }),
      image({ file, status: "uploading", upload: undefined }),
      image({ file, status: "failed", upload: undefined, error: "x" }),
    ]);
    // Through storage, as drafts go.
    const back = imagesFromDraft({
      title: "",
      body: "",
      ts: 1,
      images: JSON.parse(JSON.stringify(kept)),
    });
    expect(back.map((i) => [i.status, i.text, i.file?.uri])).toEqual([
      ["done", "One", file.uri],
      ["waiting", undefined, file.uri],
      ["waiting", undefined, file.uri],
    ]);
    expect(new Set(back.map((i) => i.key)).size).toBe(3);
  });

  it("include the one an older draft kept in its link", () => {
    const old: PostDraft = {
      title: "pic",
      body: "",
      kind: "image",
      url: "https://lemmy.ml/pictrs/image/x.png",
      imageDeleteToken: "tok",
      imageInstance: "lemmy.ml",
      imageAlt: "A cat",
      ts: 1,
    };
    expect(imagesFromDraft(old)).toEqual([
      {
        key: expect.any(String),
        status: "done",
        text: "A cat",
        upload: {
          url: old.url,
          deleteToken: "tok",
          source: "lemmy",
          instance: "lemmy.ml",
        },
      },
    ]);
    expect(imagesFromDraft({ ...old, kind: "link" })).toEqual([]);
  });

  it("move, and stop at the ends", () => {
    const abc = ["a", "b", "c"].map((key) => ({ key }));
    const keys = (key: string, by: number) =>
      moveImage(abc, key, by)
        .map((i) => i.key)
        .join("");
    expect(keys("c", -1)).toBe("acb");
    expect(keys("c", -2)).toBe("cab");
    expect(keys("a", 1)).toBe("bac");
    expect(keys("a", -1)).toBe("abc");
    expect(keys("c", 5)).toBe("abc");
    expect(keys("nope", 1)).toBe("abc");
  });
});

describe("bodyWithImages (Lemmy)", () => {
  const at = (url: string, text?: string) =>
    image({ text, upload: { url, source: "lemmy", instance: "l" } });

  it("puts the other pictures under the text, with their descriptions", () => {
    expect(
      bodyWithImages("Hello\n", [
        at("https://l/2", "A [red] cat\nasleep"),
        at("https://l/3"),
      ]),
    ).toBe("Hello\n\n![A (red) cat asleep](https://l/2)\n\n![](https://l/3)");
    expect(bodyWithImages("", [at("https://l/2")])).toBe("![](https://l/2)");
    expect(bodyWithImages("Only text", [])).toBe("Only text");
  });
});

describe("uploadStatusText", () => {
  const up = image({ status: "uploading" });
  it("sums up what VoiceOver should hear", () => {
    expect(uploadStatusText([up])).toBe("Uploading image");
    expect(uploadStatusText([up, up, image()])).toBe("Uploading 2 images");
    expect(uploadStatusText([image()])).toBe("Image uploaded");
    expect(uploadStatusText([image(), image()])).toBe("2 images uploaded");
    expect(
      uploadStatusText([image({ status: "failed", error: "Too large" })]),
    ).toBe("Upload failed. Too large");
    expect(uploadStatusText([image({ status: "waiting" })])).toBeNull();
    expect(uploadStatusText([])).toBeNull();
  });
});

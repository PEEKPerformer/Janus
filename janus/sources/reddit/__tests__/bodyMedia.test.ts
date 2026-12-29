import { bodyText, redrawBody, resolveBodyMedia } from "../mappers/bodyMedia";
import { flattenRedditComments } from "../mappers/comment";
import { mapPost } from "../mappers/post";
import { rid } from "../mappers/shared";
import { htmlToMarkdown } from "../shredditPage";
import { mapGqlComments } from "../gql/mappers/comment";
import { mapGqlPost } from "../gql/mappers/post";
import { loadGqlFixture } from "../gql/testing/fixtures";

const gqlFixtureData = (name: string) => JSON.parse(loadGqlFixture(name)).data;

// media_metadata as JSON sends it beside a body.
const metadata = {
  abc123: {
    status: "valid",
    e: "Image",
    m: "image/png",
    p: [{ u: "https://preview.redd.it/abc123.png?width=108&amp;s=a", x: 108 }],
    s: { u: "https://preview.redd.it/abc123.png?width=960&amp;s=x", x: 960 },
  },
  spin: {
    status: "valid",
    e: "AnimatedImage",
    m: "image/gif",
    s: { gif: "https://i.redd.it/spin.gif", mp4: "https://x/spin.mp4" },
  },
  "giphy|G1": {
    e: "AnimatedImage",
    t: "giphy",
    s: { gif: "https://external-preview.redd.it/g1.gif?s=x" },
  },
  "emote|free_emotes_pack|sob": {
    e: "AnimatedImage",
    t: "emoji",
    s: { gif: "https://www.redditstatic.com/emotes/free_emotes_pack/sob.gif" },
  },
  "emote|t5_2th52|4271": {
    e: "Image",
    t: "sticker",
    s: { u: "https://preview.redd.it/packs/4271.png?s=y" },
  },
};

describe("media tokens", () => {
  it("become images: a caption as alt, 'gif' for what moves", () => {
    expect(resolveBodyMedia("look ![img](abc123) here", metadata)).toBe(
      "look ![](https://preview.redd.it/abc123.png?width=960&s=x) here",
    );
    expect(resolveBodyMedia('![img](abc123 "my [old] cat")', metadata)).toBe(
      "![my  old  cat](https://preview.redd.it/abc123.png?width=960&s=x)",
    );
    expect(resolveBodyMedia('![gif](spin "round")', metadata)).toBe(
      "![gif](https://i.redd.it/spin.gif)",
    );
  });

  it("a Giphy GIF loads from Reddit's copy, else from Giphy as an image", () => {
    expect(resolveBodyMedia("![gif](giphy|G1|downsized)", metadata)).toBe(
      "![gif](https://external-preview.redd.it/g1.gif?s=x)",
    );
    expect(resolveBodyMedia("![gif](giphy|ZZ9)")).toBe(
      "![gif](https://i.giphy.com/ZZ9.webp)",
    );
  });

  it("emotes say so, and read as their name when Reddit sends no picture", () => {
    expect(
      resolveBodyMedia(
        "no ![gif](emote|free_emotes_pack|sob)![img](emote|t5_2th52|4271)",
        metadata,
      ),
    ).toBe(
      "no ![emote](https://www.redditstatic.com/emotes/free_emotes_pack/sob.gif)" +
        "![emote](https://preview.redd.it/packs/4271.png?s=y)",
    );
    expect(
      resolveBodyMedia(
        "![gif](emote|free_emotes_pack|sob) ![img](emote|t5_2th52|4271)",
      ),
    ).toBe(":sob: :emote:");
  });

  it("an asset Reddit doesn't list leaves a word, never a dead chip", () => {
    expect(resolveBodyMedia("a ![img](nope) b", metadata)).toBe(
      "a *[image]* b",
    );
    expect(resolveBodyMedia("![video](nope)")).toBe("*[video]*");
  });

  it("leaves ordinary markdown, and code, alone", () => {
    for (const s of [
      "[a link](abc123)",
      "![img](https://example.com/a.png)",
      "    ![img](abc123)",
      "```\n![img](abc123)\nhttps://i.redd.it/a.png\n```",
      "plain",
    ])
      expect(resolveBodyMedia(s, metadata)).toBe(s);
  });
});

describe("image URLs on a line of their own", () => {
  it("are the picture, keeping their signed query", () => {
    const url = "https://preview.redd.it/x1.jpeg?width=4032&format=pjpg&s=ab";
    expect(resolveBodyMedia(`Hi\n\n${url}\n\nbye`)).toBe(
      `Hi\n\n![](${url})\n\nbye`,
    );
    for (const host of ["i", "cf.preview", "media", "external-preview"])
      expect(resolveBodyMedia(`https://${host}.redd.it/x1.png`)).toBe(
        `![](https://${host}.redd.it/x1.png)`,
      );
    expect(resolveBodyMedia("https://i.redd.it/x1.gif")).toBe(
      "![gif](https://i.redd.it/x1.gif)",
    );
  });

  it("a link to one keeps its text as the caption", () => {
    expect(
      resolveBodyMedia("[Before](https://preview.redd.it/x1.png?s=1)"),
    ).toBe("![Before](https://preview.redd.it/x1.png?s=1)");
    expect(
      resolveBodyMedia("[https://i.redd.it/a.png](https://i.redd.it/a.png)"),
    ).toBe("![](https://i.redd.it/a.png)");
  });

  it("stay links mid-sentence, for clips, and on other sites", () => {
    for (const s of [
      "see https://i.redd.it/x1.png for it",
      "https://v.redd.it/abc",
      "https://i.redd.it/x1.mp4",
      "https://example.com/a.png",
    ])
      expect(resolveBodyMedia(s)).toBe(s);
  });

  it("a video inside a self post is a link that says so", () => {
    const url = "https://reddit.com/link/1abc/video/v2z/player";
    expect(resolveBodyMedia(url)).toBe(`[Video](${url})`);
  });
});

describe("a body redrawn after an edit", () => {
  const written = [
    'look ![img](abc123 "my cat") and ![gif](spin)![gif](giphy|G1)',
    "![img](emote|t5_2th52|4271) ha",
    "![video](clip)",
  ].join("\n");
  const before = bodyText(written, null, {
    ...metadata,
    clip: { page: "https://www.reddit.com/link/x/video/clip/player" },
  });

  it("keeps the pictures the comment already showed", () => {
    // The answer to an edit: the new text, and none of its assets.
    const saved = bodyText(`edit: ${written}`);
    expect(saved.text).toContain("*[image]*");
    expect(redrawBody(`edit: ${written}`, [before, saved])).toBe(
      `edit: ${before.text}`,
    );
    // Moved to another line, with a new caption.
    expect(redrawBody('new\n![img](abc123 "a cat")', [before])).toBe(
      "new\n![a cat](https://preview.redd.it/abc123.png?width=960&s=x)",
    );
  });

  it("takes from the answer what the comment didn't have", () => {
    const markdown = "now with ![img](abc123)";
    expect(
      redrawBody(markdown, [
        bodyText("now ![img](gone) with"),
        bodyText(markdown, null, metadata),
      ]),
    ).toBe("now with ![](https://preview.redd.it/abc123.png?width=960&s=x)");
  });

  it("draws what needs no asset: a Giphy GIF, an image's URL on its line", () => {
    expect(redrawBody("![gif](giphy|New1)\nhttps://i.redd.it/x.png", [])).toBe(
      "![gif](https://i.giphy.com/New1.webp)\n![](https://i.redd.it/x.png)",
    );
  });
});

describe("every route's bodies", () => {
  const post = rid("post", "t3_p");

  it("JSON comments and self posts, keeping the source for an edit", () => {
    const [c] = flattenRedditComments(
      [
        {
          kind: "t1",
          data: {
            name: "t1_c",
            author: "a",
            body: "![gif](giphy|G1)",
            media_metadata: metadata,
          },
        },
      ],
      post,
    ).comments;
    expect(c.body).toMatchObject({
      text: "![gif](https://external-preview.redd.it/g1.gif?s=x)",
      markdown: "![gif](giphy|G1)",
    });
    const p = mapPost({
      data: {
        name: "t3_p",
        author: "a",
        subreddit: "pics",
        permalink: "/r/pics/comments/p/x/",
        is_self: true,
        selftext: "one\n\n![img](abc123)",
        media_metadata: metadata,
      },
    });
    expect(p.body.text).toContain("![](https://preview.redd.it/abc123.png");
    // In the text already: not a gallery on top of it.
    expect(p.media).toEqual([]);
  });

  it("the app API's comments: Giphy and uploads", () => {
    const { commentForest } = gqlFixtureData(
      "PostComments-politics-top-crafted",
    ).postInfoById;
    const texts = mapGqlComments(commentForest.trees, {
      postId: post,
    }).comments.map((c) => c.body.text ?? "");
    expect(texts).toContain(
      "![gif](https://external-preview.redd.it/NnqHe0abDJDveBESpzlBSD5t17CkaXnU9aV9YXAqwjU.gif?auto=webp&s=b8b6ea9a88fcd16534306606a935a67034d0e700)",
    );
    expect(texts.some((t) => /^!\[\]\(https:\/\/i\.redd\.it\//.test(t))).toBe(
      true,
    );
    expect(texts.join("\n")).not.toMatch(/!\[(img|gif)\]\((?!https)/);
  });

  it("the app API's self posts, whose video links to its player page", () => {
    const texts = (gqlFixtureData("PostsByIds-profile").postsInfoByIds as any[])
      .filter((n) => n?.content?.richtextMedia?.length)
      .map((n) => [n.id.slice(3), mapGqlPost(n).body.text]);
    const all = texts.map(([, t]) => t).join("\n");
    const [id] = texts.find(([, t]) => t!.includes("/video/"))!;
    expect(all).toContain(
      `[Video](https://www.reddit.com/link/${id}/video/v3crs8lt1dzg1/player)`,
    );
  });

  it("the web page's HTML, linked pictures and tables included", () => {
    expect(
      bodyText(
        htmlToMarkdown(
          `<p>Look:</p><figure><a href="https://preview.redd.it/a.png?s=1&amp;w=2"><img src="https://preview.redd.it/a.png?s=1&amp;w=2" alt="x"></a></figure>`,
        ),
      ).text,
    ).toBe("Look:\n\n![](https://preview.redd.it/a.png?s=1&w=2)");
    expect(
      htmlToMarkdown(
        `<p>lol <img src="https://www.redditstatic.com/x/emotes/pack/sob.gif"></p>`,
      ),
    ).toBe("lol ![emote](https://www.redditstatic.com/x/emotes/pack/sob.gif)");
    expect(
      htmlToMarkdown(
        `<table><thead><tr><th>Name</th><th>Cost</th></tr></thead><tbody><tr><td><strong>A</strong></td><td>1|2</td></tr></tbody></table>`,
      ),
    ).toBe("| Name | Cost |\n| --- | --- |\n| **A** | 1\\|2 |");
  });
});

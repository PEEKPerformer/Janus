import * as Sharing from "expo-sharing";

import { parseAppUrl, unwrapLiveContainerUrl } from "../deepLinks";
import { planShare, takeSharedItems } from "../shareInto";

describe("parseAppUrl (janus://)", () => {
  it("parses the quick-action links", () => {
    expect(parseAppUrl("janus://compose")).toEqual({ kind: "compose" });
    expect(parseAppUrl("janus://inbox")).toEqual({ kind: "inbox" });
    expect(parseAppUrl("janus://search")).toEqual({ kind: "search" });
    expect(parseAppUrl("janus://plane?pack=1")).toEqual({
      kind: "plane",
      pack: true,
    });
    expect(parseAppUrl("janus://plane")).toEqual({
      kind: "plane",
      pack: false,
    });
  });

  it("parses fallback quick-action types without a url", () => {
    expect(parseAppUrl("janus://shortcut/com.janus.client.inbox")).toEqual({
      kind: "inbox",
    });
    expect(parseAppUrl("janus://shortcut/com.janus.client.plane")).toEqual({
      kind: "plane",
      pack: true,
    });
    expect(parseAppUrl("janus://shortcut/unknown")).toBeNull();
  });

  it("parses the rest and ignores what isn't ours", () => {
    expect(parseAppUrl("janus://messages")).toEqual({ kind: "messages" });
    expect(parseAppUrl("janus://search?q=hello%20world")).toEqual({
      kind: "search",
      query: "hello world",
    });
    expect(parseAppUrl("janus://settings/notifications")).toEqual({
      kind: "notificationSettings",
    });
    expect(parseAppUrl("janus://expo-sharing")).toEqual({ kind: "shared" });
    expect(
      parseAppUrl("janus://compose?url=https%3A%2F%2Fa.b%2Fc&title=Hi"),
    ).toEqual({
      kind: "compose",
      url: "https://a.b/c",
      title: "Hi",
    });
    expect(
      parseAppUrl("janus://open?url=https%3A%2F%2Fwww.reddit.com%2Fr%2Fpics"),
    ).toEqual({
      kind: "web",
      url: "https://www.reddit.com/r/pics",
    });
    expect(parseAppUrl("janus://open?url=javascript:alert(1)")).toBeNull();
    expect(parseAppUrl("https://www.reddit.com/r/pics")).toBeNull();
    expect(parseAppUrl("janus://oauth/callback")).toBeNull();
    expect(parseAppUrl("exp+janus://expo-development-client")).toBeNull();
  });

  it("unwraps LiveContainer's open-url wrapper", () => {
    const inner = "janus://inbox/open?account=a&id=b";
    const b64 = Buffer.from(inner).toString("base64");
    expect(unwrapLiveContainerUrl(`livecontainer://open-url?url=${b64}`)).toBe(
      inner,
    );
    expect(
      parseAppUrl(`livecontainer2://open-url?url=${encodeURIComponent(b64)}`),
    ).toMatchObject({
      kind: "notification",
      accountId: "a",
      notificationId: "b",
    });
    expect(unwrapLiveContainerUrl("janus://inbox")).toBe("janus://inbox");
  });
});

describe("planShare", () => {
  const url = (value: string) => ({ value, shareType: "url" });
  const text = (value: string) => ({ value, shareType: "text" });

  it("opens Reddit and Lemmy links in Janus", () => {
    expect(
      planShare([url("https://www.reddit.com/r/pics/comments/abc/x/")]),
    ).toEqual({
      kind: "open",
      url: "https://www.reddit.com/r/pics/comments/abc/x/",
    });
    expect(planShare([url("https://lemmy.world/post/123")])).toEqual({
      kind: "open",
      url: "https://lemmy.world/post/123",
    });
  });

  it("turns any other link into a Link post, titled by shared text", () => {
    expect(planShare([url("https://example.com/article")])).toEqual({
      kind: "compose",
      url: "https://example.com/article",
    });
    expect(
      planShare([text("A great article"), url("https://example.com/a")]),
    ).toEqual({
      kind: "compose",
      url: "https://example.com/a",
      title: "A great article",
    });
  });

  it("turns text into a text post, or a link post when it holds a link", () => {
    expect(planShare([text("  some thoughts\nmore  ")])).toEqual({
      kind: "compose",
      text: "some thoughts\nmore",
    });
    expect(planShare([text("https://example.com/x")])).toEqual({
      kind: "compose",
      url: "https://example.com/x",
    });
    expect(planShare([text("Look at this https://example.com/x.")])).toEqual({
      kind: "compose",
      url: "https://example.com/x",
      title: "Look at this",
    });
    expect(planShare([text("see https://www.reddit.com/r/pics")])).toEqual({
      kind: "open",
      url: "https://www.reddit.com/r/pics",
    });
  });

  it("puts what's under the first line under the link", () => {
    expect(
      planShare([
        text("The headline\nThe first paragraph.\n\nThe second."),
        url("https://example.com/a"),
      ]),
    ).toEqual({
      kind: "compose",
      url: "https://example.com/a",
      title: "The headline",
      text: "The first paragraph.\n\nThe second.",
    });
    // Some apps repeat the link in the text.
    expect(
      planShare([
        text("The headline https://example.com/a"),
        url("https://example.com/a"),
      ]),
    ).toEqual({
      kind: "compose",
      url: "https://example.com/a",
      title: "The headline",
    });
  });

  it("keeps a bracket that belongs to the address, and only that one", () => {
    const link = (said: string) => planShare([text(said)]);
    expect(link("https://en.wikipedia.org/wiki/Janus_(god)")).toEqual({
      kind: "compose",
      url: "https://en.wikipedia.org/wiki/Janus_(god)",
    });
    expect(link("Two faces (https://example.com/a).")).toEqual({
      kind: "compose",
      url: "https://example.com/a",
      title: "Two faces",
    });
  });

  it("a longer text with a link in it stays a text, whole", () => {
    const long = `${"Some thoughts on this. ".repeat(20)}See https://example.com/a for more.`;
    expect(planShare([text(long)])).toEqual({ kind: "compose", text: long });
  });

  it("ignores empty and file payloads", () => {
    expect(planShare([])).toBeNull();
    expect(planShare([text("   ")])).toBeNull();
    expect(
      planShare([{ value: "file:///x.png", shareType: "image" }]),
    ).toBeNull();
  });

  it("takes the payload once (read, then cleared)", () => {
    (Sharing.getSharedPayloads as jest.Mock).mockReturnValueOnce([
      url("https://a.b/"),
    ]);
    expect(takeSharedItems()).toEqual([url("https://a.b/")]);
    expect(Sharing.clearSharedPayloads).toHaveBeenCalledTimes(1);
    expect(takeSharedItems()).toEqual([]);
    expect(Sharing.clearSharedPayloads).toHaveBeenCalledTimes(1);
  });
});

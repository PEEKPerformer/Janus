/**
 * Reddit post edit (W33) and the spoiler flag on submit (W34).
 */
import { RedditAdapter } from "../reddit-adapter";
import type { RedditTransport } from "../transport";
import { rid } from "../mappers/shared";
import { buildId } from "../../../core/ids";
import { postCommentsFixture } from "../__fixtures__/redditSamples";

const account = {
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "alice",
  }),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "alice",
  isGuest: false,
};

function adapterWith(route: (url: string, body?: any) => any) {
  const calls: { url: string; body?: any }[] = [];
  const transport = {
    request: async (url: string, opts?: { body?: unknown }) => {
      calls.push({ url, body: opts?.body });
      return route(url, opts?.body);
    },
  } as unknown as RedditTransport;
  const adapter = new RedditAdapter({
    transport,
    account,
    auth: { modhash: "mh" },
    sleep: async () => {},
  });
  return { adapter, calls };
}

const selfThing = postCommentsFixture[0].data.children[0];

function route(url: string) {
  if (url.includes("/api/editusertext"))
    return { json: { errors: [], data: { things: [selfThing] } } };
  if (url.includes("/comments/")) return postCommentsFixture;
  if (url.includes("/api/submit"))
    return { json: { errors: [], data: { name: "t3_new" } } };
  return {};
}

describe("RedditAdapter.editPost (W33)", () => {
  it("edits the self text only, without a refetch", async () => {
    const { adapter, calls } = adapterWith(route);
    const post = await adapter.editPost({
      id: rid("post", "t3_abc100"),
      markdown: "new body",
      title: "ignored — Reddit titles are fixed",
    });
    expect(calls.map((c) => c.url)).toEqual([
      expect.stringContaining("/api/editusertext"),
    ]);
    expect(calls[0].body).toMatchObject({
      thing_id: "t3_abc100",
      text: "new body",
    });
    expect(post.id).toBe(rid("post", "t3_abc100"));
  });

  it("reads the post back when www answers with its rendered thing", async () => {
    // www's "api-html" render: no name, title or body to map.
    const rendered = {
      kind: "t3",
      data: { id: "t3_abc100", content: "&lt;div&gt;…&lt;/div&gt;" },
    };
    const { adapter, calls } = adapterWith((url) =>
      url.includes("/api/editusertext")
        ? { json: { errors: [], data: { things: [rendered] } } }
        : route(url),
    );
    const post = await adapter.editPost({
      id: rid("post", "t3_abc100"),
      markdown: "new body",
    });
    expect(calls.map((c) => c.url)[1]).toContain("/comments/");
    expect(post.id).toBe(rid("post", "t3_abc100"));
    expect(post.title).toBe("A self post about & things");
  });

  it("toggles NSFW and spoiler through their own endpoints, then refetches", async () => {
    const { adapter, calls } = adapterWith(route);
    await adapter.editPost({
      id: rid("post", "t3_abc"),
      nsfw: true,
      spoiler: false,
    });
    const urls = calls.map((c) => c.url);
    expect(urls[0]).toContain("/api/marknsfw");
    expect(urls[1]).toContain("/api/unspoiler");
    expect(urls[2]).toContain("/comments/");
    expect(calls[0].body).toEqual({ id: "t3_abc" });
  });
});

describe("RedditAdapter.submitPost spoiler (W34)", () => {
  it("sends spoiler=true only when asked", async () => {
    const { adapter, calls } = adapterWith(route);
    const sr = buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "community",
      nativeId: "pics",
    });
    await adapter.submitPost({
      communityId: sr,
      title: "t",
      kind: "self",
      spoiler: true,
    });
    await adapter.submitPost({ communityId: sr, title: "t", kind: "self" });
    const submits = calls.filter((c) => c.url.includes("/api/submit"));
    expect(submits[0].body.spoiler).toBe("true");
    expect(submits[1].body.spoiler).toBeUndefined();
  });
});

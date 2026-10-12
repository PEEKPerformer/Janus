/**
 * Lemmy post edit (W33), image alt text (W14) and user search (W30).
 */
import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import { lid } from "../mappers";
import { InstanceMismatchError } from "../../../core/adapter";
import { lemmyListFixture } from "../__fixtures__/lemmySamples";

function adapterWith(routes: Record<string, any>) {
  const calls: { url: string; body?: any; method?: string }[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    calls.push({
      url,
      body: init?.body ? JSON.parse(init.body) : undefined,
      method: init?.method,
    });
    for (const [frag, res] of Object.entries(routes)) {
      if (url.includes(frag)) return typeof res === "function" ? res() : res;
    }
    throw new Error(`unexpected url ${url}`);
  };
  const adapter = new LemmyAdapter({
    instance: "lemmy.world",
    fetchJson,
    jwt: "JWT",
    account: {
      id: lid("lemmy.world", "user", 1),
      source: "lemmy",
      instance: "lemmy.world",
      username: "me",
      isGuest: false,
    },
  });
  return { adapter, calls };
}

const postView = lemmyListFixture.posts[0];

describe("LemmyAdapter.editPost (W33)", () => {
  it("PUTs only the changed fields, with the title as `name`", async () => {
    const { adapter, calls } = adapterWith({
      "/post": { post_view: postView },
    });
    const post = await adapter.editPost({
      id: lid("lemmy.world", "post", 42),
      title: "New title",
      nsfw: true,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].body).toEqual({
      post_id: 42,
      name: "New title",
      nsfw: true,
    });
    expect(post.source).toBe("lemmy");
  });

  it("sends body and url (an empty url clears the link)", async () => {
    const { adapter, calls } = adapterWith({
      "/post": { post_view: postView },
    });
    await adapter.editPost({
      id: lid("lemmy.world", "post", 42),
      markdown: "hello",
      url: "",
    });
    expect(calls[0].body).toEqual({ post_id: 42, body: "hello", url: "" });
  });

  it("refuses a post from another instance", async () => {
    const { adapter, calls } = adapterWith({ "/": {} });
    await expect(
      adapter.editPost({ id: lid("lemmy.ml", "post", 1), title: "x" }),
    ).rejects.toBeInstanceOf(InstanceMismatchError);
    expect(calls).toHaveLength(0);
  });
});

describe("LemmyAdapter.submitPost alt text (W14)", () => {
  it("sends alt_text with an image url", async () => {
    const { adapter, calls } = adapterWith({
      "/post": { post_view: postView },
    });
    await adapter.submitPost({
      communityId: lid("lemmy.world", "community", 3),
      title: "Cat",
      kind: "image",
      url: "https://lemmy.world/pictrs/image/cat.png",
      altText: "  A sleeping cat ",
    });
    expect(calls[0].body.alt_text).toBe("A sleeping cat");
  });

  it("omits alt_text when there is no url or no text", async () => {
    const { adapter, calls } = adapterWith({
      "/post": { post_view: postView },
    });
    await adapter.submitPost({
      communityId: lid("lemmy.world", "community", 3),
      title: "Text",
      kind: "self",
      altText: "ignored",
    });
    expect(calls[0].body.alt_text).toBeUndefined();
  });
});

describe("LemmyAdapter user search (W30)", () => {
  it("maps `users` and ranks them TopAll", async () => {
    const { adapter, calls } = adapterWith({
      "/search": {
        users: [
          {
            person: {
              id: 9,
              name: "bob",
              local: false,
              actor_id: "https://lemmy.ml/u/bob",
              avatar: "https://lemmy.ml/a.png",
            },
            counts: {},
          },
        ],
      },
    });
    const page = await adapter.search("bo", "users", { limit: 5 });
    expect(calls[0].url).toContain("type_=Users");
    expect(calls[0].url).toContain("sort=TopAll");
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      username: "bob",
      handle: "bob@lemmy.ml",
      avatar: "https://lemmy.ml/a.png",
    });
  });
});

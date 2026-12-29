import { RedditAdapter } from "../reddit-adapter";
import {
  RedditTransport,
  type HttpResponse,
  type LowLevelFetch,
} from "../transport";

const SHARE = "https://www.reddit.com/r/aww/s/Ab12Cd";
const THREAD = "https://www.reddit.com/r/aww/comments/abc123/a_cat/k9z/?s=1";

function adapterWith(
  answer: (method: string) => Partial<HttpResponse> & { body?: string },
) {
  const calls: string[] = [];
  const fetchImpl: LowLevelFetch = async (url, req) => {
    calls.push(`${req.method} ${url}`);
    const { body = "", ...res } = answer(req.method);
    return {
      ok: true,
      status: 200,
      statusText: "",
      url,
      headers: { get: () => null },
      text: async () => body,
      json: async () => JSON.parse(body),
      ...res,
    };
  };
  const transport = new RedditTransport({ fetchImpl, userAgent: "test-ua" });
  return { adapter: new RedditAdapter({ transport }), calls };
}

describe("resolveShareLink", () => {
  it("is where the redirect ends, asked once and without the page", async () => {
    const { adapter, calls } = adapterWith(() => ({ url: THREAD }));
    await expect(adapter.resolveShareLink(SHARE)).resolves.toBe(THREAD);
    await expect(adapter.resolveShareLink(SHARE)).resolves.toBe(THREAD);
    expect(calls).toEqual([`HEAD ${SHARE}`]);
  });

  it("asks again for a sticky, which moves on to the next one", async () => {
    const { adapter, calls } = adapterWith(() => ({ url: THREAD }));
    const sticky = "https://www.reddit.com/r/aww/about/sticky?num=1";
    await expect(adapter.resolveShareLink(sticky)).resolves.toBe(THREAD);
    await adapter.resolveShareLink(sticky);
    expect(calls).toHaveLength(2);
  });

  it("a refused HEAD falls back to the page's canonical address", async () => {
    const { adapter, calls } = adapterWith((method) =>
      method === "HEAD"
        ? { ok: false, status: 403 }
        : {
            body:
              '<html><link rel="canonical" ' +
              'href="https://www.reddit.com/r/aww/comments/abc123/a_cat/"></html>',
          },
    );
    await expect(adapter.resolveShareLink(SHARE)).resolves.toBe(
      "https://www.reddit.com/r/aww/comments/abc123/a_cat/",
    );
    expect(calls).toEqual([`HEAD ${SHARE}`, `GET ${SHARE}`]);
  });

  it("is null when Reddit won't say", async () => {
    const { adapter } = adapterWith(() => ({
      url: "https://www.reddit.com/login/",
    }));
    await expect(adapter.resolveShareLink(SHARE)).resolves.toBeNull();
  });
});

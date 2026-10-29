import { NotAuthenticatedError } from "../../core/errors";
import { mintTokenInBrowser } from "../redditBrowser";

/** A bridge answering the mint with `answer`, recording what was sent. */
function bridge(
  answer: { status: number; text: string },
  csrf: string | null = "csrf-abc",
) {
  const sent: { url: string; init: unknown }[] = [];
  return {
    sent,
    fetch: async (url: string, init: unknown) => {
      sent.push({ url, init });
      return answer;
    },
    csrfToken: async () => csrf ?? undefined,
  };
}

describe("mintTokenInBrowser", () => {
  it("posts the page's csrf to /svc/shreddit/token and reads the body's token", async () => {
    const b = bridge({ status: 200, text: '{"token":"tok.en.x","expires":1}' });
    await expect(mintTokenInBrowser(b)).resolves.toBe("tok.en.x");
    expect(b.sent).toEqual([
      {
        url: "https://www.reddit.com/svc/shreddit/token",
        init: {
          method: "POST",
          body: JSON.stringify({ csrf_token: "csrf-abc" }),
          headers: { "Content-Type": "application/json" },
        },
      },
    ]);
  });

  it("sends an empty csrf when the page has none", async () => {
    const b = bridge({ status: 400, text: "" }, null);
    await expect(mintTokenInBrowser(b)).resolves.toBeUndefined();
    expect(JSON.parse((b.sent[0].init as { body: string }).body)).toEqual({
      csrf_token: "",
    });
  });

  it("is undefined for a refusal or a body with no token", async () => {
    await expect(
      mintTokenInBrowser(bridge({ status: 403, text: '{"token":"x"}' })),
    ).resolves.toBeUndefined();
    await expect(
      mintTokenInBrowser(bridge({ status: 200, text: "<html>" })),
    ).resolves.toBeUndefined();
    await expect(
      mintTokenInBrowser(bridge({ status: 200, text: '{"token":""}' })),
    ).resolves.toBeUndefined();
  });

  it("passes the bridge's signed-out refusal on, sending nothing", async () => {
    const fetch = jest.fn();
    await expect(
      mintTokenInBrowser({
        fetch,
        csrfToken: () =>
          Promise.reject(new NotAuthenticatedError("Signed out.")),
      }),
    ).rejects.toBeInstanceOf(NotAuthenticatedError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

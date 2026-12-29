/**
 * A community Reddit won't show answers 403 or 404 with the reason in the
 * body. That is about the community: it must reach the user as what it is,
 * and must not count against the host that said it.
 */
import {
  ForbiddenError,
  GatedContentError,
  NotFoundError,
} from "../../../core/errors";
import { rid } from "../mappers/shared";
import { RedditAdapter } from "../reddit-adapter";
import { isFinal } from "../routeMarks";
import { __resetRoutesForTests, isRouteCooling } from "../routes";
import { RedditTransport } from "../transport";

beforeEach(() => __resetRoutesForTests());

/** An adapter over the real transport, every answer `status` + `body`. */
function answering(status: number, body: unknown) {
  const urls: string[] = [];
  const transport = new RedditTransport(
    {
      fetchImpl: async (url) => {
        urls.push(url);
        const text = typeof body === "string" ? body : JSON.stringify(body);
        return {
          ok: status < 300,
          status,
          statusText: "",
          url,
          headers: { get: () => null },
          text: async () => text,
          json: async () => JSON.parse(text),
        };
      },
      delay: async () => {},
    },
    { maxRetries: 0 },
  );
  const account = {
    id: rid("user", "me"),
    source: "reddit" as const,
    instance: "www.reddit.com",
    username: "me",
    isGuest: false,
  };
  const adapter = new RedditAdapter({ transport, account });
  const open = () =>
    adapter
      .getFeed({ communityId: rid("community", "sekrit") }, {})
      .catch((e) => e);
  return { open, urls, account };
}

const COOLED = ["www", "oauth", "old", "page"] as const;

it("a quarantined community's 403 carries its warning to the opt-in screen", async () => {
  const { open, urls } = answering(403, {
    reason: "quarantined",
    message: "Forbidden",
    quarantine_message: "Dedicated to shocking content.",
    error: 403,
  });
  const e = await open();
  expect(e).toBeInstanceOf(GatedContentError);
  expect(e).toMatchObject({
    communityName: "sekrit",
    warning: "Dedicated to shocking content.",
    optInKind: "quarantine",
  });
  expect(urls).toHaveLength(1);
});

it("a gated one's too", async () => {
  const e = await answering(403, {
    reason: "gated",
    interstitial_warning_message: "Are you sure?",
  }).open();
  expect(e).toMatchObject({ warning: "Are you sure?", optInKind: "gated" });
});

it.each([
  [403, "private", ForbiddenError, "Private community"],
  [403, "gold_only", ForbiddenError, "Premium community"],
  [404, "banned", NotFoundError, "Banned community"],
] as const)("%s %s says so", async (status, reason, type, title) => {
  const e = await answering(status, { reason, error: status }).open();
  expect(e).toBeInstanceOf(type);
  expect(e.advice.title).toBe(title);
  expect(e.advice.detail).toContain("r/sekrit");
  expect(isFinal(e)).toBe(true);
});

it("opening a private community again and again turns no route off", async () => {
  const { open, urls, account } = answering(403, { reason: "private" });
  for (let i = 0; i < 4; i++) await open();
  // One request each: another host would say the same.
  expect(urls).toHaveLength(4);
  for (const route of COOLED)
    expect(isRouteCooling(account.id, "listing", route)).toBe(false);
});

it("a refusal with no reason is still the host's, and tries the next", async () => {
  for (const body of [
    { message: "Forbidden", error: 403 },
    "<html>no</html>",
  ]) {
    __resetRoutesForTests();
    const { open, urls } = answering(403, body);
    const e = await open();
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e.advice).toBeUndefined();
    expect(urls.length).toBeGreaterThan(1);
  }
});

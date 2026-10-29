import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/**
 * Settings → About → "Capture Reddit pages and app data": fetch the
 * signed-in reddit.com pages the app can't sample from a developer machine
 * (home, the notifications inbox, saved, messages) exactly as the app
 * receives them, plus the app API answers only a signed-in session sees
 * (account, subscriptions, inbox, saved, upvoted), bundle them into one
 * text file, and hand it to the share sheet. Used to build and repair the
 * HTML readers (sources/reddit/shredditPage.ts) and the app API mappers
 * (sources/reddit/gql/) when Reddit changes a shape.
 *
 * The file holds the user's own pages (their feed, inbox, saved items), so
 * the share sheet is the only way out: nothing is uploaded. It never holds
 * a token: only answers are kept, never requests, and anything shaped like
 * a token is blanked anyway.
 */

export interface CapturePage {
  label: string;
  path: string;
}

/** The pages worth sampling for `username` (signed in). */
export function capturePages(username: string): CapturePage[] {
  const u = encodeURIComponent(username);
  return [
    { label: "home", path: "/" },
    { label: "home-feed partial", path: "/svc/shreddit/feeds/home-feed" },
    {
      label: "notifications partial",
      path: "/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial",
    },
    { label: "messages", path: "/message/inbox/" },
    { label: "saved", path: `/user/${u}/saved/` },
    { label: "profile comments", path: `/user/${u}/comments/` },
    { label: "popular", path: "/r/popular/" },
  ];
}

/** The app API ops to capture (gql/index.ts GQL_CAPTURE_OPS), as entries. */
export function captureGqlOps(ops: readonly string[]): CapturePage[] {
  return ops.map((op) => ({ label: "app API", path: op }));
}

export interface CaptureResult {
  page: CapturePage;
  html?: string;
  error?: string;
}

/** What the app API side of a capture needs: its ops and how to ask one. */
export interface GqlCapture {
  ops: readonly string[];
  fetch: (op: string) => Promise<string>;
}

/**
 * A JWT (header.payload.signature, both halves base64 JSON, so "eyJ"): a
 * token_v2 a page or an answer happened to carry. Plain base64 JSON in a
 * page isn't one and stays.
 */
const JWT = /eyJ[\w-]*\.eyJ[\w-]*\.[\w-]*/g;

/** One text file: a header per page or answer, then its body (or the error). */
export function captureBundle(
  results: CaptureResult[],
  now: Date = new Date(),
): string {
  const answers = results.filter((r) => r.page.label === "app API").length;
  const pages = results.length - answers;
  const parts = [
    `Janus Reddit page capture, ${now.toISOString()}`,
    answers ? `${pages} pages, ${answers} app API answers` : `${pages} pages`,
  ];
  for (const r of results)
    parts.push(
      `\n\n===== ${r.page.label} ${r.page.path} =====\n` +
        (r.html !== undefined
          ? `${r.html.length} chars\n\n${r.html}`
          : `ERROR ${r.error ?? "unknown"}`),
    );
  return parts.join("\n").replace(JWT, "<token>");
}

/**
 * Fetch every page, then every app API answer, one at a time so the
 * request budget paces them. A failure is kept in place as its message.
 */
export async function captureResults(
  fetchPage: (path: string) => Promise<string>,
  username: string,
  gql?: GqlCapture,
): Promise<CaptureResult[]> {
  const results: CaptureResult[] = [];
  const take = async (page: CapturePage, get: () => Promise<string>) => {
    try {
      results.push({ page, html: await get() });
    } catch (e) {
      results.push({
        page,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  };
  for (const page of capturePages(username))
    await take(page, () => fetchPage(page.path));
  if (gql)
    for (const page of captureGqlOps(gql.ops))
      await take(page, () => gql.fetch(page.path));
  return results;
}

/**
 * Capture every page (and, signed in, every app API answer), write the
 * bundle to the cache folder, and open the share sheet on it. Resolves with
 * how many came back.
 */
export async function captureAndShare(
  fetchPage: (path: string) => Promise<string>,
  username: string,
  gql?: GqlCapture,
): Promise<{ ok: number; total: number }> {
  const results = await captureResults(fetchPage, username, gql);
  const file = new File(
    Paths.cache,
    `reddit-capture-${Date.now().toString(36)}.txt`,
  );
  file.write(captureBundle(results));
  if (await Sharing.isAvailableAsync())
    await Sharing.shareAsync(file.uri, {
      mimeType: "text/plain",
      UTI: "public.plain-text",
    });
  return {
    ok: results.filter((r) => r.html !== undefined).length,
    total: results.length,
  };
}

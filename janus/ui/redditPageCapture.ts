import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/**
 * Settings → About → "Capture Reddit pages": fetch the signed-in reddit.com
 * pages the app can't sample from a developer machine (home, the
 * notifications inbox, saved, messages) exactly as the app receives them,
 * bundle them into one text file, and hand it to the share sheet. Used to
 * build and repair the HTML readers (sources/reddit/shredditPage.ts) when
 * Reddit changes its markup or blocks another JSON endpoint.
 *
 * The file holds the user's own pages (their feed, inbox, saved items), so
 * the share sheet is the only way out: nothing is uploaded.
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

/** One text file: a header per page, then its HTML (or the error). */
export function captureBundle(
  results: { page: CapturePage; html?: string; error?: string }[],
  now: Date = new Date(),
): string {
  const parts = [
    `Janus Reddit page capture, ${now.toISOString()}`,
    `${results.length} pages`,
  ];
  for (const r of results)
    parts.push(
      `\n\n===== ${r.page.label} ${r.page.path} =====\n` +
        (r.html !== undefined
          ? `${r.html.length} chars\n\n${r.html}`
          : `ERROR ${r.error ?? "unknown"}`),
    );
  return parts.join("\n");
}

/**
 * Fetch every page (one at a time, so the request budget paces them), write
 * the bundle to the cache folder, and open the share sheet on it. Resolves
 * with how many pages came back.
 */
export async function captureAndShare(
  fetchPage: (path: string) => Promise<string>,
  username: string,
): Promise<{ ok: number; total: number }> {
  const pages = capturePages(username);
  const results: { page: CapturePage; html?: string; error?: string }[] = [];
  for (const page of pages) {
    try {
      results.push({ page, html: await fetchPage(page.path) });
    } catch (e) {
      results.push({
        page,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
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
    total: pages.length,
  };
}

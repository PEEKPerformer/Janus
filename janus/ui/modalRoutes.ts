/**
 * The routes JanusApp presents as modals. iOS stacks whatever is opened from
 * one as a page sheet, which starts below the status bar, but the safe-area
 * insets are the window's: a header there would pad for a status bar that
 * isn't over it.
 */
export const MODAL_ROUTES: ReadonlySet<string> = new Set([
  "Compose",
  "ImageViewer",
  "Reel",
]);

/** Is the route `key` a plain screen opened over a modal one? */
export function isStackedOnModal(
  routes: readonly { key: string; name: string }[] | undefined,
  key: string | undefined,
): boolean {
  const i = routes?.findIndex((r) => r.key === key) ?? -1;
  if (i < 0 || MODAL_ROUTES.has(routes![i].name)) return false;
  return routes!.slice(0, i).some((r) => MODAL_ROUTES.has(r.name));
}

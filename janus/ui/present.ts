import { Share } from "react-native";

/**
 * Presenting iOS's own screens (the share sheet, the file and photo pickers,
 * a Safari sheet) from something in one of ours.
 *
 * A Sheet runs its action once its <Modal> has left the React tree, but iOS
 * takes the modal's view controller down a moment later. What is presented
 * in between goes up on that controller and is gone with it: nothing shows,
 * and the picker's or share sheet's promise never settles. So a presenter
 * waits until the last sheet has been closed for {@link SETTLE_MS}.
 */
const SETTLE_MS = 350;

let closedAt = -Infinity;

/** A sheet's modal has just left the tree (Sheet.tsx). */
export function noteSheetClosed(now: number = Date.now()): void {
  closedAt = now;
}

/** Run `show` as soon as iOS can be handed a screen: now, unless a sheet just closed. */
export function present<T>(show: () => Promise<T>): Promise<T> {
  const left = closedAt + SETTLE_MS - Date.now();
  return left > 0
    ? new Promise<void>((resolve) => setTimeout(resolve, left)).then(show)
    : show();
}

/** The share sheet. Resolves when it's closed, shared or not. */
export function shareLink(content: {
  url: string;
  message?: string;
}): Promise<void> {
  return present(() => Share.share(content)).then(
    () => {},
    () => {},
  );
}

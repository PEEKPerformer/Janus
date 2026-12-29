/**
 * A pull-to-refresh that fails over posts still on screen: a toast says so,
 * with Retry (or the wait, when the server is rate-limiting).
 */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";

import { refreshFailureToast } from "../../screens/feed/useRefreshFailure";
import { FeedScreen } from "../../screens/FeedScreen";
import { ToastProvider } from "../../components/Toast";
import { SettingsProvider } from "../../SettingsContext";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import { __resetFirstRunForTests, updateFirstRun } from "../../../app/firstRun";
import { ForbiddenError, RateLimitError } from "../../../core/errors";
import { RequestDeferredError } from "../../../core/requestBudget";
import { AggregateFeedError, type SourceFailure } from "../../feedFailures";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import type { Post } from "../../../core/model";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "../testUtils";

const posts: Post[] = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);

describe("refreshFailureToast", () => {
  it("offers Retry, except under a rate limit, which gives the wait", () => {
    const retry = jest.fn();
    const plain = refreshFailureToast(new ForbiddenError(), retry);
    expect(plain.message).toBe("Couldn't refresh. Showing earlier posts.");
    plain.action!.onPress();
    expect(retry).toHaveBeenCalledTimes(1);

    const limited = refreshFailureToast(new RateLimitError(90), retry);
    expect(limited.message).toBe(
      "Rate-limited by the server. Try again in about 2 minutes.",
    );
    expect(limited.action).toBeUndefined();
    expect(refreshFailureToast(new RateLimitError(), retry).message).toBe(
      "Rate-limited by the server. Try again in a minute.",
    );
  });

  it("a request our own budget held back wasn't refused by a server: Retry", () => {
    const every = (...errors: Error[]) =>
      new AggregateFeedError(
        errors.map((error) => ({ error }) as SourceFailure),
      );
    const actionFor = (e: Error) => refreshFailureToast(e, () => {}).action;
    const held = new RequestDeferredError(90);
    expect(actionFor(held)?.label).toBe("Retry");
    expect(actionFor(every(held, held))?.label).toBe("Retry");
    expect(actionFor(every(held, new RateLimitError(90)))).toBeUndefined();
  });
});

describe("FeedScreen", () => {
  beforeEach(() => {
    __resetFirstRunForTests();
    updateFirstRun({ status: "legacy" });
  });

  function renderFeed(getFeed: () => Promise<{ items: Post[] }>) {
    return renderWithAdapters(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <ToastProvider>
          <FeedScreen
            navigation={{ ...mockNavigation, isFocused: () => true } as any}
            route={mockRoute(undefined) as any}
          />
        </ToastProvider>
      </SettingsProvider>,
      {
        adapters: makeAdapters({ lemmy: { getFeed } }),
        initialSource: "lemmy",
      },
    );
  }

  it("keeps the posts, says the refresh failed, and Retry tries again", async () => {
    let failing = false;
    const getFeed = jest.fn(async () => {
      if (failing) throw new ForbiddenError();
      return { items: posts, nextCursor: "c2" };
    });
    renderFeed(getFeed);
    await screen.findByText("A local image post");
    failing = true;
    await act(async () => screen.UNSAFE_getByType(FlashList).props.onRefresh());
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(
      screen.getByText("Couldn't refresh. Showing earlier posts."),
    ).toBeTruthy();
    failing = false;
    const before = getFeed.mock.calls.length;
    await act(async () => fireEvent.press(screen.getByLabelText("Retry")));
    expect(getFeed.mock.calls.length).toBe(before + 1);
  });

  it("retrying from the error screen shows the skeleton, not an empty feed", async () => {
    let failing = true;
    renderFeed(() =>
      failing
        ? Promise.reject(new ForbiddenError())
        : new Promise<{ items: Post[] }>(() => {}),
    );
    await screen.findByTestId("error-view");
    failing = false;
    await act(async () => fireEvent.press(screen.getByLabelText("Retry")));
    expect(screen.getByTestId("skeleton-post")).toBeTruthy();
    expect(screen.queryByText("Nothing here yet")).toBeNull();
  });
});

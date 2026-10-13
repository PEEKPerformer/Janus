import React from "react";
import { act, render } from "@testing-library/react-native";

import { AdapterProvider } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import {
  HISTORY_START_DELAY_MS,
  HistoryAffinityService,
} from "../HistoryAffinityService";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import {
  __resetHistoryAffinity,
  loadHistoryRanking,
} from "../../app/historyAffinity";
import { makeAdapters } from "./testUtils";

afterEach(() => __resetHistoryAffinity());

function renderService(historyFrequent: boolean) {
  const getUserContent = jest.fn(async () => ({
    items: [
      {
        title: "mine",
        community: {
          id: "reddit:www.reddit.com:community:rust",
          name: "rust",
          handle: "r/rust",
        },
        createdAt: Date.now(),
        isNSFW: false,
      },
    ],
  }));
  const adapters = makeAdapters({
    reddit: {
      account: {
        id: "reddit:www.reddit.com:user:me",
        source: "reddit",
        instance: "www.reddit.com",
        username: "me",
        isGuest: false,
      } as never,
      getUserContent: getUserContent as never,
    },
  });
  render(
    <AdapterProvider adapters={adapters}>
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, historyFrequent }}>
        <HistoryAffinityService />
      </SettingsProvider>
    </AdapterProvider>,
  );
  return { getUserContent };
}

describe("HistoryAffinityService", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("learns a signed-in account's history shortly after it appears", async () => {
    const { getUserContent } = renderService(true);
    expect(getUserContent).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(HISTORY_START_DELAY_MS + 1);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(getUserContent).toHaveBeenCalledWith(
      "reddit:www.reddit.com:user:me",
      "overview",
      expect.objectContaining({ limit: 100 }),
    );
    expect(loadHistoryRanking(Date.now()).map((c) => c.name)).toEqual(["rust"]);
  });

  it("does nothing with 'Use my post history for Frequent' off", async () => {
    const { getUserContent } = renderService(false);
    await act(async () => {
      jest.advanceTimersByTime(HISTORY_START_DELAY_MS * 10);
    });
    expect(getUserContent).not.toHaveBeenCalled();
  });
});

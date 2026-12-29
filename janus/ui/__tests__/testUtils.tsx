import React from "react";
import { act, render } from "@testing-library/react-native";
import {
  AdapterProvider,
  type AdapterMap,
  type FeedScope,
} from "../AdapterContext";
import type { SourceAdapter } from "../../core/adapter";
import type { AccountSource, SourceKind } from "../../core/ids";
import { REDDIT_CAPABILITIES } from "../../sources/reddit/capabilities";
import { LEMMY_CAPABILITIES } from "../../sources/lemmy/capabilities";
import { HN_CAPABILITIES } from "../../sources/hn/capabilities";
import { HN_INSTANCE } from "../../sources/hn/ids";
import { NotAuthenticatedError } from "../../core/errors";
import { buildId } from "../../core/ids";

/** Minimal SourceAdapter mock — only the methods used by the UI are defined. */
export function makeMockAdapter(
  source: SourceKind,
  over: Partial<SourceAdapter> = {},
): SourceAdapter {
  const instance = {
    reddit: "www.reddit.com",
    lemmy: "lemmy.world",
    hn: HN_INSTANCE,
  }[source];
  const base = {
    source,
    instance,
    capabilities: {
      reddit: REDDIT_CAPABILITIES,
      lemmy: LEMMY_CAPABILITIES,
      hn: HN_CAPABILITIES,
    }[source],
    account: {
      id: buildId({ source, instance, kind: "user", nativeId: "__guest__" }),
      source,
      instance,
      username: "Guest",
      isGuest: true,
    },
    getFeed: async () => ({ items: [] }),
    getPost: async () => {
      throw new Error("not implemented in mock");
    },
    getComments: async () => ({ items: [] }),
    vote: async () => {
      throw new NotAuthenticatedError();
    },
  };
  return { ...base, ...over } as unknown as SourceAdapter;
}

export function makeAdapters(over?: {
  reddit?: Partial<SourceAdapter>;
  lemmy?: Partial<SourceAdapter>;
  /** Only when given: most tests have no Hacker News. */
  hn?: Partial<SourceAdapter>;
}): AdapterMap {
  return {
    reddit: makeMockAdapter("reddit", over?.reddit),
    lemmy: makeMockAdapter("lemmy", over?.lemmy),
    ...(over?.hn ? { hn: makeMockAdapter("hn", over.hn) } : null),
  };
}

export function renderWithAdapters(
  ui: React.ReactElement,
  opts?: {
    adapters?: AdapterMap;
    initialSource?: AccountSource;
    initialScope?: FeedScope;
  },
) {
  const adapters = opts?.adapters ?? makeAdapters();
  // Default scope to the single initialSource so existing single-source tests
  // exercise that adapter; pass initialScope: "all" explicitly to test unified.
  const initialScope: FeedScope =
    opts?.initialScope ?? opts?.initialSource ?? "lemmy";
  return {
    adapters,
    ...render(
      <AdapterProvider
        adapters={adapters}
        initialSource={opts?.initialSource ?? "lemmy"}
        initialScope={initialScope}
      >
        {ui}
      </AdapterProvider>,
    ),
  };
}

/**
 * Let in-flight async effects land inside act(): AdapterProvider's feed-group
 * load, SWR/settings reads, a resolved fetch. A test that asserts on the first
 * paint synchronously ends before they resolve, and they would otherwise land
 * between the test and its teardown — outside act ("not wrapped in act(...)").
 * Await it after the synchronous assertions (or before, when the test is
 * about the settled state).
 */
export const settle = () => act(async () => {});

/** A throwaway navigation prop for rendering screens in isolation. */
export const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  canGoBack: jest.fn(() => true),
  push: jest.fn(),
  replace: jest.fn(),
  addListener: jest.fn(() => () => {}),
  setOptions: jest.fn(),
};
export const mockRoute = (params?: object) => ({ key: "k", name: "n", params });

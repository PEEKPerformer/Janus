/**
 * Regression: in a demo build (EXPO_PUBLIC_DEMO=1) opening a post on a fresh
 * install crashed with "Cannot read property 'toLowerCase' of undefined".
 * Render every demo post through PostScreen against the demo adapters and
 * fail on any render error.
 */
import React from "react";
import { screen } from "@testing-library/react-native";
import { PostScreen } from "../screens/PostScreen";
import { renderWithAdapters, mockNavigation, mockRoute } from "./testUtils";
import {
  DEMO_REDDIT_POSTS,
  DEMO_LEMMY_POSTS,
  createDemoRedditAdapter,
  createDemoLemmyAdapter,
  seedDemoState,
} from "../../sources/demo";
import type { AccountSource } from "../../core/ids";

const adapters = {
  reddit: createDemoRedditAdapter(),
  lemmy: createDemoLemmyAdapter("lemmy.world"),
};

describe("demo posts open without crashing", () => {
  beforeAll(async () => {
    await seedDemoState();
  });
  for (const p of [...DEMO_REDDIT_POSTS, ...DEMO_LEMMY_POSTS]) {
    it(`opens ${p.id}`, async () => {
      const errors: string[] = [];
      const spy = jest
        .spyOn(console, "error")
        .mockImplementation((...a: unknown[]) => {
          const msg = a.map(String).join(" ");
          if (!msg.includes("not wrapped in act")) errors.push(msg);
        });
      renderWithAdapters(
        <PostScreen
          navigation={mockNavigation as never}
          route={mockRoute({ post: p }) as never}
        />,
        {
          adapters: adapters as never,
          initialSource: p.source as AccountSource,
        },
      );
      await screen.findAllByTestId("post-header");
      // Let the comment fetch resolve and the thread render.
      await new Promise((r) => setTimeout(r, 300));
      spy.mockRestore();
      expect(errors.filter((e) => /TypeError|toLowerCase/.test(e))).toEqual([]);
    });
  }
});

/**
 * The app's real stack: opening a screen of the kind you're already on must
 * stack, not swap the open one's contents.
 */
import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import { __resetFirstRunForTests, completeFirstRun } from "../../app/firstRun";
import { migrateSettings } from "../../app/settingsStore";
import { buildId, parseId, type EntityKind } from "../../core/ids";
import { openLink } from "../links";
import { routeAppUrl } from "../DeepLinkHandler";
import { makeMockAdapter } from "./testUtils";

/* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories can't use imports */
// Screens that keep what they first showed, as PostScreen's vote, score and
// body do: the test sees at once if a screen was reused for something else.
jest.mock("../screens/FeedScreen", () => {
  const { Text } = require("react-native");
  return { FeedScreen: () => <Text>feed</Text> };
});
jest.mock("../screens/PostScreen", () => {
  const { useState } = require("react");
  const { Text } = require("react-native");
  return {
    PostScreen: ({ route, navigation }: any) => {
      const [first] = useState(route.params.post.title);
      const edit = () =>
        navigation.navigate("Compose", { editPost: route.params.post });
      return (
        <Text onPress={navigation.goBack} onLongPress={edit}>
          {`${route.params.post.title} / ${first} / ${route.params.focusCommentId ?? "top"}`}
        </Text>
      );
    },
  };
});
jest.mock("../screens/ProfileScreen", () => {
  const { useState } = require("react");
  const { Text } = require("react-native");
  return {
    ProfileScreen: ({ route, navigation }: any) => {
      const [first] = useState(route.params.handle);
      return (
        <Text onPress={navigation.goBack}>
          {`${route.params.handle} / ${first}`}
        </Text>
      );
    },
  };
});
jest.mock("../screens/ComposeScreen", () => {
  const { useState } = require("react");
  const { Text } = require("react-native");
  const about = (p: any) =>
    p?.editPost ? `editing ${p.editPost.title}` : (p?.shared?.url ?? "blank");
  return {
    ComposeScreen: ({ route, navigation }: any) => {
      const [first] = useState(about(route.params));
      return (
        <Text onPress={navigation.goBack}>
          {`compose ${about(route.params)} / ${first}`}
        </Text>
      );
    },
  };
});
jest.mock("../components/RedditLoginModal", () => ({
  RedditLoginModal: () => null,
}));
jest.mock("../../sources/reddit/RedditCookies", () => ({
  __esModule: true,
  default: {},
}));
/* eslint-enable @typescript-eslint/no-require-imports */

// eslint-disable-next-line import/first
import { JanusRoot } from "../JanusApp";

const rid = (kind: EntityKind, nativeId: string) =>
  buildId({ source: "reddit", instance: "www.reddit.com", kind, nativeId });

async function launch() {
  __resetFirstRunForTests();
  await migrateSettings();
  completeFirstRun("done");
  const manager = new AccountManager({
    factories: {
      createReddit: () =>
        makeMockAdapter("reddit", {
          // A link names the post without its `t3_`; Reddit's answer has it.
          getPost: async (id) => {
            const name = parseId(id).nativeId.replace("t3_", "");
            return {
              id: rid("post", `t3_${name}`),
              source: "reddit",
              instance: "www.reddit.com",
              title: `post ${name}`,
            } as never;
          },
        }),
      createLemmy: () => makeMockAdapter("lemmy"),
    },
    defaultLemmyInstance: "lemmy.world",
  });
  render(<JanusRoot manager={manager} />);
  await screen.findByText("feed");
  await act(async () => {});
}

const link = (id: string) =>
  act(async () => {
    await openLink(`https://www.reddit.com/r/x/comments/${id}/title/`);
  });

describe("screens stack on their own kind", () => {
  it("a post link inside a post opens on top, and back returns to the first", async () => {
    await launch();
    await link("aaa");
    await link("bbb");
    fireEvent.press(await screen.findByText("post bbb / post bbb / top"));
    expect(await screen.findByText("post aaa / post aaa / top")).toBeTruthy();
    expect(screen.queryByText(/post bbb/)).toBeNull();
  });

  it("so does a profile over a profile", async () => {
    await launch();
    await act(async () => {
      await openLink("https://www.reddit.com/user/ann");
      await openLink("https://www.reddit.com/user/bob");
    });
    fireEvent.press(await screen.findByText("u/bob / u/bob"));
    expect(await screen.findByText("u/ann / u/ann")).toBeTruthy();
  });

  it("a notification about the thread you're in goes to its comment, without a second copy", async () => {
    await launch();
    await link("aaa");
    const url = (post: string, comment: string) =>
      `janus://inbox/open?post=${encodeURIComponent(rid("post", `t3_${post}`))}&comment=${encodeURIComponent(rid("comment", comment))}`;
    act(() => void routeAppUrl(url("aaa", "t1_c1")));
    const at = `post aaa / post aaa / ${rid("comment", "t1_c1")}`;
    await waitFor(() => expect(screen.getByText(at)).toBeTruthy());
    fireEvent.press(screen.getByText(at));
    await waitFor(() => expect(screen.queryByText(/post aaa/)).toBeNull());
    expect(screen.getByText("feed")).toBeTruthy();
  });

  describe("something shared, or New post, while you're writing", () => {
    const go = (url: string) => act(async () => void routeAppUrl(url));
    const share = (url: string) =>
      go(`janus://compose?url=${encodeURIComponent(url)}`);

    it("a share opens its own composer, and back returns to the first", async () => {
      await launch();
      await go("janus://compose");
      await screen.findByText("compose blank / blank");
      await share("https://a.example");
      fireEvent.press(
        await screen.findByText(
          "compose https://a.example / https://a.example",
        ),
      );
      expect(await screen.findByText("compose blank / blank")).toBeTruthy();
    });

    it("an edit stays an edit", async () => {
      await launch();
      await link("aaa");
      fireEvent(
        await screen.findByText("post aaa / post aaa / top"),
        "longPress",
      );
      const edit = "compose editing post aaa / editing post aaa";
      await screen.findByText(edit);
      await share("https://a.example");
      fireEvent.press(await screen.findByText(/^compose https:/));
      expect(await screen.findByText(edit)).toBeTruthy();
      await go("janus://compose");
      fireEvent.press(await screen.findByText("compose blank / blank"));
      expect(await screen.findByText(edit)).toBeTruthy();
    });

    it("New post goes back to the one you're writing", async () => {
      await launch();
      await share("https://a.example");
      const writing = "compose https://a.example / https://a.example";
      await screen.findByText(writing);
      await go("janus://compose");
      fireEvent.press(await screen.findByText(writing));
      await waitFor(() => expect(screen.queryByText(/^compose/)).toBeNull());
    });
  });
});

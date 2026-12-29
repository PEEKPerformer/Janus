import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { AdapterProvider, useAdapters } from "../AdapterContext";
import { useSubscriptions } from "../useSubscriptions";
import type { Community } from "../../core/model";
import { makeAdapters } from "./testUtils";

const sub = (name: string) =>
  ({
    id: `reddit:www.reddit.com:community:${name}`,
    dedupKey: `t5_${name}`,
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
  }) as unknown as Community;

it("what one account just followed isn't in the next one's list", async () => {
  const account = (username: string) => ({
    id: `reddit:www.reddit.com:user:${username}`,
    source: "reddit",
    instance: "www.reddit.com",
    username,
    isGuest: false,
  });
  const lists: Record<string, Community[]> = {
    alice: [sub("pics")],
    bob: [sub("aww")],
  };
  const adapters = makeAdapters();
  const signInAs = (name: string) =>
    Object.assign(adapters.reddit, {
      account: account(name),
      getSubscriptions: async () => lists[name],
    });
  signInAs("alice");
  const { result } = renderHook(
    () => ({ ctx: useAdapters(), subs: useSubscriptions() }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <AdapterProvider adapters={adapters} initialScope="all">
          {children}
        </AdapterProvider>
      ),
    },
  );
  const names = () => result.current.subs.subscriptions.map((c) => c.name);
  await waitFor(() => expect(names()).toEqual(["pics"]));
  act(() =>
    result.current.subs.patch({
      communityId: sub("foo").id,
      subscribed: true,
      community: sub("foo"),
    }),
  );
  expect(names()).toEqual(["pics", "foo"]);
  signInAs("bob");
  await act(async () => result.current.ctx.bumpAccountVersion());
  await waitFor(() => expect(names()).toEqual(["aww"]));
});

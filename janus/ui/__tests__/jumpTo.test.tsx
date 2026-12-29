import React from "react";
import { act, renderHook } from "@testing-library/react-native";

import { AdapterProvider } from "../AdapterContext";
import { resolveJump, useJump } from "../jumpTo";
import type { SourceAdapter } from "../../core/adapter";
import { makeMockAdapter } from "./testUtils";

const at = (instance: string, resolveRemoteUrl: jest.Mock) =>
  makeMockAdapter("lemmy", {
    instance,
    resolveRemoteUrl,
  } as Partial<SourceAdapter>);
const linux = {
  kind: "community",
  source: "lemmy",
  name: "linux",
  host: "lemmy.ml",
} as const;

describe("resolveJump on Lemmy", () => {
  it("asks the instance you browse, which federates it", async () => {
    const resolve = jest.fn(async () => ({
      kind: "community",
      id: "lemmy:lemmy.world:community:9",
    }));
    const adapterForEntity = jest.fn();
    expect(
      await resolveJump(linux, {
        lemmy: at("lemmy.world", resolve),
        adapterForEntity,
      }),
    ).toEqual({
      kind: "community",
      ref: {
        id: "lemmy:lemmy.world:community:9",
        name: "linux",
        handle: "linux@lemmy.ml",
      },
    });
    expect(resolve).toHaveBeenCalledWith("https://lemmy.ml/c/linux");
    expect(adapterForEntity).not.toHaveBeenCalled();
  });

  it("falls back to the community's own instance, where its name is bare", async () => {
    const refuses = jest.fn(async () => {
      throw new Error("not for guests");
    });
    const home = at(
      "lemmy.ml",
      jest.fn(async () => ({
        kind: "user",
        id: "lemmy:lemmy.ml:user:3",
      })),
    );
    expect(
      await resolveJump(
        { ...linux, kind: "user", name: "alice" },
        { lemmy: at("lemmy.world", refuses), adapterForEntity: () => home },
      ),
    ).toEqual({
      kind: "user",
      userId: "lemmy:lemmy.ml:user:3",
      source: "lemmy",
      handle: "alice",
    });
  });

  it("null when nobody knows it", async () => {
    const refuses = jest.fn(async () => {
      throw new Error("unknown");
    });
    expect(
      await resolveJump(linux, {
        lemmy: at("lemmy.world", refuses),
        adapterForEntity: () => at("lemmy.ml", refuses),
      }),
    ).toBeNull();
    expect(refuses).toHaveBeenCalledTimes(2);
  });
});

describe("useJump", () => {
  function setup() {
    let answer!: (v: unknown) => void;
    const lemmy = at(
      "lemmy.ml",
      jest.fn(() => new Promise((r) => (answer = r))),
    );
    const adapters = { reddit: makeMockAdapter("reddit"), lemmy };
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AdapterProvider adapters={adapters}>{children}</AdapterProvider>
    );
    const open = jest.fn();
    const hook = renderHook(() => useJump(open), { wrapper });
    const found = () =>
      act(async () =>
        answer({ kind: "community", id: "lemmy:lemmy.ml:community:9" }),
      );
    return { ...hook, open, lemmy, found };
  }

  it("is busy until the place is found, and drops a second tap", async () => {
    const j = setup();
    await act(async () => {
      j.result.current.go(linux);
      j.result.current.go(linux);
    });
    expect(j.result.current.busy).toBe(true);
    expect(j.lemmy.resolveRemoteUrl).toHaveBeenCalledTimes(1);
    await j.found();
    expect(j.result.current.busy).toBe(false);
    expect(j.open).toHaveBeenCalledTimes(1);
  });

  it("opens nothing once it's no longer wanted", async () => {
    const j = setup();
    await act(async () => j.result.current.go(linux));
    act(() => j.result.current.cancel());
    expect(j.result.current.busy).toBe(false);
    await j.found();
    expect(j.open).not.toHaveBeenCalled();
  });
});

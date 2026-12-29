import { resolveJump } from "../jumpTo";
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

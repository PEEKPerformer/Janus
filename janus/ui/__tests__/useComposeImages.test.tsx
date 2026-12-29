/** The uploads behind a new post's images. */
import { act, renderHook } from "@testing-library/react-native";
import type { SourceAdapter, UploadedImage } from "../../core/adapter";
import { NetworkError } from "../../core/errors";
import { makeMockAdapter } from "./testUtils";
import { useComposeImages } from "../screens/compose/useComposeImages";

const file = (n: number) => ({
  uri: `file:///${n}.jpg`,
  name: `${n}.jpg`,
  mimeType: "image/jpeg",
});

/** An account whose uploads finish when told to. */
function account(source: "reddit" | "lemmy") {
  const pending: {
    file: { name: string };
    done: (u?: Partial<UploadedImage>) => Promise<void>;
    fail: (e: Error) => Promise<void>;
  }[] = [];
  const deleteImage = jest.fn(async (_ref: { url: string }) => {});
  const adapter = makeMockAdapter(source, {
    deleteImage,
    uploadImage: (f) =>
      new Promise((resolve, reject) => {
        pending.push({
          file: f,
          done: (u) =>
            act(async () =>
              resolve({
                url: `https://${source}/${f.name}`,
                deleteToken: `del-${f.name}`,
                ...u,
              }),
            ),
          fail: (e) => act(async () => reject(e)),
        });
      }),
  } as Partial<SourceAdapter>);
  return { adapter, pending, deleteImage };
}

function images(first: SourceAdapter | null, all: SourceAdapter[] = []) {
  const { result, rerender, unmount } = renderHook(
    ({ host }: { host: SourceAdapter | null }) =>
      useComposeImages({
        host,
        hostFor: (source) => all.find((a) => a.source === source) ?? null,
      }),
    { initialProps: { host: first } },
  );
  return {
    add: (...n: number[]) => act(async () => result.current.add(n.map(file))),
    do: (fn: (pics: typeof result.current) => void) =>
      act(async () => fn(result.current)),
    postAs: (host: SourceAdapter | null) => act(async () => rerender({ host })),
    now: () => result.current.images.map((i) => i.status),
    list: () => result.current.images,
    unmount,
  };
}

describe("useComposeImages", () => {
  it("waits for an account, then uploads three at a time, in order", async () => {
    const r = account("reddit");
    const pics = images(null);
    await pics.add(1, 2, 3, 4);
    expect(pics.now()).toEqual(["waiting", "waiting", "waiting", "waiting"]);
    await pics.postAs(r.adapter);
    expect(r.pending.map((p) => p.file.name)).toEqual([
      "1.jpg",
      "2.jpg",
      "3.jpg",
    ]);
    await r.pending[1].done({ mediaId: "m2" });
    expect(r.pending).toHaveLength(4);
    // Whichever finishes first, the order is the one they were picked in.
    expect(pics.now()).toEqual(["uploading", "done", "uploading", "uploading"]);
    expect(pics.list()[1].upload).toMatchObject({
      mediaId: "m2",
      source: "reddit",
      instance: "www.reddit.com",
    });
  });

  it("goes up again when the post moves to the other source", async () => {
    const r = account("reddit");
    const l = account("lemmy");
    const pics = images(l.adapter, [r.adapter, l.adapter]);
    await pics.add(1);
    await l.pending[0].done();
    await pics.postAs(null); // the new community is being looked up
    expect(pics.now()).toEqual(["done"]);
    await pics.postAs(r.adapter);
    // Reddit won't take a Lemmy server's copy, and nobody needs it now.
    expect(l.deleteImage).toHaveBeenCalledWith({
      url: "https://lemmy/1.jpg",
      deleteToken: "del-1.jpg",
    });
    expect(pics.now()).toEqual(["uploading"]);
    await r.pending[0].done();
    expect(pics.list()[0].upload?.source).toBe("reddit");
  });

  it("another account gets another go at what failed, and only at that", async () => {
    const one = account("lemmy");
    const two = account("lemmy");
    const pics = images(one.adapter);
    await pics.add(1, 2);
    await one.pending[0].done();
    await one.pending[1].fail(new NetworkError("HTTP 500", 500));
    expect(pics.now()).toEqual(["done", "failed"]);
    await pics.postAs(two.adapter);
    expect(two.pending.map((p) => p.file.name)).toEqual(["2.jpg"]);
  });

  it("deletes the copy of an image removed, or left behind, while it uploads", async () => {
    const l = account("lemmy");
    const pics = images(l.adapter, [l.adapter]);
    await pics.add(1, 2);
    await pics.do((p) => p.remove(p.images[0].key));
    await l.pending[0].done();
    expect(pics.now()).toEqual(["uploading"]);
    expect(l.deleteImage.mock.calls.map(([r]) => r.url)).toEqual([
      "https://lemmy/1.jpg",
    ]);
    pics.unmount();
    await l.pending[1].done();
    expect(l.deleteImage).toHaveBeenCalledTimes(2);
  });

  it("another draft's images in their place: only the unfinished copy goes", async () => {
    const l = account("lemmy");
    const pics = images(l.adapter, [l.adapter]);
    await pics.add(1, 2);
    await l.pending[0].done();
    await pics.do((p) => p.restore([]));
    await l.pending[1].done();
    expect(pics.now()).toEqual([]);
    // The first is in the draft it was swapped out to, with its address.
    expect(l.deleteImage.mock.calls.map(([r]) => r.url)).toEqual([
      "https://lemmy/2.jpg",
    ]);
  });

  it("an image whose file is gone has to be chosen again", async () => {
    const r = account("reddit");
    const pics = images(r.adapter);
    await pics.do((p) => p.restore([{ key: "k", status: "waiting" }]));
    expect(pics.list()[0]).toMatchObject({
      status: "failed",
      error: "Choose it again.",
      retryable: false,
    });
  });
});

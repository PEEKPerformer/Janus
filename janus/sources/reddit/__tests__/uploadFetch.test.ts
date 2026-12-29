import { createRedditAdapter } from "..";
import safeFetch from "../safeFetch";
import { RedditAdapter } from "../reddit-adapter";

jest.mock("@preeternal/react-native-cookie-manager", () => ({
  __esModule: true,
  default: { get: jest.fn(async () => ({})) },
}));
jest.mock("../safeFetch", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("../reddit-adapter", () => ({ RedditAdapter: jest.fn() }));

describe("createRedditAdapter", () => {
  it("uploads pictures over XHR, with time for a big one", async () => {
    createRedditAdapter();
    const { uploadFetch } = (RedditAdapter as unknown as jest.Mock).mock
      .calls[0][0];
    const answer = { ok: true, status: 201 };
    (safeFetch as jest.Mock).mockResolvedValue(answer);
    const body = {} as FormData;
    // Expo's fetch, where it stands in for React Native's, can't send a
    // `{ uri }` file part.
    await expect(
      uploadFetch("https://s3.example/", { method: "POST", body }),
    ).resolves.toBe(answer);
    expect(safeFetch).toHaveBeenCalledWith("https://s3.example/", {
      method: "POST",
      body,
      timeout: 120_000,
    });
  });
});

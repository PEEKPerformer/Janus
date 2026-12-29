import { parseHnUrl } from "../links";

describe("parseHnUrl", () => {
  it.each([
    ["https://news.ycombinator.com/item?id=123", { kind: "item", id: 123 }],
    [
      "https://news.ycombinator.com/item?id=123#456",
      { kind: "item", id: 123, commentId: 456 },
    ],
    ["http://news.ycombinator.com/item?p=2&id=9", { kind: "item", id: 9 }],
    ["https://news.ycombinator.com/user?id=pg", { kind: "user", name: "pg" }],
    [
      "https://news.ycombinator.com/threads?id=a_b-c",
      { kind: "user", name: "a_b-c" },
    ],
    ["https://news.ycombinator.com", { kind: "section", id: "top" }],
    ["https://news.ycombinator.com/", { kind: "section", id: "top" }],
    ["https://news.ycombinator.com/news?p=2", { kind: "section", id: "top" }],
    ["https://news.ycombinator.com/newest", { kind: "section", id: "new" }],
    ["https://news.ycombinator.com/jobs", { kind: "section", id: "jobs" }],
  ])("%s", (url, link) => expect(parseHnUrl(url)).toEqual(link));

  it.each([
    "https://news.ycombinator.com/item",
    "https://news.ycombinator.com/front?day=2026-12-01",
    "https://news.ycombinator.com/login",
    "https://www.ycombinator.com/item?id=1",
    "https://news.ycombinator.com.evil.example/item?id=1",
    "https://example.com/?u=https://news.ycombinator.com/item?id=1",
  ])("leaves %s to the browser", (url) => expect(parseHnUrl(url)).toBeNull());
});

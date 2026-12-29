import {
  IDENTITY_SCRIPT,
  LOGIN_URL,
  OPENER_SHIM,
  POPUP_SHIM,
  parseLoginMessage,
  relayToPage,
} from "../redditLogin";

const REDDIT = "https://www.reddit.com/login/";

/** Runs a page script against a stand-in window; returns what it posted. */
function page(
  script: string,
  globals: Record<string, unknown> = {},
): { window: any; posted: any[]; settle: () => Promise<void> } {
  const posted: any[] = [];
  const window: any = {
    ReactNativeWebView: {
      postMessage: (s: string) => posted.push(JSON.parse(s)),
    },
    open: jest.fn(() => "native"),
    dispatchEvent: jest.fn(),
    ...(globals.window as object),
  };
  const names = {
    location: { hostname: "www.reddit.com" },
    document: { querySelector: () => null },
    fetch: async () => ({ ok: false, url: REDDIT }),
    MessageEvent: class {
      constructor(
        public type: string,
        public init: unknown,
      ) {}
    },
    ...globals,
    window,
  };
  new Function(...Object.keys(names), script)(...Object.values(names));
  return {
    window,
    posted,
    settle: () => new Promise((r) => setTimeout(r, 0)),
  };
}

describe("who signed in, asked by the page itself", () => {
  const ask = async (globals: Record<string, unknown>) => {
    const p = page(IDENTITY_SCRIPT, globals);
    await p.settle();
    await p.settle();
    return p.posted;
  };

  it("reads its own JSON first", async () => {
    expect(
      await ask({
        fetch: async () => ({
          ok: true,
          url: REDDIT,
          json: async () => ({
            data: { name: "alice", id: "abc", inbox_count: 0 },
          }),
        }),
      }),
    ).toEqual([{ type: "identity", username: "alice", accountId: "t2_abc" }]);
  });

  it("then the page's markup", async () => {
    const attrs: Record<string, string> = {
      "display-name": "alice",
      id: "t2_abc",
    };
    expect(
      await ask({
        document: {
          querySelector: () => ({ getAttribute: (a: string) => attrs[a] }),
        },
      }),
    ).toEqual([{ type: "identity", username: "alice", accountId: "t2_abc" }]);
  });

  it("then where /user/me leads", async () => {
    expect(
      await ask({
        fetch: async (path: string) =>
          path === "/user/me/"
            ? { ok: true, url: "https://www.reddit.com/user/alice/" }
            : { ok: false },
      }),
    ).toEqual([{ type: "identity", username: "alice" }]);
  });

  it("answers without a name when none of them knows", async () => {
    // A stranger's /user/me stays put, and its JSON has no fields of its own.
    expect(
      await ask({
        fetch: async (path: string) => ({
          ok: true,
          url: `https://www.reddit.com${path}`,
          json: async () => ({ data: { name: "me" } }),
        }),
      }),
    ).toEqual([{ type: "identity" }]);
  });

  it("asks nothing off reddit.com", async () => {
    expect(
      await ask({ location: { hostname: "accounts.google.com" } }),
    ).toEqual([]);
    expect(await ask({ location: { hostname: "notreddit.com" } })).toEqual([]);
  });
});

describe("Sign in with Apple / Google", () => {
  it("a provider's popup opens in the app; any other window.open is the page's own", () => {
    const { window, posted } = page(POPUP_SHIM);
    const apple = window.open("https://appleid.apple.com/auth/authorize?x=1");
    expect(posted).toEqual([
      {
        type: "popupOpen",
        url: "https://appleid.apple.com/auth/authorize?x=1",
      },
    ]);
    expect(apple.closed).toBe(false);
    expect(window.open("https://appleid.apple.com.evil.example/")).toBe(
      "native",
    );
  });

  it("relays the popup's message to the page as the provider", () => {
    const { window } = page(POPUP_SHIM);
    window.open("https://accounts.google.com/o/oauth2/v2/auth");
    new Function("window", relayToPage({ code: "c" }))(window);
    expect(window.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "message",
        init: expect.objectContaining({
          data: { code: "c" },
          origin: "https://accounts.google.com",
        }),
      }),
    );
  });

  it("the popup talks back through its opener", () => {
    const { window, posted } = page(OPENER_SHIM);
    window.opener.postMessage({ code: "c" }, "https://www.reddit.com");
    window.close();
    expect(posted).toEqual([
      { type: "popupMessage", data: { code: "c" } },
      { type: "popupClose" },
    ]);
  });
});

describe("parseLoginMessage", () => {
  const msg = (m: unknown, from = REDDIT) =>
    parseLoginMessage(JSON.stringify(m), from);

  it("takes an identity from reddit.com only", () => {
    const m = { type: "identity", username: "alice", accountId: "t2_abc" };
    expect(msg(m)).toEqual(m);
    expect(msg(m, "https://accounts.google.com/x")).toBeNull();
    expect(msg(m, "https://reddit.com.evil.example/")).toBeNull();
  });

  it("opens only the providers' own addresses", () => {
    expect(
      msg({ type: "popupOpen", url: "https://appleid.apple.com/a" }),
    ).toEqual({ type: "popupOpen", url: "https://appleid.apple.com/a" });
    expect(msg({ type: "popupOpen", url: "https://evil.example/" })).toBeNull();
  });

  it("ignores the page's own chatter", () => {
    expect(parseLoginMessage("hello", REDDIT)).toBeNull();
    expect(msg({ type: "analytics" })).toBeNull();
    expect(msg(null)).toBeNull();
  });
});

it("signs in on reddit.com's login page", () => {
  expect(LOGIN_URL).toMatch(/^https:\/\/www\.reddit\.com\/login\//);
});

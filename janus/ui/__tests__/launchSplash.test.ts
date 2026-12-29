import * as SplashScreen from "expo-splash-screen";

import { SPLASH_LIMIT_MS } from "../launchSplash";

jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => {}),
}));
const hide = SplashScreen.hideAsync as jest.Mock;

const load = (): typeof import("../launchSplash") => {
  let mod!: typeof import("../launchSplash");
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require("../launchSplash");
  });
  return mod;
};

beforeEach(() => {
  jest.useFakeTimers();
  hide.mockClear();
});
afterEach(() => jest.useRealTimers());

describe("the launch splash", () => {
  it("stays until a screen is up", () => {
    const { holdSplash, releaseSplash } = load();
    holdSplash();
    jest.advanceTimersByTime(SPLASH_LIMIT_MS - 1);
    expect(hide).not.toHaveBeenCalled();
    releaseSplash();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("comes down on its own when launching hangs", () => {
    const { holdSplash } = load();
    holdSplash();
    jest.advanceTimersByTime(SPLASH_LIMIT_MS);
    expect(hide).toHaveBeenCalledTimes(1);
  });
});

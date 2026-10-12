import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { ScrollView } from "react-native";
import { ReportSheetHost, reportPrivacyNote } from "../components/ReportSheet";
import { ToastProvider } from "../components/Toast";
import { openReport, openReportFor, promptReport } from "../reportFlow";
import { makeMockAdapter } from "./testUtils";
import { NetworkError } from "../../core/errors";
import { buildId } from "../../core/ids";

function mountHost() {
  return render(
    <ToastProvider>
      <ReportSheetHost />
    </ToastProvider>,
  );
}

const reportBtn = (what = "post") =>
  screen.getByRole("button", { name: `Report ${what}` });

describe("ReportSheet (W17)", () => {
  it("requires a reason before Report is enabled, then sends it", async () => {
    mountHost();
    const submit = jest.fn(async () => {});
    act(() =>
      openReport({ kind: "post", submit, communityHandle: "c/tech@lemmy.ml" }),
    );
    expect(
      await screen.findByText("Report post in c/tech@lemmy.ml"),
    ).toBeTruthy();
    expect(reportBtn().props.accessibilityState.disabled).toBe(true);

    fireEvent.press(screen.getByText("Spam"));
    fireEvent.press(reportBtn());
    await waitFor(() => expect(submit).toHaveBeenCalledWith("Spam", undefined));
    expect(
      await screen.findByText("Reported to c/tech@lemmy.ml moderators"),
    ).toBeTruthy();
  });

  it("'Other…' needs non-empty text and caps it with a counter", async () => {
    mountHost();
    const submit = jest.fn(async () => {});
    act(() => openReport({ kind: "comment", submit, reasonLimit: 10 }));
    fireEvent.press(await screen.findByText("Other…"));
    expect(reportBtn("comment").props.accessibilityState.disabled).toBe(true);
    fireEvent.changeText(
      screen.getByLabelText("Report reason"),
      "x".repeat(11),
    );
    expect(reportBtn("comment").props.accessibilityState.disabled).toBe(true);
    fireEvent.changeText(screen.getByLabelText("Report reason"), "  bot  ");
    fireEvent.press(reportBtn("comment"));
    await waitFor(() => expect(submit).toHaveBeenCalledWith("bot", undefined));
  });

  it("lists community rules and cites the chosen one as ruleReason", async () => {
    mountHost();
    const submit = jest.fn(async () => {});
    act(() =>
      openReport({
        kind: "post",
        submit,
        communityHandle: "r/pics",
        getRules: async () => [{ name: "No memes" }, { name: "Be civil" }],
      }),
    );
    fireEvent.press(await screen.findByText("No memes"));
    // The (uppercased) section header never carries the handle: "R/PICS".
    expect(screen.getByText("Community rules")).toBeTruthy();
    expect(screen.queryByText("r/pics rules")).toBeNull();
    fireEvent.press(reportBtn());
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith("No memes", {
        ruleReason: "No memes",
      }),
    );
  });

  it("keeps the sheet open with an inline error when the report fails", async () => {
    mountHost();
    const onResult = jest.fn();
    act(() =>
      openReport({
        kind: "post",
        source: "lemmy",
        submit: async () => {
          throw new NetworkError("Lemmy: rate_limit_error", 400);
        },
        onResult,
      }),
    );
    fireEvent.press(await screen.findByText("Harassment"));
    fireEvent.press(reportBtn());
    expect(
      await screen.findByText("Slow down — try again in a minute"),
    ).toBeTruthy();
    expect(onResult).toHaveBeenCalledWith(false);
    expect(reportBtn()).toBeTruthy();
  });

  it("promptReport (legacy signature) opens the sheet", async () => {
    mountHost();
    const submit = jest.fn(async () => {});
    const onResult = jest.fn();
    act(() => promptReport("comment", submit, onResult));
    fireEvent.press(await screen.findByText("Breaks community rules"));
    fireEvent.press(reportBtn("comment"));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(submit).toHaveBeenCalledWith("Breaks community rules", undefined);
  });

  it("openReportFor wires the adapter's report, rules and limit", async () => {
    mountHost();
    const reportContent = jest.fn(async () => {});
    const getCommunityRules = jest.fn(async () => [{ name: "Rule 1" }]);
    const adapter = makeMockAdapter("reddit", {
      reportContent,
      getCommunityRules,
    });
    const target = buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "post",
      nativeId: "t3_x",
    });
    const community = {
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "community",
        nativeId: "pics",
      }),
      handle: "r/pics",
    };
    act(() => openReportFor({ kind: "post", target, adapter, community }));
    fireEvent.press(await screen.findByText("Rule 1"));
    fireEvent.press(reportBtn());
    await waitFor(() =>
      expect(reportContent).toHaveBeenCalledWith(target, "Rule 1", {
        ruleReason: "Rule 1",
      }),
    );
    expect(getCommunityRules).toHaveBeenCalledWith(community.id);
  });

  it("only promises anonymity where it's true (review #11)", async () => {
    mountHost();
    const submit = jest.fn(async () => {});
    act(() =>
      openReport({
        kind: "comment",
        submit,
        source: "lemmy",
        communityHandle: "c/tech",
      }),
    );
    expect(
      await screen.findByText("Moderators see the reason and your username."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Moderators see the reason, not who sent it."),
    ).toBeNull();
    expect(reportPrivacyNote("reddit")).toBe(
      "Moderators see the reason, not who sent it.",
    );
  });

  it("'Other…' scrolls its field into view under a long rule list", async () => {
    const spy = jest
      .spyOn(ScrollView.prototype as any, "scrollToEnd")
      .mockImplementation(() => {});
    mountHost();
    act(() =>
      openReport({
        kind: "post",
        submit: jest.fn(async () => {}),
        source: "reddit",
        getRules: async () =>
          Array.from({ length: 15 }, (_, i) => ({ name: `Rule ${i}` })) as any,
      }),
    );
    fireEvent.press(await screen.findByText("Other…"));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    spy.mockRestore();
  });
});

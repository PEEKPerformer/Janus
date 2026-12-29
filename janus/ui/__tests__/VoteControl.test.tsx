import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { VoteControl } from "../components/VoteControl";
import * as Reanimated from "react-native-reanimated";
import { SPRING } from "../motion";
import { Vote } from "../../core/vote";

describe("VoteControl", () => {
  it("shows the score and reports up/down votes", () => {
    const onVote = jest.fn();
    render(<VoteControl score={1234} userVote={Vote.None} onVote={onVote} />);
    expect(screen.getByText("1.2k")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Upvote"));
    expect(onVote).toHaveBeenCalledWith(Vote.Up);
    fireEvent.press(screen.getByLabelText("Downvote"));
    expect(onVote).toHaveBeenCalledWith(Vote.Down);
  });

  it("untoggles when pressing the already-selected direction", () => {
    const onVote = jest.fn();
    render(<VoteControl score={5} userVote={Vote.Up} onVote={onVote} />);
    fireEvent.press(screen.getByLabelText("Upvote"));
    expect(onVote).toHaveBeenCalledWith(Vote.None);
  });

  it("bounces as your vote lands, not when a list reuses the control", () => {
    const spring = jest.spyOn(Reanimated, "withSpring");
    const control = (itemKey: string, userVote: Vote) => (
      <VoteControl
        itemKey={itemKey}
        score={5}
        userVote={userVote}
        onVote={() => {}}
      />
    );
    const { rerender } = render(control("a", Vote.None));
    rerender(control("a", Vote.Up));
    expect(spring).toHaveBeenCalledTimes(1); // the one arrow you pressed
    expect(spring).toHaveBeenCalledWith(1, SPRING.playful);
    rerender(control("a", Vote.None)); // taken back: nothing to celebrate
    rerender(control("b", Vote.Down));
    expect(spring).toHaveBeenCalledTimes(1);
    spring.mockRestore();
  });

  it("masks the score when hidden", () => {
    render(
      <VoteControl
        score={5}
        userVote={Vote.None}
        scoreHidden
        onVote={() => {}}
      />,
    );
    expect(screen.getByText("•")).toBeTruthy();
  });

  it("hides the downvote button when downvotes are disabled (e.g. Hexbear)", () => {
    render(
      <VoteControl
        score={5}
        userVote={Vote.None}
        onVote={() => {}}
        allowDownvote={false}
      />,
    );
    expect(screen.getByLabelText("Upvote")).toBeTruthy();
    expect(screen.queryByLabelText("Downvote")).toBeNull();
  });
});

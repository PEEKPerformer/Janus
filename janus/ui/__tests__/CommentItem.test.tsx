import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { Vote } from "../../core/vote";
import type { VisibleComment } from "../../core/comment-tree";
import { CommentItem } from "../components/CommentItem";
import { userColor } from "../userColors";
import { mapLemmyComment, lid } from "../../sources/lemmy/mappers";
import { lemmyCommentsFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildCommentTree, flattenVisible } from "../../core/comment-tree";

const postId = lid("lemmy.world", "post", 1001);
const flat = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, postId, "lemmy.world"),
);
const roots = buildCommentTree(flat); // [c10 (-> c11), c12]
const visible = flattenVisible(roots, new Set()); // c10(d0), c11(d1), c12(d0)
const rootRow = visible[0]; // c10: OP, hasChildren, descendantCount 1

describe("CommentItem (single virtualized row)", () => {
  it("renders the comment, author and OP badge", () => {
    render(<CommentItem item={rootRow} onToggle={() => {}} />);
    expect(screen.getByText("OP top comment")).toBeTruthy();
    expect(screen.getByText("alice")).toBeTruthy();
    expect(screen.getByText("OP")).toBeTruthy();
  });

  it("calls onToggle with the comment id when tapped", () => {
    const onToggle = jest.fn();
    render(<CommentItem item={rootRow} onToggle={onToggle} />);
    fireEvent.press(screen.getByLabelText(/^alice, original poster/));
    expect(onToggle).toHaveBeenCalledWith(rootRow.comment.id);
  });

  it("shows +N and hides the body when collapsed", () => {
    const collapsedRow = flattenVisible(
      roots,
      new Set([rootRow.comment.id]),
    )[0];
    render(<CommentItem item={collapsedRow} onToggle={() => {}} />);
    expect(screen.getByText("+1")).toBeTruthy(); // c10 has 1 descendant (c11)
    expect(screen.queryByText("OP top comment")).toBeNull();
  });

  it("shows the NEW badge for comments since the last visit", () => {
    render(<CommentItem item={rootRow} onToggle={() => {}} isNew />);
    expect(screen.getByText("NEW")).toBeTruthy();
  });

  it("color-codes non-OP commenters by their stable per-user hue", () => {
    const nonOpRow = visible[2]; // c12: not OP
    render(<CommentItem item={nonOpRow} onToggle={() => {}} colorizeAuthor />);
    const name = screen.getByText(nonOpRow.comment.author.handle);
    const flat = Object.assign({}, ...[name.props.style].flat(Infinity));
    // The test env's color scheme isn't pinned; either variant proves the wiring.
    expect([
      userColor(nonOpRow.comment.author.username, "light"),
      userColor(nonOpRow.comment.author.username, "dark"),
    ]).toContain(flat.color);
  });

  it("keeps the OP's name on the accent color even when color-coding", () => {
    render(<CommentItem item={rootRow} onToggle={() => {}} colorizeAuthor />);
    const name = screen.getByText("alice"); // rootRow is OP
    const flat = Object.assign({}, ...[name.props.style].flat(Infinity));
    expect(String(flat.color)).not.toMatch(/^hsl\(/);
  });

  it("renders the author's local tag and routes author taps", () => {
    const onAuthorPress = jest.fn();
    const onAuthorLongPress = jest.fn();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        tag={{ label: "GPU expert", color: "#8b7cff" }}
        onAuthorPress={onAuthorPress}
        onAuthorLongPress={onAuthorLongPress}
      />,
    );
    expect(screen.getByText("GPU expert")).toBeTruthy();
    const author = screen.getByLabelText(/alice. Tap for profile/);
    fireEvent.press(author);
    expect(onAuthorPress).toHaveBeenCalledWith(rootRow.comment);
    fireEvent(author, "longPress");
    expect(onAuthorLongPress).toHaveBeenCalledWith(rootRow.comment);
  });
});

describe("CommentItem + AI Lens treatments", () => {
  const aiV = { index: 3, confidence: 0.92 };

  it("renders the verdict chip and routes chip taps to the detail handler", () => {
    const onPressAiChip = jest.fn();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        aiVerdict={aiV}
        aiTreatment="label"
        onPressAiChip={onPressAiChip}
      />,
    );
    expect(screen.getByText("AI-written")).toBeTruthy();
    expect(screen.getByText("OP top comment")).toBeTruthy(); // label never veils
    fireEvent.press(
      screen.getByLabelText("AI Lens: likely AI-written. Tap for details."),
    );
    expect(onPressAiChip).toHaveBeenCalledWith(rootRow.comment);
  });

  it("collapse folds the body behind a reasoned stub; tapping reveals", () => {
    const onRevealAi = jest.fn();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        onReply={() => {}}
        showActionBar
        aiVerdict={aiV}
        aiTreatment="collapse"
        onRevealAi={onRevealAi}
      />,
    );
    expect(screen.queryByText("OP top comment")).toBeNull();
    expect(screen.queryByLabelText(/Reply to alice/)).toBeNull(); // actions fold too
    const stub = screen.getByLabelText(/folded by AI Lens/i);
    fireEvent.press(stub);
    expect(onRevealAi).toHaveBeenCalledWith(rootRow.comment);
  });

  it("revealed comments render fully, chip still on", () => {
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        aiVerdict={aiV}
        aiTreatment="hide"
        aiRevealed
      />,
    );
    expect(screen.getByText("OP top comment")).toBeTruthy();
    expect(screen.getByText("AI-written")).toBeTruthy();
  });

  it("hide uses the hidden wording and dim keeps the body visible", () => {
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        aiVerdict={aiV}
        aiTreatment="hide"
      />,
    );
    expect(screen.getByLabelText(/hidden by AI Lens/i)).toBeTruthy();
    screen.unmount();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        aiVerdict={aiV}
        aiTreatment="dim"
      />,
    );
    expect(screen.getByText("OP top comment")).toBeTruthy();
  });

  it("flagging on: judged-human shows the green chip (detail on tap), never veils", () => {
    // The real app passes treatmentFor()'s result, which is always "none" for
    // a human verdict. The chip must still show — it's gated on showHuman, not
    // on the (always-none) treatment.
    const onPressAiChip = jest.fn();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        aiVerdict={{ index: 0, confidence: 0.95 }}
        aiTreatment="none"
        showHumanChip
        onPressAiChip={onPressAiChip}
      />,
    );
    expect(screen.getByText("OP top comment")).toBeTruthy(); // never veils
    fireEvent.press(screen.getByText("human"));
    expect(onPressAiChip).toHaveBeenCalledWith(rootRow.comment);
  });

  it("human verdicts never chip or veil; transient status lines render", () => {
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        aiVerdict={{ index: 0, confidence: 0.97 }}
        aiTreatment="hide"
        aiStatus="Checking…"
      />,
    );
    expect(screen.getByText("OP top comment")).toBeTruthy();
    expect(screen.queryByText(/AI-written/)).toBeNull();
    expect(screen.getByText("Checking…")).toBeTruthy();
  });

  it("flagging off: judged-human renders fully unmarked (a clean row)", () => {
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        onReply={() => {}}
        showActionBar
        onCheckWriting={() => {}}
        aiVerdict={{ index: 0, confidence: 0.93 }}
        onPressAiChip={() => {}}
        // showHumanChip omitted → opted out of flagging humans
      />,
    );
    // Opted out means truly clean: no "human" marker, and no "AI?" since it was
    // already judged — never the buried-grey half-signal that used to linger.
    expect(screen.queryByText("human")).toBeNull();
    expect(screen.queryByText("AI?")).toBeNull();
  });

  it("hides the manual AI? button on a comment too short to judge", () => {
    // "OP top comment" is well under MIN_BODY_CHARS, so the detector would
    // refuse it — don't offer the check (this is the forward-mode annoyance).
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        onReply={() => {}}
        showActionBar
        onCheckWriting={() => {}}
      />,
    );
    expect(screen.queryByText("AI?")).toBeNull();
  });

  it("offers the manual AI? button once the comment is long enough", () => {
    const longRow = {
      ...rootRow,
      comment: { ...rootRow.comment, body: { text: "word ".repeat(60) } },
    };
    render(
      <CommentItem
        item={longRow}
        onToggle={() => {}}
        onReply={() => {}}
        showActionBar
        onCheckWriting={() => {}}
      />,
    );
    expect(screen.getByText("AI?")).toBeTruthy();
  });
});

describe("CommentItem (T1/T6/T7/T11/T14/T15)", () => {
  it("has no inline action row by default; actions live behind ⋯ and long-press", () => {
    const onOpenMenu = jest.fn();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        onReply={() => {}}
        onVote={() => {}}
        onOpenMenu={onOpenMenu}
      />,
    );
    expect(screen.queryByLabelText("Reply to alice")).toBeNull();
    expect(screen.queryByLabelText("Upvote comment")).toBeNull();
    fireEvent.press(screen.getByLabelText("Comment actions"));
    expect(onOpenMenu).toHaveBeenCalledWith(rootRow.comment);
    fireEvent(screen.getByLabelText(/^alice, original poster/), "longPress");
    expect(onOpenMenu).toHaveBeenCalledTimes(2);
  });

  it("brings back the classic action bar when asked", () => {
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        onReply={() => {}}
        onVote={() => {}}
        showActionBar
      />,
    );
    expect(screen.getByLabelText("Reply to alice")).toBeTruthy();
    expect(screen.getByLabelText("Upvote comment")).toBeTruthy();
  });

  it("reads author, badges, score, time and the body as one VoiceOver element", () => {
    const reply = visible[1]; // depth 1
    render(<CommentItem item={reply} onToggle={() => {}} />);
    const label = screen.getByLabelText(/reply level 2/).props
      .accessibilityLabel as string;
    expect(label).toContain(reply.comment.author.handle);
    expect(label).toMatch(/points?/);
    expect(label).toContain("A reply");
  });

  it("announces a collapsed leaf without '0 replies hidden'", () => {
    const leaf = flattenVisible(roots, new Set([visible[2].comment.id]))[2];
    render(<CommentItem item={leaf} onToggle={() => {}} />);
    const label = screen.getByLabelText(/collapsed/).props
      .accessibilityLabel as string;
    expect(label).not.toMatch(/0 replies/);
  });

  it("routes VoiceOver custom actions to the same callbacks", () => {
    const onVote = jest.fn();
    const onReply = jest.fn();
    const onOpenMenu = jest.fn();
    render(
      <CommentItem
        item={rootRow}
        onToggle={() => {}}
        onVote={onVote}
        onReply={onReply}
        onOpenMenu={onOpenMenu}
      />,
    );
    const row = screen.getByLabelText(/^alice, original poster/);
    const names = (row.props.accessibilityActions as { name: string }[]).map(
      (a) => a.name,
    );
    expect(names).toEqual(
      expect.arrayContaining(["upvote", "downvote", "reply", "more"]),
    );
    fireEvent(row, "accessibilityAction", {
      nativeEvent: { actionName: "upvote" },
    });
    expect(onVote).toHaveBeenCalledWith(rootRow.comment, Vote.Up);
    fireEvent(row, "accessibilityAction", {
      nativeEvent: { actionName: "reply" },
    });
    expect(onReply).toHaveBeenCalledWith(rootRow.comment);
    fireEvent(row, "accessibilityAction", {
      nativeEvent: { actionName: "more" },
    });
    expect(onOpenMenu).toHaveBeenCalledWith(rootRow.comment);
  });

  it("mutes a removed comment: no vote/reply, author not a link", () => {
    const removed: VisibleComment = {
      ...rootRow,
      comment: { ...rootRow.comment, body: { text: "[removed]" } },
    };
    const onAuthorPress = jest.fn();
    render(
      <CommentItem
        item={removed}
        onToggle={() => {}}
        onVote={() => {}}
        onReply={() => {}}
        showActionBar
        onAuthorPress={onAuthorPress}
      />,
    );
    expect(screen.getByText("Removed by a moderator")).toBeTruthy();
    expect(screen.queryByText("[removed]")).toBeNull();
    expect(screen.queryByLabelText("Upvote comment")).toBeNull();
    expect(screen.queryByLabelText("Reply to alice")).toBeNull();
    const deletedAuthor: VisibleComment = {
      ...rootRow,
      comment: {
        ...rootRow.comment,
        body: { text: "[deleted]" },
        author: {
          ...rootRow.comment.author,
          username: "[deleted]",
          handle: "[deleted]",
        },
      },
    };
    screen.unmount();
    render(
      <CommentItem
        item={deletedAuthor}
        onToggle={() => {}}
        onAuthorPress={onAuthorPress}
      />,
    );
    expect(screen.getByText("Deleted by the author")).toBeTruthy();
    fireEvent.press(screen.getByLabelText(/^\[deleted\]\. Tap for profile/));
    expect(onAuthorPress).not.toHaveBeenCalled();
  });

  it("shows MOD / ADMIN / YOU badges and a saved glyph", () => {
    const mod: VisibleComment = {
      ...visible[2],
      comment: { ...visible[2].comment, distinguished: "moderator" },
    };
    render(<CommentItem item={mod} onToggle={() => {}} isOwn saved />);
    expect(screen.getByText("MOD")).toBeTruthy();
    expect(screen.getByText("YOU")).toBeTruthy();
    expect(screen.getByLabelText(/moderator, you, .*saved/)).toBeTruthy();
    screen.unmount();
    const admin: VisibleComment = {
      ...visible[2],
      comment: { ...visible[2].comment, distinguished: "admin" },
    };
    render(<CommentItem item={admin} onToggle={() => {}} />);
    expect(screen.getByText("ADMIN")).toBeTruthy();
  });

  it("does not leak a revealed spoiler into the next comment a recycled cell shows (T11)", () => {
    const a: VisibleComment = {
      ...rootRow,
      comment: { ...rootRow.comment, body: { text: "look >!first secret!<" } },
    };
    const b: VisibleComment = {
      ...visible[2],
      comment: {
        ...visible[2].comment,
        body: { text: "and >!second secret!<" },
      },
    };
    const { rerender } = render(<CommentItem item={a} onToggle={() => {}} />);
    fireEvent.press(screen.getByLabelText("Spoiler. Tap to reveal."));
    expect(screen.getByLabelText("first secret")).toBeTruthy();
    // Same component instance, new comment — what FlashList recycling does.
    rerender(<CommentItem item={b} onToggle={() => {}} />);
    expect(screen.getByLabelText("Spoiler. Tap to reveal.")).toBeTruthy();
    expect(screen.queryByLabelText("second secret")).toBeNull();
  });

  it("splits a remote Lemmy handle so the instance is secondary", () => {
    const remote: VisibleComment = {
      ...visible[2],
      comment: {
        ...visible[2].comment,
        author: {
          ...visible[2].comment.author,
          username: "bob",
          handle: "bob@lemmy.ml",
        },
      },
    };
    render(<CommentItem item={remote} onToggle={() => {}} />);
    expect(screen.getByText("@lemmy.ml")).toBeTruthy();
  });
});

import {
  commentMenuItems,
  type CommentMenuState,
} from "../screens/post/commentMenu";
import { postMenuItems } from "../screens/post/postMenu";
import { mapLemmyComment, lid } from "../../sources/lemmy/mappers";
import { lemmyCommentsFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { Vote } from "../../core/vote";

const comment = mapLemmyComment(
  lemmyCommentsFixture.comments[0],
  lid("lemmy.world", "post", 1001),
  "lemmy.world",
);

const base: CommentMenuState = {
  depth: 0,
  vote: Vote.None,
  saved: false,
  folded: false,
  allowDownvote: true,
  canVote: true,
  canReply: true,
  canSave: true,
  isOwn: false,
  authorMuted: false,
  canModerate: false,
  canReport: true,
  canCheckWriting: false,
  hasText: true,
};
const handlers = () => ({
  vote: jest.fn(),
  reply: jest.fn(),
  quote: jest.fn(),
  save: jest.fn(),
  collapseThread: jest.fn(),
  gotoParent: jest.fn(),
  share: jest.fn(),
  openSite: jest.fn(),
  copy: jest.fn(),
  selectText: jest.fn(),
  checkWriting: jest.fn(),
  viewAuthor: jest.fn(),
  tagAuthor: jest.fn(),
  muteAuthor: jest.fn(),
  edit: jest.fn(),
  remove: jest.fn(),
  moderate: jest.fn(),
  report: jest.fn(),
});
const labels = (s: Partial<CommentMenuState>) =>
  commentMenuItems(comment, { ...base, ...s }, handlers()).map((i) => i.label);

describe("commentMenuItems (T6)", () => {
  it("on a site Janus only reads, leads to the site to vote and reply", () => {
    expect(
      labels({
        canVote: false,
        canReply: false,
        canSave: false,
        canReport: false,
        site: "Hacker News",
      }),
    ).toEqual([
      "Open on Hacker News",
      "Fold thread",
      "Share comment",
      "Copy text",
      "Select text",
      `View ${comment.author.handle}`,
      `Tag ${comment.author.handle}`,
      `Mute ${comment.author.handle}`,
    ]);
  });

  it("offers the full set for someone else's top-level comment", () => {
    expect(labels({})).toEqual([
      "Upvote",
      "Downvote",
      "Reply",
      "Quote in reply",
      "Save",
      "Fold thread",
      "Share comment",
      "Copy text",
      "Select text",
      `View ${comment.author.handle}`,
      `Tag ${comment.author.handle}`,
      `Mute ${comment.author.handle}`,
      "Report comment",
    ]);
  });

  it("marks the current vote and toggles it off when chosen again", () => {
    const on = handlers();
    const items = commentMenuItems(comment, { ...base, vote: Vote.Up }, on);
    const up = items.find((i) => i.label === "Upvote")!;
    expect(up.selected).toBe(true);
    expect(items.find((i) => i.label === "Downvote")!.selected).toBe(false);
    up.onPress();
    expect(on.vote).toHaveBeenCalledWith(comment, Vote.None);
  });

  it("hides Reply in a locked thread and voting/saving for guests", () => {
    expect(labels({ canReply: false })).not.toContain("Reply");
    expect(labels({ canReply: false })).not.toContain("Quote in reply");
    const guest = labels({
      canVote: false,
      canReply: false,
      canSave: false,
      canReport: false,
    });
    expect(guest).not.toContain("Upvote");
    expect(guest).not.toContain("Save");
    expect(guest).not.toContain("Report comment");
    expect(guest).toContain("Share comment");
  });

  it("replies get thread navigation; own comments get edit/delete, never report", () => {
    const reply = labels({ depth: 2, isOwn: true });
    expect(reply).toContain("Fold thread");
    expect(reply).toContain("Go to parent");
    expect(reply).toContain("Edit comment");
    expect(reply).toContain("Delete comment");
    expect(reply).not.toContain("Report comment");
    expect(labels({})).not.toContain("Go to parent");
    // A top-level comment folds too, until it has.
    expect(labels({})).toContain("Fold thread");
    expect(labels({ folded: true })).not.toContain("Fold thread");
  });

  it("moderators and AI Lens add their items; downvote hides where disabled", () => {
    expect(labels({ canModerate: true })).toContain("Moderate comment");
    expect(labels({ canCheckWriting: true })).toContain(
      "Check writing with AI Lens",
    );
    expect(labels({ allowDownvote: false })).not.toContain("Downvote");
    expect(labels({ saved: true })).toContain("Unsave");
  });

  it("mutes the author, and unmutes one already muted; never yourself", () => {
    const on = handlers();
    const mute = commentMenuItems(comment, base, on).find(
      (i) => i.label === `Mute ${comment.author.handle}`,
    )!;
    mute.onPress();
    expect(on.muteAuthor).toHaveBeenCalledWith(comment);
    expect(labels({ authorMuted: true })).toContain(
      `Unmute ${comment.author.handle}`,
    );
    expect(labels({ isOwn: true })).not.toContain(
      `Mute ${comment.author.handle}`,
    );
  });

  it("Delete is destructive and calls the remove handler", () => {
    const on = handlers();
    const del = commentMenuItems(comment, { ...base, isOwn: true }, on).find(
      (i) => i.label === "Delete comment",
    )!;
    expect(del.destructive).toBe(true);
    del.onPress();
    expect(on.remove).toHaveBeenCalledWith(comment);
  });
});

describe("postMenuItems (T4)", () => {
  const on = {
    toggleReadLater: jest.fn(),
    share: jest.fn(),
    copyLink: jest.fn(),
    openInBrowser: jest.fn(),
    selectText: jest.fn(),
    toggleLive: jest.fn(),
    scanThread: jest.fn(),
    otherDiscussions: jest.fn(),
    report: jest.fn(),
    moderate: jest.fn(),
    edit: jest.fn(),
    remove: jest.fn(),
  };
  const state = {
    queued: false,
    live: false,
    hasBody: true,
    aiLensOn: false,
    aiScanning: false,
    companions: 0,
    canReport: true,
    canModerate: false,
    isOwn: false,
  };
  it("mutes the author, but not when it's you", () => {
    const muteAuthor = jest.fn();
    const items = (over: object) =>
      postMenuItems(
        { ...state, author: "u/spammer", ...over },
        { ...on, muteAuthor },
      ).map((i) => i.label);
    expect(items({})).toContain("Mute u/spammer");
    expect(items({ authorMuted: true })).toContain("Unmute u/spammer");
    expect(items({ isOwn: true })).not.toContain("Mute u/spammer");
  });

  it("gates owner, mod, AI Lens and companion items", () => {
    const plain = postMenuItems(state, on).map((i) => i.label);
    expect(plain).toEqual([
      "Read later",
      "Share post",
      "Copy link",
      "Open in browser",
      "Select text",
      "Live mode",
      "Report post",
    ]);
    const all = postMenuItems(
      {
        ...state,
        aiLensOn: true,
        companions: 2,
        canModerate: true,
        isOwn: true,
      },
      on,
    ).map((i) => i.label);
    expect(all).toEqual(
      expect.arrayContaining([
        "Scan thread with AI Lens",
        "Other discussions",
        "Moderate post",
        "Edit post",
        "Delete post",
      ]),
    );
    expect(all).not.toContain("Report post");
  });

  it("leads to the original of a clip Reddit copied without its sound", () => {
    const openOriginal = jest.fn();
    const item = postMenuItems(
      { ...state, original: "redgifs.com", silentCopy: true },
      { ...on, openOriginal },
    ).find((i) => i.label === "Open on redgifs.com");
    expect(item?.subtitle).toBe("Reddit's copy has no sound");
    item!.onPress();
    expect(openOriginal).toHaveBeenCalled();
  });
});

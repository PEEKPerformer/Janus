import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { AiLensChip, aiChipGlyph, aiChipInk } from "../components/AiLensChip";
import { PostCard } from "../components/PostCard";
import {
  CommentsToolbar,
  aiSummaryText,
} from "../screens/post/CommentsToolbar";
import type { ThreadAiSummary } from "../screens/post/useThreadAiLens";
import { contrastRatio, palettes } from "../theme";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const opts = { includeHiddenElements: true } as const;

describe("AiLensChip", () => {
  it("ink clears 4.5:1 on every surface, every level, both schemes", () => {
    for (const p of [palettes.light, palettes.dark])
      for (const i of [0, 1, 2, 3]) {
        const ink = aiChipInk(i, p);
        for (const surface of [p.bg, p.card, p.bgElevated])
          expect(contrastRatio(ink, surface)).toBeGreaterThanOrEqual(4.5);
      }
  });

  it("a glyph per state: check for human, sparkles for AI, scan while judging", () => {
    expect(aiChipGlyph("verdict", 0)).toBe("checkmark-circle-outline");
    expect(aiChipGlyph("verdict", 1)).toBe("sparkles-outline");
    expect(aiChipGlyph("verdict", 3)).toBe("sparkles");
    expect(aiChipGlyph("pending")).toBe("scan-outline");
    expect(aiChipGlyph("note")).toBe("remove-circle-outline");
  });

  it("renders the short label; pressable when given an action", () => {
    const onPress = jest.fn();
    render(
      <AiLensChip
        kind="verdict"
        index={3}
        label="AI-written"
        itemKey="c1"
        onPress={onPress}
        accessibilityLabel="AI Lens: likely AI-written. Tap for details."
      />,
    );
    fireEvent.press(
      screen.getByLabelText("AI Lens: likely AI-written. Tap for details."),
    );
    expect(onPress).toHaveBeenCalled();
    expect(screen.getByText("AI-written")).toBeTruthy();
  });

  it("re-renders in place as a pending chip turns into a verdict", () => {
    const r = render(
      <AiLensChip kind="pending" label="judging" itemKey="p1" />,
    );
    expect(screen.getByText("judging")).toBeTruthy();
    r.rerender(
      <AiLensChip kind="verdict" index={2} label="AI-assisted" itemKey="p1" />,
    );
    expect(screen.getByText("AI-assisted")).toBeTruthy();
    expect(screen.queryByText("judging")).toBeNull();
  });
});

describe("PostCard AI marker", () => {
  it("a verdict shows its short label and reaches VoiceOver via the card label", () => {
    render(
      <PostCard
        post={post}
        onPress={() => {}}
        aiVerdict={{ index: 2, confidence: 0.8 }}
      />,
    );
    expect(screen.getByText("AI-assisted", opts)).toBeTruthy();
    expect(screen.getByTestId("post-card").props.accessibilityLabel).toMatch(
      /AI Lens: AI-assisted\./,
    );
  });

  it("a queued check reads 'judging' (no ellipsis noise for VoiceOver)", () => {
    render(<PostCard post={post} onPress={() => {}} aiPending />);
    expect(screen.getByText("judging", opts)).toBeTruthy();
    expect(screen.getByTestId("post-card").props.accessibilityLabel).toMatch(
      /AI Lens: judging\./,
    );
  });

  it("humans stay unmarked unless the human flag is on", () => {
    const human = { index: 0, confidence: 0.95 };
    const r = render(
      <PostCard post={post} onPress={() => {}} aiVerdict={human} />,
    );
    expect(screen.queryByText("human", opts)).toBeNull();
    r.rerender(
      <PostCard
        post={post}
        onPress={() => {}}
        aiVerdict={human}
        showHumanChip
      />,
    );
    expect(screen.getByText("human", opts)).toBeTruthy();
  });
});

describe("thread AI Lens summary (comments toolbar)", () => {
  const base: ThreadAiSummary = {
    judged: 84,
    likelyAi: 3,
    total: 90,
    scanning: null,
    manual: false,
    paused: null,
  };
  const bar = (ai: ThreadAiSummary | null, onStopScan = () => {}) => (
    <CommentsToolbar
      commentCount={90}
      newCount={0}
      sortLabel="Top"
      sortId="top"
      canSort={false}
      sortLoading={false}
      live={false}
      aiLens={ai}
      onJumpNew={() => {}}
      onOpenSort={() => {}}
      onToggleLive={() => {}}
      onStopScan={onStopScan}
    />
  );

  it("copy: 'N of M likely AI', or none", () => {
    expect(aiSummaryText(base).short).toBe("3 of 84 likely AI");
    expect(aiSummaryText(base).spoken).toBe(
      "AI Lens: 3 of 84 judged comments likely AI-written or assisted",
    );
    expect(aiSummaryText({ ...base, likelyAi: 0 }).short).toBe(
      "84 judged · none AI",
    );
  });

  it("shows the summary once judged, nothing before", () => {
    const r = render(bar({ ...base, judged: 0, likelyAi: 0 }));
    expect(screen.queryByTestId("thread-ai-summary")).toBeNull();
    r.rerender(bar(base));
    expect(
      screen.getByLabelText(
        "AI Lens: 3 of 84 judged comments likely AI-written or assisted",
      ),
    ).toBeTruthy();
  });

  it("while a pass runs: progress (tap stops); paused says why", () => {
    const stop = jest.fn();
    const r = render(bar({ ...base, scanning: { done: 12, total: 84 } }, stop));
    fireEvent.press(
      screen.getByLabelText("AI Lens is judging this thread, 12 of 84"),
    );
    expect(stop).toHaveBeenCalled();
    r.rerender(
      bar(
        { ...base, scanning: { done: 12, total: 84 }, paused: "lowPower" },
        stop,
      ),
    );
    expect(
      screen.getByLabelText("AI Lens: Paused: Low Power Mode"),
    ).toBeTruthy();
    r.rerender(
      bar({ ...base, scanning: { done: 2, total: 30 }, manual: true }, stop),
    );
    expect(screen.getByText("AI Lens 2/30 · Stop")).toBeTruthy();
  });
});

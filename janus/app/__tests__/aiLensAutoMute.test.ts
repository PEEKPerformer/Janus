import { createMMKV } from "react-native-mmkv";

import {
  __resetAutoMuteMemory,
  AUTO_MUTE_MAX_PER_DAY,
  EXCERPT_MAX,
  STRIKE_TTL_MS,
  acceptSuggestion,
  authorKey,
  isSystemAccount,
  keepAutoMute,
  listAllowlist,
  listAutoMutes,
  listSuggestions,
  looksEnglish,
  markApplied,
  noteAiVerdict,
  ownKeysFor,
  pendingAutoMutes,
  reconcileAutoMutes,
  reinstateAutoMute,
  releaseAutoMute,
  removeFromAllowlist,
  setAutoMuteContext,
  strikeNoteFor,
  strikeNoteText,
  strikeSkipReason,
  strikeSummary,
  subscribeAutoMute,
  type AiStrikeSubject,
} from "../aiLensAutoMute";
import {
  DEFAULT_AI_POLICY,
  DEFAULT_AUTO_MUTE,
  coerceAutoMute,
  getAiLensPolicy,
  setAiLensPolicy,
  setAutoMuteEnabled,
} from "../aiLensPolicy";
import type { AiVerdict } from "../aiLens";

/** A strike-grade verdict: fully AI-generated, 96%, 200 tokens. */
const verdict = (over: Partial<AiVerdict> = {}): AiVerdict => ({
  index: 3,
  label: "Fully AI-generated",
  probs: [0.01, 0.01, 0.02, 0.96],
  confidence: 0.96,
  peakIndex: 3,
  windows: 1,
  tokens: 200,
  truncated: false,
  ...over,
});

/** Distinct English paragraphs (n makes each text unique). */
const english = (n: number) =>
  `Honestly I think that the best way to handle this is to ask your landlord about it first, because they would know what the rules are for the building and what you can do about it. Case ${n}.`;

const post = (
  n: number,
  author = "alice",
  over: Partial<AiStrikeSubject> = {},
): AiStrikeSubject => ({
  itemId: `reddit:www.reddit.com:post:p${n}`,
  kind: "post",
  postId: `reddit:www.reddit.com:post:p${n}`,
  text: english(n),
  author: { id: `reddit:www.reddit.com:user:${author}`, handle: author },
  ...over,
});

const ME = { id: "reddit:www.reddit.com:user:me", username: "me" };

beforeEach(() => {
  setAutoMuteEnabled(true);
  setAutoMuteContext({ ownKeys: ownKeysFor([ME]) });
});

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("auto-mute policy", () => {
  it("is OFF by default, with the documented thresholds", () => {
    setAiLensPolicy({ autoMute: { ...DEFAULT_AUTO_MUTE } });
    expect(DEFAULT_AI_POLICY.autoMute).toEqual({
      enabled: false,
      strikes: 2,
      minConfidence: 0.9,
      minTokens: 120,
    });
    expect(getAiLensPolicy().autoMute.enabled).toBe(false);
    // Off: even a strike-grade verdict records nothing.
    expect(noteAiVerdict(post(1), verdict())).toBeNull();
    expect(noteAiVerdict(post(2), verdict())).toBeNull();
    expect(listAutoMutes()).toEqual([]);
    expect(strikeSummary().people).toBe(0);
  });

  it("a policy saved before auto-mute existed migrates to OFF", () => {
    const store = createMMKV({ id: "janus.aiLensPolicy.v1" });
    store.set(
      "policy",
      JSON.stringify({ light: "dim", full: "hide", auto: "threads" }),
    );
    const p = getAiLensPolicy();
    expect(p.full).toBe("hide");
    expect(p.autoMute).toEqual(DEFAULT_AUTO_MUTE);
  });

  it("coerces stored values — never looser than the floors", () => {
    expect(
      coerceAutoMute({
        enabled: "yes",
        strikes: 1,
        minConfidence: 0.5,
        minTokens: 10,
      }),
    ).toEqual(DEFAULT_AUTO_MUTE);
    expect(
      coerceAutoMute({
        enabled: true,
        strikes: 3,
        minConfidence: 0.95,
        minTokens: 200,
      }),
    ).toEqual({
      enabled: true,
      strikes: 3,
      minConfidence: 0.95,
      minTokens: 200,
    });
    expect(coerceAutoMute(null)).toEqual(DEFAULT_AUTO_MUTE);
    expect(coerceAutoMute({ strikes: Number.NaN })).toEqual(DEFAULT_AUTO_MUTE);
  });

  it("toggling keeps the rest of the policy", () => {
    setAiLensPolicy({ full: "collapse" });
    setAutoMuteEnabled(false);
    expect(getAiLensPolicy()).toMatchObject({
      full: "collapse",
      autoMute: { enabled: false, strikes: 2 },
    });
    setAutoMuteEnabled(true);
    expect(getAiLensPolicy().autoMute.enabled).toBe(true);
  });
});

describe("strike counting", () => {
  it("two separate strike-grade posts → a mute record with evidence", async () => {
    const events: string[] = [];
    subscribeAutoMute((e) => events.push(e.type));
    const first = noteAiVerdict(post(1), verdict(), 1000);
    expect(first).toEqual({ counted: true, strikes: 1, of: 2 });
    expect(listAutoMutes()).toEqual([]);
    expect(strikeSummary(1000)).toEqual({ people: 1, strikes: 1 });

    const second = noteAiVerdict(post(2), verdict({ confidence: 0.93 }), 2000);
    expect(second).toMatchObject({ strikes: 2, of: 2, result: "muted" });
    const [rec] = listAutoMutes();
    expect(rec).toMatchObject({
      key: "reddit:user:alice",
      authorId: "reddit:www.reddit.com:user:alice",
      handle: "alice",
      status: "muted",
      applied: false,
      kept: false,
      at: 2000,
    });
    expect(rec.evidence.map((s) => s.confidence)).toEqual([0.96, 0.93]);
    expect(rec.evidence.every((s) => s.excerpt.length <= EXCERPT_MAX)).toBe(
      true,
    );
    expect(rec.evidence[1].excerpt.endsWith("…")).toBe(true);
    // The strikes moved into the record.
    expect(strikeSummary(2000).people).toBe(0);
    expect(pendingAutoMutes()).toHaveLength(1);
    await flush();
    expect(events).toEqual(["changed", "muted"]);
  });

  it("counts each post/comment once, and each text once", () => {
    noteAiVerdict(post(1), verdict());
    // Re-judged / re-rendered: same item.
    expect(noteAiVerdict(post(1), verdict())).toBeNull();
    // A crosspost: different item, same text.
    expect(
      noteAiVerdict(post(9, "alice", { text: english(1) }), verdict()),
    ).toBeNull();
    expect(listAutoMutes()).toEqual([]);
    expect(strikeSummary().strikes).toBe(1);
  });

  it("dedupes across sessions too (the ledger, not just the memo)", () => {
    noteAiVerdict(post(1), verdict());
    // A new session: the in-memory memo is gone, the ledger isn't.
    __resetAutoMuteMemory();
    setAutoMuteContext({ ownKeys: ownKeysFor([ME]) });
    expect(noteAiVerdict(post(1), verdict())).toBeNull();
    // An edited body of the same comment still doesn't count twice.
    const sameItemNewText = post(1, "alice", { text: english(42) });
    expect(noteAiVerdict(sameItemNewText, verdict())).toBeNull();
    expect(strikeSummary().strikes).toBe(1);
  });

  it("ignores verdicts below the level, confidence and length floors", () => {
    expect(noteAiVerdict(post(1), verdict({ index: 2 }))).toBeNull();
    expect(noteAiVerdict(post(2), verdict({ confidence: 0.89 }))).toBeNull();
    expect(noteAiVerdict(post(3), verdict({ tokens: 119 }))).toBeNull();
    expect(strikeSummary().people).toBe(0);
    expect(
      strikeSkipReason(post(4), verdict({ index: 1 }), DEFAULT_AUTO_MUTE),
    ).toBe("not-top-level");
    expect(
      strikeSkipReason(post(4), verdict({ tokens: 60 }), DEFAULT_AUTO_MUTE),
    ).toBe("too-short");
  });

  it("never counts your own accounts (any instance, by address)", () => {
    expect(noteAiVerdict(post(1, "me"), verdict())).toBeNull();
    expect(noteAiVerdict(post(2, "Me"), verdict())).toBeNull();
    // Lemmy: your account on lemmy.world, read through lemmy.ml.
    setAutoMuteContext({
      ownKeys: ownKeysFor([
        { id: "lemmy:lemmy.world:user:bob", username: "bob" },
      ]),
    });
    const remote: AiStrikeSubject = {
      ...post(3),
      author: { id: "lemmy:lemmy.ml:user:77", handle: "bob@lemmy.world" },
    };
    expect(strikeSkipReason(remote, verdict(), DEFAULT_AUTO_MUTE)).toBe("own");
    // Guests aren't "you".
    expect(ownKeysFor([{ ...ME, isGuest: true }])).toEqual([]);
  });

  it("fails closed until the app says who you are", () => {
    setAutoMuteContext(null);
    expect(noteAiVerdict(post(1), verdict())).toBeNull();
    expect(strikeSummary().people).toBe(0);
  });

  it("skips text that doesn't look English", () => {
    const spanish = post(1, "alice", {
      text: "Creo que la mejor manera de resolver esto es hablar primero con el propietario, porque ellos conocen las reglas del edificio y pueden ayudarte con todo lo que necesitas saber sobre el contrato.",
    });
    const russian = post(2, "alice", {
      text: "Я думаю, что лучший способ решить эту проблему — сначала поговорить с арендодателем, потому что он знает правила здания и может помочь тебе разобраться.",
    });
    expect(strikeSkipReason(spanish, verdict(), DEFAULT_AUTO_MUTE)).toBe(
      "non-english",
    );
    expect(noteAiVerdict(russian, verdict())).toBeNull();
    expect(strikeSummary().people).toBe(0);
  });

  it("skips AutoModerator, bots and moderator notices", () => {
    expect(
      strikeSkipReason(post(1, "AutoModerator"), verdict(), DEFAULT_AUTO_MUTE),
    ).toBe("system");
    expect(
      strikeSkipReason(post(2, "RemindMeBot"), verdict(), DEFAULT_AUTO_MUTE),
    ).toBe("system");
    expect(
      strikeSkipReason(
        post(3, "carol", { distinguished: "moderator" }),
        verdict(),
        DEFAULT_AUTO_MUTE,
      ),
    ).toBe("distinguished");
    noteAiVerdict(post(4, "AutoModerator"), verdict());
    noteAiVerdict(post(5, "AutoModerator"), verdict());
    expect(listAutoMutes()).toEqual([]);
  });

  it("skips people who are already muted", () => {
    setAutoMuteContext({
      ownKeys: ownKeysFor([ME]),
      isMuted: (id) => id.endsWith(":alice"),
    });
    expect(noteAiVerdict(post(1), verdict())).toBeNull();
    expect(noteAiVerdict(post(2), verdict())).toBeNull();
    expect(listAutoMutes()).toEqual([]);
  });

  it("the same person through two Lemmy instances shares one ledger", () => {
    const via = (n: number, instance: string, nativeId: string) => ({
      ...post(n),
      itemId: `lemmy:${instance}:comment:${n}`,
      kind: "comment" as const,
      postId: `lemmy:${instance}:post:1`,
      author: {
        id: `lemmy:${instance}:user:${nativeId}`,
        handle: "dave@lemmy.world",
      },
    });
    noteAiVerdict(via(1, "lemmy.ml", "5"), verdict());
    const r = noteAiVerdict(via(2, "lemmy.world", "dave"), verdict());
    expect(r?.result).toBe("muted");
    expect(listAutoMutes()[0].key).toBe("lemmy:user:dave@lemmy.world");
  });

  it("strikes expire after the TTL", () => {
    noteAiVerdict(post(1), verdict(), 0);
    expect(noteAiVerdict(post(2), verdict(), STRIKE_TTL_MS + 1)).toEqual({
      counted: true,
      strikes: 1,
      of: 2,
    });
    expect(listAutoMutes()).toEqual([]);
  });
});

describe("looksEnglish / isSystemAccount", () => {
  it("accepts ordinary English prose and rejects the rest", () => {
    expect(looksEnglish(english(1))).toBe(true);
    expect(looksEnglish("lol same")).toBe(false); // too few words to tell
    expect(
      looksEnglish(
        "Ich glaube, dass der beste Weg darin besteht, zuerst mit dem Vermieter zu sprechen, weil er die Regeln des Gebäudes kennt und dir helfen kann, alles zu verstehen.",
      ),
    ).toBe(false);
    expect(
      looksEnglish(
        "我认为解决这个问题的最好办法是先和房东谈谈，因为他们知道大楼的规定，也知道你能做些什么。",
      ),
    ).toBe(false);
    // Links and code don't drown the signal.
    expect(
      looksEnglish(
        `${english(2)} See [the docs](https://example.com/es/manual-del-usuario) and \`npm i\`.`,
      ),
    ).toBe(true);
  });

  it("knows the system accounts", () => {
    expect(isSystemAccount("AutoModerator")).toBe(true);
    expect(isSystemAccount("u/AutoModerator")).toBe(true);
    expect(isSystemAccount("[deleted]")).toBe(true);
    expect(isSystemAccount("lemmy_bot@lemmy.world")).toBe(true);
    expect(isSystemAccount("alice")).toBe(false);
  });
});

describe("rate limit → suggestions", () => {
  it(`mutes at most ${AUTO_MUTE_MAX_PER_DAY} a day; the rest are suggestions`, () => {
    const t0 = 10_000;
    for (let i = 0; i < AUTO_MUTE_MAX_PER_DAY + 1; i++) {
      noteAiVerdict(post(i * 2, `user${i}`), verdict(), t0 + i);
      noteAiVerdict(post(i * 2 + 1, `user${i}`), verdict(), t0 + i);
    }
    expect(listAutoMutes()).toHaveLength(AUTO_MUTE_MAX_PER_DAY);
    const sugg = listSuggestions();
    expect(sugg).toHaveLength(1);
    expect(sugg[0]).toMatchObject({ handle: "user10", status: "suggested" });
    // Suggestions are never applied automatically.
    expect(pendingAutoMutes().map((r) => r.handle)).not.toContain("user10");
    // A day later the window has room again.
    const later = t0 + 24 * 60 * 60 * 1000 + 100;
    noteAiVerdict(post(100, "zed"), verdict(), later);
    expect(noteAiVerdict(post(101, "zed"), verdict(), later)?.result).toBe(
      "muted",
    );
    // Accepting a suggestion turns it into an applied, reviewed mute.
    const accepted = acceptSuggestion(sugg[0].key);
    expect(accepted).toMatchObject({
      status: "muted",
      applied: true,
      kept: true,
    });
    expect(listSuggestions()).toEqual([]);
  });
});

describe("review actions", () => {
  const muteAlice = () => {
    noteAiVerdict(post(1), verdict());
    noteAiVerdict(post(2), verdict());
    return listAutoMutes()[0];
  };

  it("release (Undo/Unmute) drops the record + strikes and allowlists", () => {
    const rec = muteAlice();
    markApplied(rec.key);
    const removed = releaseAutoMute(rec.key);
    expect(removed?.key).toBe(rec.key);
    expect(listAutoMutes()).toEqual([]);
    expect(listAllowlist()).toEqual([
      expect.objectContaining({
        key: rec.key,
        handle: "alice",
        authorId: rec.authorId,
      }),
    ]);
    // Never auto-muted again…
    expect(noteAiVerdict(post(3), verdict())).toBeNull();
    expect(noteAiVerdict(post(4), verdict())).toBeNull();
    expect(listAutoMutes()).toEqual([]);
    // …until the user removes them from the allowlist.
    removeFromAllowlist(rec.key);
    noteAiVerdict(post(5), verdict());
    expect(noteAiVerdict(post(6), verdict())?.result).toBe("muted");
  });

  it("reinstate undoes a release", () => {
    const rec = muteAlice();
    const removed = releaseAutoMute(rec.key)!;
    reinstateAutoMute(removed);
    expect(listAutoMutes()[0]).toMatchObject({
      key: rec.key,
      applied: true,
    });
    expect(listAllowlist()).toEqual([]);
  });

  it("keep marks it reviewed", () => {
    const rec = muteAlice();
    keepAutoMute(rec.key);
    expect(listAutoMutes()[0].kept).toBe(true);
  });

  it("reconcile releases applied auto-mutes lifted elsewhere — not pending ones", () => {
    const rec = muteAlice();
    expect(reconcileAutoMutes(() => false)).toEqual([]); // not applied yet
    markApplied(rec.key);
    expect(reconcileAutoMutes(() => true)).toEqual([]);
    expect(reconcileAutoMutes(() => false).map((r) => r.key)).toEqual([
      rec.key,
    ]);
    expect(listAutoMutes()).toEqual([]);
    expect(listAllowlist()[0].key).toBe(rec.key);
  });

  it("strike notes for the chip detail", () => {
    noteAiVerdict(post(1), verdict());
    const n1 = strikeNoteFor(post(1).itemId, post(1).author);
    expect(n1).toEqual({ strike: 1, of: 2, handle: "alice", status: null });
    expect(strikeNoteText(n1!)).toBe("Strike 1 of 2 toward auto-mute");
    noteAiVerdict(post(2), verdict());
    const n2 = strikeNoteFor(post(2).itemId); // found without the author too
    expect(n2).toMatchObject({ strike: 2, status: "muted" });
    expect(strikeNoteText(n2!)).toMatch(
      /^Strike 2 of 2 — alice was auto-muted in Janus by AI Lens/,
    );
    expect(strikeNoteFor("reddit:www.reddit.com:post:none")).toBeNull();
    // Feature off → no notes at all.
    setAutoMuteEnabled(false);
    expect(strikeNoteFor(post(1).itemId)).toBeNull();
  });

  it("authorKey falls back to the id when there's no handle", () => {
    expect(authorKey({ id: "reddit:www.reddit.com:user:x", handle: "x" })).toBe(
      "reddit:user:x",
    );
    expect(authorKey({ id: "weird" })).toBe("weird");
  });
});

/**
 * A thread too big to arrive in one piece, for demo mode: "Sintel is fifteen
 * years old" in !movies (9004) keeps back what a Lemmy server would. Added to
 * the demo Lemmy adapter from outside, so index.ts stays the fixtures.
 *
 *  - Open it: a back-and-forth that ends eight levels down in "Load 4 more
 *    replies", a comment that says "Load 5 more replies", and "Load more
 *    comments" after the last one.
 *  - Notifications: night_owl_dev's reply is past the first page, so it opens
 *    as one conversation with "Show full thread"; curious_penguin's is behind
 *    a "Load more", and joins the thread there.
 *  - Pull it down: another comment has come in, and the count and score moved.
 *    Search communities for "demo:fail-thread" and the next pull fails.
 */

import type { SourceAdapter } from "../../core/adapter";
import { hangContinuation, missingReplies } from "../../core/comment-tree";
import { NetworkError, NotFoundError } from "../../core/errors";
import { buildId, dedupKey, parseId, type JanusId } from "../../core/ids";
import type { Comment, Notification } from "../../core/model";
import { Vote } from "../../core/vote";

const THREAD = "9004";
const MIN = 60_000;
/** Levels sent at once, as Lemmy does. */
const LEVELS = 8;

interface Said {
  id: number;
  parent?: number;
  who: string;
  body: string;
  score?: number;
  ageMins?: number;
  /** Held back from the first page. */
  held?: boolean;
}

const BACK_AND_FORTH = [
  "The render farm story is the best part. They nearly ran out of time.",
  "Wasn't that the one before, Big Buck Bunny?",
  "No, Sintel was the one with the crunch. There's a making-of.",
  "Link? I've only seen the durian one.",
  "Durian *was* Sintel. That was the project's code name.",
  "Huh. So I've had the fruit poster on my wall for the wrong film?",
  "For the right film, under the wrong name.",
  "This is my favourite kind of thread.",
  "Same. We should print it and hang it next to the poster.",
  "In Comic Sans.",
  "Get out.",
  "Fine. Helvetica.",
];

const ROOTS: Said[] = [
  {
    id: 100,
    who: "markdown_maven",
    body: "Still holds up on a phone. The market chase especially.",
    score: 128,
  },
  ...BACK_AND_FORTH.map((body, i) => ({
    id: 200 + i,
    parent: i ? 199 + i : undefined,
    who: i % 2 ? "thread_regular" : "openweb_enjoyer",
    body,
    score: 90 - i * 6,
  })),
  {
    id: 300,
    who: "demo_reader",
    body: "Does anyone know if the 4K version is still up?",
    score: 41,
  },
  {
    id: 301,
    parent: 300,
    held: true,
    who: "curious_penguin",
    body: "It is! Same page as the others, just further down.",
    score: 22,
  },
  ...[
    "It was there last week.",
    "The mirror has it too.",
    "Seconded, the mirror is faster.",
    "4K on a phone screen, though?",
  ].map((body, i) => ({
    id: 302 + i,
    parent: 300,
    held: true,
    who: ["daily_lurker", "git_blame_me", "two_faced_fan"][i % 3],
    body,
    score: 9 - i,
  })),
  {
    id: 400,
    who: "touched_grass_once",
    body: "The ending still gets me every single time.",
    score: 33,
  },
  // Page two.
  {
    id: 500,
    held: true,
    who: "git_blame_me",
    body: "Unpopular opinion: Tears of Steel had the better soundtrack.",
    score: 6,
  },
  {
    id: 501,
    parent: 500,
    held: true,
    who: "demo_reader",
    body: "Better drums. Sintel has the better *theme*.",
    score: 11,
  },
  {
    id: 502,
    parent: 501,
    held: true,
    ageMins: 6,
    who: "night_owl_dev",
    body: "Okay, I came in to argue and you're right. It's been stuck in my head since.",
    score: 3,
  },
  ...["Watched it with my kids last night.", "The dragon rig is on the wiki."]
    .concat(["Fifteen years. I feel old.", "Saving this for the flight."])
    .map((body, i) => ({
      id: 510 + i,
      held: true,
      who: ["daily_lurker", "two_faced_fan"][i % 2],
      body,
      score: 4 - i,
    })),
];

const NEWS = [
  "Just finished it. Why did nobody warn me?",
  "Here from the front page. Adding it to tonight's list.",
  "The short's own page has the shot breakdowns, if you like those.",
];

export function addThreadExtras(
  a: SourceAdapter,
  /** Search commands to add ours to (index.ts DEMO_COMMANDS). */
  commands: Record<string, () => string>,
): SourceAdapter {
  const base = {
    getPost: a.getPost.bind(a),
    getComments: a.getComments.bind(a),
    getInbox: a.getInbox.bind(a),
  };
  const started = Date.now();
  let failNext = false;
  let reads = 0;
  commands["demo:fail-thread"] = () => {
    failNext = true;
    return "The next load of the Sintel thread fails";
  };
  const beat = () => new Promise((r) => setTimeout(r, 700));

  const cid = (n: number) =>
    buildId({
      source: "lemmy",
      instance: a.instance,
      kind: "comment",
      nativeId: `${THREAD}${n}`,
    });
  const author = (name: string) => ({
    id: buildId({
      source: "lemmy",
      instance: a.instance,
      kind: "user",
      nativeId: name,
    }),
    username: name,
    handle: name,
  });
  const news = (): Said[] =>
    NEWS.slice(0, Math.max(0, reads - 1)).map((body, i) => ({
      id: 600 + i,
      who: "daily_lurker",
      body,
      score: 1,
      ageMins: 0,
    }));
  const all = () => [...news(), ...ROOTS];
  const above = (s: Said): Said[] => {
    const parent = s.parent ? all().find((o) => o.id === s.parent) : undefined;
    return parent ? [...above(parent), parent] : [];
  };

  /** Those comments, each saying what it's short of, as the adapter would. */
  const asComments = (said: Said[], postId: JanusId): Comment[] => {
    const items = said.map((s): Comment => {
      const id = cid(s.id);
      return {
        id,
        dedupKey: dedupKey(String(id)),
        source: "lemmy",
        instance: a.instance,
        postId,
        parentId: s.parent ? cid(s.parent) : undefined,
        author: author(s.who),
        body: { text: s.body, markdown: s.body },
        createdAt: started - (s.ageMins ?? 90 + (s.id % 50)) * MIN,
        score: s.score ?? 1,
        scoreHidden: false,
        userVote: Vote.None,
        saved: false,
        isOP: s.who === "markdown_maven",
        isStickied: false,
        distinguished: null,
        depth: above(s).length,
        childCount: all().filter((o) => above(o).some((p) => p.id === s.id))
          .length,
        permalinkRoute: {
          source: "lemmy",
          instance: a.instance,
          kind: "post",
          params: { id: THREAD },
        },
        ext: {
          source: "lemmy",
          apId: `https://${a.instance}/comment/${THREAD}${s.id}`,
          local: true,
        },
      };
    });
    const missing = missingReplies(items);
    for (const c of items) {
      const missingCount = missing.get(c.id);
      if (missingCount)
        c.loadMore = {
          kind: "lemmy-subtree",
          parentId: Number(parseId(c.id).nativeId),
          depth: c.depth + 1,
          missingCount,
        };
    }
    return items;
  };
  const said = (native: string | number) =>
    all().find((s) => `${THREAD}${s.id}` === String(native));

  a.getComments = async (postId, opts) => {
    if (parseId(postId).nativeId !== THREAD)
      return base.getComments(postId, opts);
    // A refresh, or a comment looked for, takes a moment to watch.
    if (reads > 0 || opts.parentId) await beat();
    if (failNext) {
      failNext = false;
      throw new NetworkError("Demo: the thread didn't load", 503);
    }
    if (opts.parentId) {
      const it = said(parseId(opts.parentId).nativeId);
      if (!it) throw new NotFoundError("Comment not found.");
      const root = above(it)[0] ?? it;
      return {
        items: asComments(
          all().filter(
            (s) => s === root || above(s).some((p) => p.id === root.id),
          ),
          postId,
        ),
      };
    }
    reads++;
    const items = asComments(
      all().filter((s) => !s.held && above(s).length < LEVELS),
      postId,
    );
    hangContinuation(items, {
      kind: "lemmy-roots",
      page: 2,
      shown: [],
      depth: 0,
    });
    // Your own replies this session, which the demo adapter keeps.
    const yours = (await base.getComments(postId, opts)).items.filter((c) =>
      parseId(c.id).nativeId.startsWith("demo-reply-"),
    );
    return { items: [...items, ...yours] };
  };

  const loadMore = a.loadMoreComments.bind(a);
  a.loadMoreComments = async (postId, ref) => {
    if (parseId(postId).nativeId !== THREAD) return loadMore(postId, ref);
    await beat();
    if (ref.kind === "lemmy-roots")
      return asComments(
        all().filter((s) => (above(s)[0] ?? s).id >= 500 && s.held),
        postId,
      );
    if (ref.kind !== "lemmy-subtree") return [];
    const parent = said(ref.parentId);
    return asComments(
      all().filter(
        (s) => s === parent || above(s).some((p) => p.id === parent?.id),
      ),
      postId,
    );
  };

  a.getPost = async (id) => {
    const post = await base.getPost(id);
    if (parseId(id).nativeId !== THREAD || reads < 2) return post;
    return {
      ...post,
      score: post.score + 7 * (reads - 1),
      commentCount: post.commentCount + Math.min(reads - 1, NEWS.length),
    };
  };

  a.getInbox = async (filter, page) => {
    const listed = await base.getInbox(filter, page);
    // Both were read before, so they aren't in an unread list.
    if (page?.cursor || filter === "messages" || String(filter) === "unread")
      return listed;
    const replies = [502, 301].map((n): Notification => {
      const s = ROOTS.find((o) => o.id === n)!;
      const id = buildId({
        source: "lemmy",
        instance: a.instance,
        kind: "message",
        nativeId: `demo-thread-${n}`,
      });
      return {
        id,
        dedupKey: dedupKey(String(id)),
        source: "lemmy",
        instance: a.instance,
        kind: "commentReply",
        read: true,
        createdAt: started - (s.ageMins ?? 55) * MIN,
        author: author(s.who),
        subject: "Sintel is fifteen years old and still gorgeous",
        body: { text: s.body, markdown: s.body },
        contextRoute: {
          source: "lemmy",
          instance: a.instance,
          kind: "post",
          params: { id: THREAD, commentId: `${THREAD}${n}` },
        },
        ext: { source: "lemmy", apId: "", local: true },
      };
    });
    return { ...listed, items: [...replies, ...listed.items] };
  };
  return rememberYours(a);
}

/**
 * Has a demo adapter keep your votes and saves, so that comments read again
 * (a refresh, another sort) come with them, as from a server.
 */
function rememberYours(a: SourceAdapter): SourceAdapter {
  const votes = new Map<JanusId, Vote>();
  const saves = new Map<JanusId, boolean>();
  const yours = (items: Comment[]) =>
    items.map((c) => {
      const userVote = votes.get(c.id) ?? c.userVote;
      return {
        ...c,
        userVote,
        score: c.score + userVote - c.userVote,
        saved: saves.get(c.id) ?? c.saved,
      };
    });
  const vote = a.vote.bind(a);
  a.vote = (id, v) => {
    votes.set(id, v);
    return vote(id, v);
  };
  const save = a.save.bind(a);
  a.save = (id, on) => {
    saves.set(id, on);
    return save(id, on);
  };
  const getComments = a.getComments.bind(a);
  a.getComments = async (postId, opts) => {
    const page = await getComments(postId, opts);
    return { ...page, items: yours(page.items) };
  };
  const loadMore = a.loadMoreComments.bind(a);
  a.loadMoreComments = async (postId, ref) =>
    yours(await loadMore(postId, ref));
  return a;
}

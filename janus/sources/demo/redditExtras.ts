/**
 * What only Reddit does, for demo mode: comments it holds back, and
 * communities it won't show. Added to the demo Reddit adapter from outside,
 * so index.ts stays the fixtures and the writes.
 *
 *  - The "TIL the Roman god Janus" thread (demo1) has a "Load 3 more
 *    replies" row, a "Continue this thread" one inside what that loads, and
 *    "Load … more comments" after the last comment, whose author has flair.
 *  - Search for "demo_closed" (the drawer's Jump to community) to open a
 *    private community, one waiting on an age check, a banned one and a
 *    quarantined one, whose Continue lets you in.
 *  - A multireddit, "Weekend reading", of the feed's first two communities:
 *    its feed and a search inside it keep to those.
 *  - Your profile's Upvoted, Downvoted and Hidden tabs: two of the feed's
 *    posts, one, and none, which shows what an empty one says.
 */

import type { OwnPostList, SourceAdapter } from "../../core/adapter";
import { hangContinuation } from "../../core/comment-tree";
import { GatedContentError } from "../../core/errors";
import { buildId, dedupKey, parseId, type JanusId } from "../../core/ids";
import type {
  Comment,
  Community,
  LoadMoreRef,
  Multireddit,
  Post,
} from "../../core/model";
import { Vote } from "../../core/vote";
import { communityDenied } from "../reddit/accessAnswer";

const THREAD = "demo1";
const GIF =
  "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/86/JWST_Segment_Alignment.gif/330px-JWST_Segment_Alignment.gif";

const CLOSED: Record<string, (name: string) => Error> = {
  demo_closed_private: (n) => communityDenied("private", n),
  demo_closed_age_check: (n) => communityDenied("age", n),
  demo_closed_banned: (n) => communityDenied("banned", n),
  demo_closed_quarantine: (n) =>
    new GatedContentError({
      communityName: n,
      warning:
        "Demo: Reddit quarantined this community. Continue tells it you've read this.",
      optInKind: "quarantine",
    }),
};

const more = (
  childIds: string[],
  depth: number,
  missingCount?: number,
): LoadMoreRef => ({
  kind: "reddit",
  childIds,
  depth,
  ...(missingCount && { missingCount }),
});

/** Hidden comments, by the id a stub names. "" is "continue this thread". */
const HIDDEN: Record<string, { author: string; body: string }[]> = {
  reply1: [
    {
      author: "curious_penguin",
      body: `Two faces, one feed ![emote](https://picsum.photos/seed/blob/96/96.jpg)`,
    },
  ],
  reply2: [
    { author: "daily_lurker", body: `![gif](${GIF})` },
    { author: "two_faced_fan", body: "That's all 18 segments lined up." },
  ],
  "": [
    { author: "daily_lurker", body: "This one was past the depth limit." },
    { author: "two_faced_fan", body: "And it still hangs in the right place." },
  ],
  root1: [{ author: "night_owl_dev", body: "Here from page two." }],
  root2: [{ author: "openweb_enjoyer", body: "Me too, further down." }],
};

/** Which of the feed's posts each of your own lists has, and your vote. */
const OWN_POSTS: Record<OwnPostList, [from: number, to: number, vote: Vote]> = {
  upvoted: [0, 2, Vote.Up],
  downvoted: [2, 3, Vote.Down],
  hidden: [0, 0, Vote.None],
};

const isIn = (communities: { id: JanusId }[]) => (p: Post) =>
  communities.some((c) => c.id === p.community.id);

export function addRedditExtras(a: SourceAdapter): SourceAdapter {
  const base = {
    getFeed: a.getFeed.bind(a),
    getComments: a.getComments.bind(a),
    getCommunity: a.getCommunity.bind(a),
    searchCommunities: a.searchCommunities.bind(a),
    search: a.search.bind(a),
  };
  const opened = new Set<string>();
  const closedName = (id?: JanusId): string | undefined => {
    const name = id && parseId(id).nativeId;
    return name && CLOSED[name] && !opened.has(name) ? name : undefined;
  };
  const closedCommunity = async (name: string): Promise<Community> => {
    const [like] = await a.getSubscriptions();
    const id = buildId({
      source: "reddit",
      instance: a.instance,
      kind: "community",
      nativeId: name,
    });
    return {
      ...like,
      id,
      dedupKey: dedupKey(String(id)),
      name,
      handle: `r/${name}`,
    };
  };

  a.getFeed = async (query, page) => {
    const name = closedName(query.communityId);
    if (name) throw CLOSED[name](name);
    const all = await base.getFeed(query, page);
    if (!query.multiId) return all;
    const [multi] = await a.getMultireddits!();
    return { ...all, items: all.items.filter(isIn(multi.communities)) };
  };
  a.getMultireddits = async () => {
    const { items } = await base.getFeed({}, {});
    const refs = new Map(items.map((p) => [p.community.id, p.community]));
    const path = "user/demo_reader/m/weekend_reading";
    const id = buildId({
      source: "reddit",
      instance: a.instance,
      kind: "multireddit",
      nativeId: path,
    });
    const multi: Multireddit = {
      id,
      dedupKey: dedupKey(String(id)),
      source: "reddit",
      instance: a.instance,
      name: "Weekend reading",
      communities: [...refs.values()].slice(0, 2),
      permalinkRoute: {
        source: "reddit",
        instance: a.instance,
        kind: "multireddit",
        params: { path },
      },
    };
    return [multi];
  };
  a.search = async (q, kind, opts) => {
    const found = await base.search(q, kind, opts);
    if (kind !== "posts" || !opts.communityIds) return found;
    const inside = isIn(opts.communityIds.map((id) => ({ id })));
    return { ...found, items: (found.items as Post[]).filter(inside) };
  };
  a.getCommunity = async (id) => {
    const name = parseId(id).nativeId;
    return CLOSED[name] ? closedCommunity(name) : base.getCommunity(id);
  };
  a.searchCommunities = async (q, page) => {
    const found = await base.searchCommunities(q, page);
    const needle = q
      .trim()
      .toLowerCase()
      .replace(/^\/?r\//, "");
    if (needle.length < 4) return found;
    const names = Object.keys(CLOSED).filter((n) => n.includes(needle));
    return {
      ...found,
      items: [
        ...found.items,
        ...(await Promise.all(names.map(closedCommunity))),
      ],
    };
  };
  a.getOwnPosts = async (list) => {
    const { items } = await base.getFeed({}, {});
    const [from, to, userVote] = OWN_POSTS[list];
    return { items: items.slice(from, to).map((p) => ({ ...p, userVote })) };
  };
  a.optInToCommunity = async (id) => {
    opened.add(parseId(id).nativeId);
  };

  // What a loaded comment is modelled on, and what was asked for so far.
  let like: Comment | undefined;
  a.getComments = async (postId, opts) => {
    const page = await base.getComments(postId, opts);
    if (parseId(postId).nativeId !== THREAD || !page.items.length) return page;
    const items = page.items.map((c, i) =>
      i === 0
        ? { ...c, loadMore: more(["reply1", "reply2"], 1, 3) }
        : { ...c, author: { ...c.author, flair: { text: "Roman history" } } },
    );
    like = items[0];
    hangContinuation(items, more(["root1", "root2"], 0, 1_790));
    return { ...page, items };
  };
  a.loadMoreComments = async (postId, ref) => {
    await new Promise((r) => setTimeout(r, 500));
    if (!like || ref.kind !== "reddit") return [];
    const parentOf = like;
    const out: Comment[] = [];
    for (const id of ref.childIds.length ? ref.childIds : [""]) {
      let parentId = (
        ref.depth === 0
          ? undefined
          : ref.childIds.length
            ? parentOf.id
            : ref.parentId
      ) as JanusId | undefined;
      HIDDEN[id].forEach((h, i) => {
        const own = buildId({
          source: "reddit",
          instance: a.instance,
          kind: "comment",
          nativeId: `t1_${THREAD}${id || "deep"}${i}`,
        });
        out.push({
          ...parentOf,
          id: own,
          dedupKey: dedupKey(String(own)),
          postId,
          parentId,
          depth: ref.depth + i,
          author: {
            id: buildId({
              source: "reddit",
              instance: a.instance,
              kind: "user",
              nativeId: h.author,
            }),
            username: h.author,
            handle: `u/${h.author}`,
          },
          body: { text: h.body, markdown: h.body },
          score: 40 - out.length,
          isOP: false,
          loadMore: undefined,
          continuation: undefined,
        });
        parentId = own;
      });
      const last = out[out.length - 1];
      if (id === "reply2")
        last.loadMore = {
          ...more([], last.depth + 1),
          parentId: last.id,
        } as LoadMoreRef;
    }
    return out;
  };
  return a;
}

/**
 * Answers in the shape the two APIs give them (December 2026), cut down and
 * with the people and their words made up.
 */
import type { AlgoliaHit, AlgoliaItem, FirebaseItem } from "../api";

/** search?tags=(story,poll),(story_…): a link, with the fields it has. */
export const HIT_LINK: AlgoliaHit = {
  objectID: "501",
  author: "ada",
  created_at_i: 1_798_490_167,
  title: "A lock-free queue, explained slowly [pdf] (2014)",
  url: "https://example.com/papers/queue.pdf",
  points: 1426,
  num_comments: 317,
  _tags: ["story", "author_ada", "story_501", "front_page"],
  story_id: 501,
};

/** A text post: no `url` at all, and `story_text`. */
export const HIT_ASK: AlgoliaHit = {
  objectID: "502",
  author: "grace",
  created_at_i: 1_798_487_710,
  title: "Ask HN: What do you keep in snake_case?",
  story_text:
    'I&#x27;ve <i>tried</i> both.<p>See <a href="https:&#x2F;&#x2F;example.com&#x2F;a" rel="nofollow">https:&#x2F;&#x2F;example.com&#x2F;a</a>',
  points: 79,
  num_comments: 26,
  _tags: ["story", "author_grace", "story_502", "ask_hn"],
  story_id: 502,
};

export const HIT_SHOW: AlgoliaHit = {
  objectID: "503",
  author: "linus",
  created_at_i: 1_798_480_000,
  title: "Show HN: A tiny terminal",
  url: "https://github.com/example/tiny",
  points: 44,
  num_comments: 4,
  _tags: ["story", "author_linus", "story_503", "show_hn"],
  story_id: 503,
};

/** search_by_date?tags=job: no points, no comments, and no `story_…` tag. */
export const HIT_JOB: AlgoliaHit = {
  objectID: "504",
  author: "founder",
  created_at_i: 1_798_286_409,
  title: "Acme (YC P26) Is Hiring in Austin, TX",
  url: "https://example.com/careers",
  _tags: ["job", "author_founder"],
};

/** search_by_date?tags=comment,author_…: names its story, has no points. */
export const HIT_COMMENT: AlgoliaHit = {
  objectID: "610",
  author: "ada",
  created_at_i: 1_798_491_000,
  comment_text: "It&#x27;s the <i>second</i> fence that matters.",
  parent_id: 605,
  story_id: 501,
  story_title: "A lock-free queue, explained slowly",
  _tags: ["comment", "author_ada", "story_501"],
};

export const FIREBASE_JOB: FirebaseItem = {
  id: 504,
  type: "job",
  by: "founder",
  score: 1,
  time: 1_798_286_409,
  title: "Acme (YC P26) Is Hiring in Austin, TX",
  url: "https://example.com/careers",
};

const reply = (
  id: number,
  author: string | null,
  text: string | null,
  parent_id: number,
  children: AlgoliaItem[] = [],
): AlgoliaItem => ({
  id,
  type: "comment",
  author,
  text,
  parent_id,
  story_id: 501,
  points: null,
  title: null,
  url: null,
  created_at_i: 1_798_490_000 + id,
  children,
});

/** items/501: the thread, oldest first at every level. */
export const TREE: AlgoliaItem = {
  id: 501,
  type: "story",
  author: "ada",
  created_at_i: 1_798_490_167,
  title: "A lock-free queue, explained slowly",
  url: "https://example.com/papers/queue.pdf",
  text: null,
  points: 1426,
  parent_id: null,
  children: [
    reply(601, "grace", "First.", 501, [
      reply(604, "ada", "Thanks!", 601, [reply(607, "grace", "Sure.", 604)]),
      reply(606, "linus", "Second reply.", 601),
    ]),
    // Deleted, but answered: a stub holds its replies up.
    reply(602, null, null, 501, [reply(605, "linus", "What did it say?", 602)]),
    // Deleted with nothing under it.
    reply(603, null, null, 501),
    reply(608, "barbara", "Late but best.", 501),
  ],
};

/** item/501: the ranked order of the top level (609 isn't indexed yet). */
export const FIREBASE_STORY: FirebaseItem = {
  id: 501,
  type: "story",
  by: "ada",
  score: 1430,
  descendants: 320,
  time: 1_798_490_167,
  title: "A lock-free queue, explained slowly",
  url: "https://example.com/papers/queue.pdf",
  kids: [608, 601, 609, 602, 603],
};

export const FIREBASE_FRESH: FirebaseItem = {
  id: 609,
  type: "comment",
  by: "ken",
  text: "Just posted.",
  time: 1_798_495_000,
  parent: 501,
};

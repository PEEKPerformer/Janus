/**
 * Demo mode's Hacker News: the real adapter over invented answers, in the
 * shape the two APIs give them (sources/hn/api.ts). So what the demo shows is
 * what the app makes of the site's own HTML, rankings and gaps.
 */
import { NotFoundError } from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import { HnAdapter } from "../hn/hn-adapter";
import { createFakeHnSite } from "./hnSite";
import type {
  AlgoliaHit,
  AlgoliaItem,
  AlgoliaPage,
  FirebaseItem,
  FirebaseUser,
} from "../hn/api";

const NOW = Math.floor(Date.now() / 1000);
const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Said {
  by: string | null;
  /** Seconds ago. */
  ago: number;
  /** The site's HTML; null for a deleted comment. */
  html: string | null;
  replies?: Said[];
  /** Posted a moment ago: the search index hasn't got it yet. */
  fresh?: boolean;
}

interface DemoStory {
  id: number;
  by: string;
  ago: number;
  points: number;
  title: string;
  url?: string;
  html?: string;
  type?: "job";
  comments?: Said[];
}

const link = (url: string) => {
  const shown = url.length > 60 ? `${url.slice(0, 57)}...` : url;
  return `<a href="${url.replace(/\//g, "&#x2F;")}" rel="nofollow">${shown.replace(/\//g, "&#x2F;")}</a>`;
};

/** In the order the front page ranks them. */
const STORIES: DemoStory[] = [
  {
    id: 47_000_310,
    by: "numismatist",
    ago: 3 * HOUR,
    points: 512,
    title: "Janus: the Roman god of doorways, and of reading two sites at once",
    // The same page as the TIL post, so the merged feed folds them together
    // and that thread can say where else it was discussed.
    url: "https://en.wikipedia.org/wiki/Janus",
    comments: [
      {
        by: "brass_key",
        ago: 100 * MIN,
        html:
          "&gt; His temple&#x27;s doors were open in wartime, and shut in peace.<p>" +
          "They were shut so rarely that Augustus <i>boasted</i> of managing it three times.",
        replies: [
          {
            by: "numismatist",
            ago: 80 * MIN,
            html: "Nero put the closed doors on his coins. That&#x27;s how good the news was.",
            replies: [
              {
                by: "two_faced_fan",
                ago: 60 * MIN,
                html:
                  "Those are cheap, too, if anyone wants one: " +
                  link("https://en.wikipedia.org/wiki/Roman_currency"),
              },
            ],
          },
          {
            by: "slow_reader",
            ago: 2 * MIN,
            html: "Peace with a changelog. I like it.",
          },
        ],
      },
      {
        by: "hinge_theory",
        ago: 150 * MIN,
        html:
          "Obligatory: a door is a function with two callers. In our codebase:<p>" +
          "<pre><code>  def janus(left, right, **kwargs):\n      # looks both ways, always\n      return zip(left, right)\n</code></pre>\n" +
          "`zip` stops at the shorter side, so `__exit__` never runs. Ask me how I know.",
      },
      {
        by: null,
        ago: 140 * MIN,
        html: null,
        replies: [
          {
            by: "brass_key",
            ago: 130 * MIN,
            html: "For anyone wondering, it was a pun about portals. You missed nothing.",
          },
        ],
      },
      {
        by: "calendar_nerd",
        ago: 170 * MIN,
        html:
          "January is his month, but only since the 2nd century BC or so[1]. Before that the year began in March, which is why September through December are named seven to ten.<p>" +
          "[1]: " +
          link("https://en.wikipedia.org/wiki/Roman_calendar"),
      },
      {
        by: "just_landed",
        ago: 30,
        html: "Came for the mythology, stayed for the `zip` bug.",
        fresh: true,
      },
    ],
  },
  {
    id: 47_000_290,
    by: "orbital_mech",
    ago: 5 * HOUR,
    points: 1_204,
    title: "How the James Webb telescope lined up its eighteen mirrors",
    url: "https://science.nasa.gov/mission/webb/",
    comments: [
      {
        by: "curious_penguin",
        ago: 4 * HOUR,
        html: "The part where each mirror had to be found first, by nudging it and seeing which dot moved, is wonderful.",
      },
      {
        by: "orbital_mech",
        ago: 3 * HOUR,
        html: "Submitter here. The steps are about 7 nanometres. Happy to answer what I can.",
      },
    ],
  },
  {
    id: 47_000_305,
    by: "first_timer",
    ago: 2 * HOUR,
    points: 187,
    title: "Ask HN: What small tool do you miss when it's not there?",
    html:
      "Mine is a pencil sharpener that keeps its shavings.<p>" +
      "Rules I made up:<p>1. It fits in a pocket.<p>2. You&#x27;d notice within a day.<p>" +
      "Not looking for apps, but I won&#x27;t stop you.",
    comments: [
      {
        by: "slow_reader",
        ago: 90 * MIN,
        html: "A bookmark with a ruler on it. I&#x27;ve had #3 for a decade; #1 and #2 are inside library books.",
      },
      {
        by: "hinge_theory",
        ago: 40 * MIN,
        html: "A 4mm hex key. *Everything* I own is held together by 4mm bolts.",
        replies: [
          {
            by: "first_timer",
            ago: 20 * MIN,
            html: "This is the correct answer, and it isn&#x27;t close.",
          },
        ],
      },
    ],
  },
  {
    id: 47_000_301,
    by: "night_owl_dev",
    ago: 4 * HOUR,
    points: 96,
    title: "Show HN: I made a clock that only tells you if you're early",
    url: "https://github.com/topics/clock",
    html: "Weekend project. It has one light. The light is usually off.",
    comments: [
      {
        by: "calendar_nerd",
        ago: 3 * HOUR,
        html: "Does it handle daylight saving, or does it just get smug for an hour?",
      },
    ],
  },
  {
    id: 47_000_270,
    by: "archivist",
    ago: 9 * HOUR,
    points: 338,
    title: "The Mother of All Demos (1968) [video]",
    url: "https://en.wikipedia.org/wiki/The_Mother_of_All_Demos",
  },
  {
    id: 47_000_299,
    by: "acme_robotics",
    ago: 6 * HOUR,
    points: 1,
    type: "job",
    title: "Acme Robotics (YC P26) Is Hiring a Firmware Engineer in Leeds",
    url: "https://www.ycombinator.com/jobs",
  },
  {
    id: 47_000_260,
    by: "markdown_maven",
    ago: 11 * HOUR,
    points: 74,
    title:
      "On the design of comment sections that people read to the end [pdf]",
    url: "https://example.com/papers/comment-sections.pdf",
  },
  {
    id: 47_000_120,
    by: "blender_fan",
    ago: 2 * DAY,
    points: 2_310,
    title: "Sintel: a film whose every source file you can open",
    url: "https://durian.blender.org/",
  },
  {
    id: 47_000_312,
    by: "just_landed",
    ago: 4 * MIN,
    points: 2,
    title: "Reading RFCs for fun: a beginner's guide",
    url: "https://www.rfc-editor.org/",
  },
];

const PEOPLE: Record<string, { karma: number; about?: string }> = {
  numismatist: {
    karma: 8_412,
    about:
      "Coins, mostly Roman. Some C.<p>" +
      link("https://en.wikipedia.org/wiki/Numismatics"),
  },
  first_timer: { karma: 188 },
  orbital_mech: { karma: 21_034, about: "Things that point at other things." },
};

// --- The answers ----------------------------------------------------------------

/** A comment's number: higher the newer it is, as on the site. */
const numberOf = (story: DemoStory, c: Said) =>
  story.id * 10 + Math.max(0, 9 * DAY - c.ago);

function treeOf(story: DemoStory, said: Said[], parent: number): AlgoliaItem[] {
  return said
    .filter((c) => !c.fresh)
    .map((c) => {
      const id = numberOf(story, c);
      return {
        id,
        type: "comment",
        author: c.by,
        text: c.html,
        created_at_i: NOW - c.ago,
        parent_id: parent,
        story_id: story.id,
        children: treeOf(story, c.replies ?? [], id),
      };
    })
    .sort((a, b) => a.id - b.id);
}

function itemOf(story: DemoStory): FirebaseItem {
  return {
    id: story.id,
    type: story.type ?? "story",
    by: story.by,
    time: NOW - story.ago,
    title: story.title,
    url: story.url,
    text: story.html,
    score: story.points,
    descendants: countOf(story.comments),
    kids: story.comments?.map((c) => numberOf(story, c)),
  };
}

const countOf = (said: Said[] = []): number =>
  said.reduce((n, c) => n + (c.html ? 1 : 0) + countOf(c.replies), 0);

function hitOf(story: DemoStory): AlgoliaHit {
  return {
    objectID: String(story.id),
    author: story.by,
    created_at_i: NOW - story.ago,
    title: story.title,
    url: story.url,
    story_text: story.html,
    points: story.type ? null : story.points,
    num_comments: story.type ? null : countOf(story.comments),
    story_id: story.id,
    _tags: [story.type ?? "story", `author_${story.by}`, `story_${story.id}`],
  };
}

interface Placed {
  story: DemoStory;
  c: Said;
  parent: number;
}
function everythingSaid(): Placed[] {
  const out: Placed[] = [];
  const walk = (story: DemoStory, said: Said[] = [], parent: number) => {
    for (const c of said) {
      out.push({ story, c, parent });
      walk(story, c.replies, numberOf(story, c));
    }
  };
  for (const s of STORIES) walk(s, s.comments, s.id);
  return out;
}

const commentHit = ({ story, c, parent }: Placed): AlgoliaHit => ({
  objectID: String(numberOf(story, c)),
  author: c.by,
  created_at_i: NOW - c.ago,
  comment_text: c.html,
  parent_id: parent,
  story_id: story.id,
  story_title: story.title,
  _tags: ["comment", `author_${c.by}`, `story_${story.id}`],
});

const commentItem = ({ story, c, parent }: Placed): FirebaseItem => ({
  id: numberOf(story, c),
  type: "comment",
  by: c.by ?? undefined,
  text: c.html ?? undefined,
  time: NOW - c.ago,
  parent,
  deleted: c.html === null || undefined,
  kids: c.replies?.map((r) => numberOf(story, r)),
});

const LISTS: Record<string, () => DemoStory[]> = {
  topstories: () => STORIES,
  newstories: () =>
    STORIES.filter((s) => !s.type).sort((a, b) => a.ago - b.ago),
  beststories: () =>
    STORIES.filter((s) => !s.type).sort((a, b) => b.points - a.points),
  askstories: () => STORIES.filter((s) => s.title.startsWith("Ask HN")),
  showstories: () => STORIES.filter((s) => s.title.startsWith("Show HN")),
  jobstories: () => STORIES.filter((s) => s.type === "job"),
};

function search(params: Map<string, string>): AlgoliaPage {
  const tags = params.get("tags") ?? "";
  const q = (params.get("query") ?? "").toLowerCase();
  const has = (...any: (string | null | undefined)[]) =>
    !q || any.some((s) => s?.toLowerCase().includes(q));
  const ids = new Set([...tags.matchAll(/story_(\d+)/g)].map((m) => m[1]));
  const who = /author_([\w-]+)/.exec(tags)?.[1];
  const stories = /\b(?:story|poll|job|ask_hn|show_hn)\b/.test(tags)
    ? STORIES.filter(
        (s) =>
          (tags === "job") === !!s.type &&
          (!tags.includes("ask_hn") || s.title.startsWith("Ask HN")) &&
          (!tags.includes("show_hn") || s.title.startsWith("Show HN")) &&
          (!ids.size || ids.has(String(s.id))) &&
          (!who || s.by === who) &&
          (params.has("restrictSearchableAttributes")
            ? has(s.url)
            : has(s.title, s.html, s.by)),
      ).map(hitOf)
    : [];
  const comments = /\bcomment\b/.test(tags)
    ? everythingSaid()
        .filter(({ c }) => c.html && (!who || c.by === who) && has(c.html))
        .map(commentHit)
    : [];
  const hits = [...stories, ...comments].sort(
    (a, b) => (b.created_at_i ?? 0) - (a.created_at_i ?? 0),
  );
  return { hits, page: 0, nbPages: 1 };
}

/** What the site would say, or a 404. */
export function demoHnAnswer(url: string): unknown {
  const [, path, query = ""] = /\/v[01]\/([^?]+)(?:\?(.*))?$/.exec(url) ?? [];
  const [kind, id] = (path ?? "").replace(/\.json$/, "").split("/");
  if (LISTS[kind]) return LISTS[kind]().map((s) => s.id);
  if (kind === "search" || kind === "search_by_date")
    return search(
      new Map(
        query
          .split("&")
          .map((p) => p.split("="))
          .map(([k, v]) => [k, decodeURIComponent(v ?? "")]),
      ),
    );
  if (kind === "user") {
    const name = decodeURIComponent(id);
    const known =
      PEOPLE[name] ??
      (STORIES.some((s) => s.by === name) ||
      everythingSaid().some(({ c }) => c.by === name)
        ? { karma: 341 }
        : null);
    return (
      known &&
      ({
        id: name,
        created: NOW - 2_000 * DAY,
        ...known,
      } satisfies FirebaseUser)
    );
  }
  const n = Number(id);
  const story = STORIES.find((s) => s.id === n);
  const placed = everythingSaid().find((p) => numberOf(p.story, p.c) === n);
  if (kind === "item")
    return story ? itemOf(story) : placed ? commentItem(placed) : null;
  if (kind === "items") {
    if (story) {
      const children = treeOf(story, story.comments ?? [], n);
      const { text, ...item } = { ...itemOf(story), author: story.by };
      return { ...item, text, story_id: n, children };
    }
    if (placed && !placed.c.fresh)
      return treeOf(placed.story, [placed.c], placed.parent)[0];
  }
  throw new NotFoundError();
}

/** `as`: who is signed in; a guest otherwise. */
export function createDemoHnAdapter(as?: string): SourceAdapter {
  // Behave like a network (see DemoAdapter.getFeed).
  const wait = () => new Promise((r) => setTimeout(r, 150));
  const site = createFakeHnSite([
    ...STORIES.map((s) => ({
      id: s.id,
      by: s.by,
      title: s.title,
      html: s.html,
      old: !!s.type,
    })),
    ...everythingSaid().flatMap(({ story, c, parent }) =>
      c.by && c.html
        ? [{ id: numberOf(story, c), by: c.by, html: c.html, parent }]
        : [],
    ),
  ]);
  const adapter = new HnAdapter({
    fetchJson: async (url) => {
      await wait();
      return demoHnAnswer(url);
    },
    fetchSite: async (path, req) => {
      await wait();
      return site.answer(path, req);
    },
  });
  if (as)
    adapter.restoreOffline(
      { source: "hn", cookie: site.cookieFor(as) },
      { ...adapter.account, username: as },
    );
  return adapter;
}

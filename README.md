<p align="center">
  <img src="docs/icon.png" alt="Janus app icon: Threshold, a two-faced bust standing in an arched doorway lit ember on one side and green on the other" width="112">
</p>

<h1 align="center">Janus</h1>

A unified iOS client for **Reddit** and **Lemmy** — one polished UI over two
networks. Two-faced god, two platforms. (Janus is also the god of doorways,
which is what the icon shows: one figure in one doorway, lit warm from the
Reddit side and cool from the Lemmy side.)

Janus stands on the shoulders of two excellent AGPL projects:
[**Hydra**](https://github.com/dmilin1/hydra) (whose engineering for
no-API-key Reddit access anchors the Reddit adapter) and
[**Voyager**](https://github.com/aeharding/voyager) (whose Lemmy domain
knowledge informed the Lemmy adapter). It stays AGPL-3.0 in turn. On-device
AI detection is powered by [**Open Pangram**](https://huggingface.co/collections/pangram/open-pangram)
— research by [Pangram Labs](https://www.pangram.com)
([EditLens](https://arxiv.org/abs/2510.03154), ICLR 2026), CC BY-NC-SA 4.0,
weights fetched by each user under Pangram's gate and never redistributed.

Janus is a React Native / Expo app built around a single **`SourceAdapter`**
boundary: the entire UI renders one source-agnostic domain model, and each
network is just an adapter behind that interface. The payoff is the things no
single-network app can do — a genuinely merged feed, and reading the same
conversation across both networks at once.

<p align="center">
  <img src="docs/feed.png" alt="Janus feed in light mode: Reddit and Lemmy posts interleaved with origin badges, a green AI Lens human chip, purple +N new-comment counts, a pinned megathread, and a cross-network repost folded into one card" width="280">
  &nbsp;&nbsp;
  <img src="docs/feed-dark.png" alt="The same feed in dark mode" width="280">
</p>

> The real app rendering its demo dataset (invented posts, users and
> communities, served by fixture adapters through the same `SourceAdapter`
> seam the UI always uses). Visible: Reddit and Lemmy interleaved with origin
> badges, the repost collapse strip ("Also in 1 community"), an AI Lens verdict
> chip (the green **human** tag, judged on-device), purple **+N** counts of
> comments new since your last visit, and the pin on a stickied megathread.

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/drawer.png" alt="The community drawer: Jump to community search, Subscribed / All / Local feeds with an all-sources / Reddit / Lemmy scope, Frequent communities, custom feeds and the community list with origin chips" width="240"></td>
    <td align="center" width="33%"><img src="docs/thread.png" alt="A thread with AI Lens chips on comments: human, AI-written and lightly AI, plus NEW badges on comments posted since the last visit" width="240"></td>
    <td align="center" width="33%"><img src="docs/reel.png" alt="The media reel: a full-screen image with a vote, comment, save, download and share rail" width="240"></td>
  </tr>
  <tr>
    <td align="center"><b>The drawer</b> — jump to any community; Frequent learns from you.</td>
    <td align="center"><b>A thread</b> — AI Lens chips and NEW badges since your last visit.</td>
    <td align="center"><b>The reel</b> — gallery mode's full-screen, zoomable media.</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/planemode.png" alt="Plane Mode: a fresh pack summary (6 threads, 10 images), a one-tap Get ready for a flight plan sized 100 MB / 300 MB / 1 GB, and a pre-flight checklist" width="240"></td>
    <td align="center"><img src="docs/ai-lens.png" alt="Your AI Lens stats: texts judged all-time, percent likely AI, a breakdown by level, a 30-day chart, and confidently-AI, too-short and auto-muted counts" width="240"></td>
    <td align="center"><img src="docs/briefing.png" alt="The Briefing: one card per followed megathread series with today's edition, what changed since your last visit, keyword watches, and the top new comment threads" width="240"></td>
  </tr>
  <tr>
    <td align="center"><b>Plane Mode</b> — pack for a flight, read with zero signal.</td>
    <td align="center"><b>Your AI Lens</b> — all-time stats, counted on device.</td>
    <td align="center"><b>The Briefing</b> — megathread mission control. <i>(Illustrative mock.)</i></td>
  </tr>
</table>

<p align="center">
  <img src="docs/ipad.png" alt="Janus on a 13-inch iPad: a persistent sidebar with the community list, the feed, and the open thread side by side" width="640">
  <br>
  <sub>On a wide iPad: sidebar + feed + post, all at once.</sub>
</p>

## Highlights

**Unified, not bolted-together**
- One feed interleaves your Reddit subscriptions and Lemmy communities, with a
  source-balance preference; source is a quiet sigil on each card, not a tribe.
- One model, one composer, one comment renderer: Reddit's nested comments and
  Lemmy's `path`-based comments flow through the **same** tree builder, and both
  feeds render through the same `PostCard`.

**Cross-network features (only possible spanning both)**
- **Repost collapse** — the same link/image posted to several communities across
  both networks folds into one card that carries its companion discussions.
- **Community twins** — standing on `r/technology`, a verified pointer to
  `technology@lemmy.world` (and vice-versa), from a curated map.
- **Merged discussions** — every community's thread about the same content in one
  source-tagged, filterable view.
- **Hacker News** — its lists in the drawer, its threads, profiles and search,
  with no account needed. Sign in on its own page to upvote and reply; that
  goes through the site itself, since its API only reads. Two switches, off by
  default, mix its front page into the home feed and put a "Discussed on
  Hacker News" line under link posts.

**Getting around**
- **Onboarding** — a skippable, resumable first-run welcome: pick your
  sources, sign in to Reddit (or don't), choose a Lemmy home from a curated
  directory with live user counts, take starter communities, meet AI Lens, and
  make an explicit, unpreselected analytics choice. Existing installs never see
  it; Settings can show it again.
- **The drawer** — one swipe from the left edge: a single **Jump to community**
  search across both networks, then Feeds (with the Reddit / Lemmy / both
  scope), Pinned, Frequent (learned from your visits and, if you're signed in,
  your own post/comment/vote history — on device), custom feeds (groups and
  multireddits together) and an A–Z list with origin chips.
- **A one-line header** — menu, title, the current sort ("Top · Week"),
  search, inbox and a ⋯ menu for Cards / Compact / Gallery. Opening a community
  from anywhere pushes it with native swipe-back instead of dumping you at the
  root feed.
- **Search** — posts, comments, communities and people, across every network at
  once, or just the community or multireddit you're reading. A found comment
  opens its thread at that comment. Your own Reddit profile also lists what you
  upvoted, downvoted and hid.
- **iPad** — compact on phones; feed + post side by side from 700 pt; from
  1024 pt a persistent sidebar (the drawer as a column) + feed + post. Sheets
  become centered cards.
- **Quick actions and sharing** — long-press the icon for New post, Inbox,
  Search or Pack for a flight. Share a Reddit/Lemmy link into Janus to open it
  in-app; share any other link or text to start a post (standalone installs).

**Reading & media**
- **The thread screen** — threaded comments with collapse that keeps your
  place (and is remembered while the app runs), threads that can start with
  replies folded, load-more, per-community sort memory, a jump button for the
  next or previous top-level comment that you can drag to either side,
  colorful thread lines, and a long-press / ⋯ menu per comment
  (quote in reply, go to parent, fold thread, share, copy, select text).
  Locked and archived threads are labelled; link posts get a link card.
- **Gallery and reel** — switch any feed to a grid of one sharp, correctly
  sized cell per media post (2–5 columns by width). Tap into a TikTok-style
  reel that follows the live feed, with pinch / double-tap zoom and pull-down
  to close.
- Native image viewer, inline video/GIF, community sidebars (about/rules) and
  a native wiki viewer.

**Full participation**
- Multi-account: several Reddit accounts (switch between them from the
  account sheet — one is active at a time) alongside several Lemmy instances.
  Every write goes through the account that owns the post — and the composer
  says who you're posting as.
- **Composer** — reply/edit/DM drafts autosave (cancel asks Discard / Save
  draft / Keep editing); `@user`, `!community`, `u/` and `r/` autocomplete;
  Write/Preview, Quote from the parent, per-source character limits, inline
  errors with Retry. The Compose screen does Text / Link / Image posts with
  upload progress, alt text, flair, NSFW/spoiler, and drafts per community.
- Vote, save, subscribe, report (with the community's own rules), message, and
  moderate — all routed to the right network per entity.

**Power-user reading**
- **New-comment highlighting** — revisit a thread and everything posted since
  your last visit is badged NEW, with a jump button and a "+N" badge on the
  feed card. Works on Reddit *and* Lemmy threads.
- **User tags** — RES-style private labels ("GPU expert") pinned to any
  handle on either network, shown wherever they appear. Long-press a username.
- **Find in thread** — ⌘F for comments (including collapsed replies): live
  match count, next/prev jumps.
- **Live threads** — game-thread mode: comments auto-refresh while you watch,
  arrivals fold in marked NEW.
- **Saved searches (watches)** — pin a query and the app re-runs it on open,
  badging how many results are NEW since you last looked. In-app, no server.
  Two kinds: **post watches** span Reddit + Lemmy together; **comment watches**
  scan inside a megathread *series* (r/churning's Daily Question Thread) for a
  keyword and follow it as the thread rotates day to day — the datapoint feed
  that lives in comments, where post search can't reach. Watch a term right
  from find-in-thread.
- **Followed thread series** — for megathread communities (r/churning's
  "Daily Question Thread", game threads): follow once, and the community feed
  grows a one-tap chip that always opens the newest edition.
- **The Briefing** — mission control for megathread subs: one card per
  followed series with today's edition auto-resolved, what changed since
  *you* last looked (new edition / "+N since your visit"), your keyword
  watches with unseen counts, and the top-scored comments you haven't seen —
  so the big datapoint surfaces even without a watch for it. One polite fetch
  per series; "all caught up" when there's nothing left.
- **Read Later** — a local, account-free queue. Works signed-out, spans both
  networks, and shows how much a thread grew while it waited.
- **Archive recovery** — opt-in, Reddit-only. When a user hides their post
  history (the listing 403s) or a comment is `[removed]`/`[deleted]`, Janus can
  reconstruct it from the public archives the Reddit ecosystem has always relied
  on (Arctic Shift, with PullPush as fallback). Recovered content is clearly
  labelled as archived — and for comments, distinguishes mod-removed from
  user-deleted — so it's never mistaken for live data. Off by default.
- **History**, **scroll restore** (reopen a long thread exactly where you left
  off), **saved categories** (RES-style folders over both networks' flat saved
  lists) and **flair browsing** (filter chips wherever a community uses flair).
- **Backup and restore** — Settings → Privacy & Data writes your settings,
  custom feeds, pins, mutes, tags, watches and Read Later to one readable JSON
  file, and merges it back in (or replaces what's there) after a reinstall.
  Accounts, drafts, history and caches are never in it.

**Plane Mode — offline is first-class**
- **Pack before you board** — your Read Later queue, the newest edition of
  every followed series, a snapshot of your home feed, Saved, and the
  communities you choose — threads, comments *and images* — into the caches
  the app already reads, politely paced. Pinned and top Frequent communities
  join every pack automatically (tap to exclude).
- **Get ready for a flight** — one tap sizes a plan to 100 MB / 300 MB / 1 GB
  with an estimate that learns from your past packs, then shows a pre-flight
  checklist, ETA progress and a summary card. Packs refresh in place
  (Continue), pause in the background, and can auto-refresh when stale.
- **Durable** — packed images live in the app's documents folder (excluded
  from iCloud backup), so they outlast iOS's image-cache eviction. Storage is
  shown per community, with remove and auto-delete.
- **Offline reads like online** — the pack renders through the normal feed:
  same cards, gallery mode, repost collapse. Unpacked images show a quiet "Not
  in your pack" placeholder instead of a blank. Even without a pack, what you
  recently browsed (feeds, profiles, inbox, threads) works offline as a
  labelled mini-pack.
- **Outbox** — votes and replies made offline queue visibly (replies render
  greyed as *Pending* in the thread) and send on reconnect, with a toast
  summarizing what went out. The same machinery absorbs transient dropouts —
  parking garage, tunnel: a streak of connectivity-shaped failures flips the
  app offline even while the radio claims otherwise, and the first success
  flips it back and drains the outbox. Both networks, no server.

**AI Lens — on-device AI-text detection**
- "Was this written by AI?" for any post or comment, judged *on-device* by
  [Open Pangram](https://huggingface.co/collections/pangram/open-pangram)
  (Pangram Labs' EditLens detector, roberta-large). Bring-your-own-model: the
  checkpoint is gated and non-commercial, so you accept the license on
  Hugging Face and the app downloads it with your own token — Janus ships
  zero model bytes. Nothing you check leaves the phone; works offline.
- **Always on, on the Neural Engine** — at roughly 60 ms per check, devices
  with an ANE judge every feed post body and every comment of an opened thread
  in the background (on-screen rows first), and the busiest threads ahead of
  time. The queue holds or slows itself in the background, in Low Power Mode
  and under thermal pressure; taps always run. CPU-only devices keep tighter
  caps.
- **Your policy, not ours** — per level, a verdict can do nothing, show a
  quiet chip, dim, fold behind a tappable stub, or hide behind a hairline
  stub. Nothing is ever silently removed, and uncertain verdicts never
  escalate past a label.
- **Auto-mute (opt-in, off by default)** — after two separate high-confidence
  "fully AI-generated" texts from the same author, Janus can add them to its
  *local* mute list (never a Reddit/Lemmy block), with Undo, a review page
  listing the evidence, and a daily cap.
- **Your AI Lens stats** — judged all-time, % likely AI, a level breakdown,
  posts vs comments, Reddit vs Lemmy, a 30-day trend and the most AI-heavy
  communities. Stores hashes and counts only.
- Verdicts are probabilistic and worded that way ("Likely …"). See
  [docs/AI-LENS.md](docs/AI-LENS.md).

**Fast & polite**
- Feeds, profiles and the inbox paint instantly from a disk cache (feeds stay
  fresh for 30 minutes and are kept for a week), then refresh — swapping in at
  the top, or offering an "N new posts" pill if you've scrolled.
- Slow-changing text (comments, wikis, community sidebars, rules, flairs,
  subscriptions) is cached stale-while-revalidate, so reopening a thread within
  the TTL paints instantly *and* skips the network. Measured image aspect
  ratios are remembered so layouts don't jump on revisits.
- The Reddit transport adds rate-limit backoff (429/`Retry-After`) on top;
  manual and background packs share one process-wide lock, and learning
  Frequent waits for idle time (never in Low Power Mode or mid-pack) — heavy
  reading stays gentle on both networks.

**Notifications (local, no server)**
- Remote push can't reach an app sideloaded through LiveContainer, so Janus
  does it locally: one inbox poller across all your accounts with a seen-ledger
  (no double alerts), in-app toasts, a "While you were away" card, the app-icon
  badge, and best-effort background checks that post grouped, per-account
  notifications deep-linking to the comment or conversation.
- Settings → Notifications has per-account toggles, how much content to show,
  quiet hours and a test button. Under LiveContainer, iOS only shows them with
  LiveContainer's **Fix Local Notifications** turned on for Janus — the page
  detects whether it is.

**Accessibility**
- A full VoiceOver pass: every comment reads its author, score, time and text,
  with named custom actions; errors, progress, search results and sends are
  announced; focus follows sheets, overlays and thread jumps. Times and counts
  are spoken naturally, spoilers stay hidden until revealed, autoplay respects
  Reduce Motion, and vote/source/flair colors meet contrast in both themes.
  The smoke test runs an accessibility audit.

**Your Janus**
- Fun all-time stats, counted only on this device: how far you've scrolled
  (in miles or km, with landmark comparisons), posts seen, threads opened,
  comments read, votes, streaks, your favorite hour, Reddit vs Lemmy share,
  offline reading time and an 8-week chart. Reset any time.

**Make it yours**
- Named accent presets with contrast-safe ink, true-black OLED theming,
  configurable swipe actions on posts and comments, Cards / Compact / Gallery,
  hide-read, whole-word keyword / community / user filters, custom groups, and
  a changeable Lemmy home instance. Settings is searchable.

## Privacy

Janus has no server of its own. Accounts, drafts, caches, stats, AI Lens
verdicts and learned Frequent communities stay on the device, and logging out
clears an account's cached and learned data.

You sign in to Hacker News on its own page, and Janus never sees the password.
It keeps the session cookie in the Keychain and sends it to
news.ycombinator.com alone.

"Find discussions of links" (Settings → Accounts & Instances) is off by
default. With it on, opening a link post sends the link's address to Hacker
News' public search ([hn.algolia.com](https://hn.algolia.com)) to see whether
it was discussed there. Posts marked NSFW are never looked up.

Usage analytics (PostHog) are **opt-in, in-app**: nothing is constructed or
sent unless the user enables Settings → "Share usage analytics" (off by
default, and asked explicitly — not pre-selected — during onboarding). Even
then, events carry no content — no post text, titles, URLs, usernames, or
community names. They record the *shape* of usage only: screens visited, feed
load timings, which network a post/vote/comment was on (Reddit vs Lemmy, never
which one), AI Lens verdict levels and confidence bands, search result counts,
pack outcomes, and error codes. `track()` enforces a per-event property
allowlist at runtime and in the types, so a buggy call site can't leak content
(see `janus/app/analytics.ts`). The reporting destination is set at build time
via `EXPO_PUBLIC_POSTHOG_API_KEY` in a `.env` file; without a key the module is
a no-op regardless of the toggle. There is no third-party crash reporter:
errors are reported as codes only, and only with analytics on.

## Architecture

```
janus/
├── core/                 # source-agnostic spine (no Reddit/Lemmy imports)
│   ├── ids.ts            # JanusId codec: canonical id vs federation dedupKey (ap_id)
│   ├── model.ts          # unified Post/Comment/Community/User/Notification/MediaItem
│   ├── adapter.ts        # the SourceAdapter interface every backend implements
│   ├── capabilities.ts   # per-source feature flags (UI gates on these, no faked parity)
│   ├── comment-tree.ts   # one flat↔tree builder + virtualization flatten (both sources)
│   ├── pagination.ts     # opaque cursor (Reddit `after` + Lemmy PageCursor)
│   └── vote.ts  errors.ts
├── sources/
│   ├── reddit/           # RedditAdapter over the web .json API (engineered transport:
│   │                     #   rate-limit, backoff, Retry-After, typed errors)
│   ├── lemmy/            # LemmyAdapter over the Lemmy v3 REST API (federation-aware)
│   └── demo/             # fixture adapters with invented content (EXPO_PUBLIC_DEMO=1)
├── app/                  # device-local stores and services (settings, accounts, caches,
│                         #   Plane Mode packer, AI Lens, notifications, stats)
├── ui/                   # the unified UI: theme tokens, primitives, hooks, screens
└── entry.tsx             # app entry (builds adapters, mounts the UI)
modules/                  # local Expo modules (Core ML engine, notifications)
plugins/                  # config plugins: the native project is generated, never edited
```

The UI never imports a Reddit or Lemmy client directly — only `SourceAdapter`.
Capabilities are declared honestly, so the UI hides controls a source can't back
rather than faking parity.

## Getting started

```sh
npm install
# Xcode is required. If `xcode-select -p` points at CommandLineTools, prefix with DEVELOPER_DIR.
npx expo run:ios
```

`ios/` is generated by `npx expo prebuild` from `app.config.ts` and
`plugins/` — change those, never the native project.

**Demo mode.** `EXPO_PUBLIC_DEMO=1` swaps both networks for fixture adapters
with invented posts, users and communities, piped through the same
`SourceAdapter` seam — a fully offline, signed-in app for screenshots and UI
work. Every screenshot above except the Briefing mock is one of these
renders, captured in the iOS simulator. The variable is inlined
when the JS bundle is built, so set it in the environment of `expo start` or
`xcodebuild`.

## Develop

```sh
npm test       # jest + @testing-library/react-native
npm run tsc    # strict type-check
npm run lint   # eslint (also forbids raw colors / font sizes in janus/ui)
npm run smoke  # drive a Release build in the iOS simulator (docs/SMOKE.md)
```

The test suite (2,500+ tests) covers the ID codec, the comment-tree builder
(including cycle guards), both adapters' mappers and endpoints against fixtures,
the engineered transport's backoff/retry, pagination and cache hooks, the
cross-network engine (twins, repost collapse, deep-link parsing), Plane Mode
packing, AI Lens numerics, and UI components/screens.

`npm run smoke` drives the installed Release build headlessly through
[AXe](https://github.com/cameroncooke/AXe) — onboarding, feed, sort, gallery
and reel, drawer, post → community, guest compose, every Settings page — in
light and dark, with screenshot diffs and an accessibility audit. See
[docs/SMOKE.md](docs/SMOKE.md).

## Build & release

Janus ships as an unsigned IPA for sideloading.

```sh
npm run release -- patch            # or minor, major, or an explicit 1.2.3
npm run release -- patch --smoke    # also smoke-test on the iOS 27 simulator first
npm run release -- patch --dry-run  # preflight + print the plan, change nothing
```

It bumps the version, builds from an isolated snapshot of the repo, verifies
the app and drops the IPA on the Desktop. It never pushes or tags. See
[docs/RELEASE.md](docs/RELEASE.md) for what each step does and how the
generated native project is configured.

## License

Janus is licensed under the **GNU AGPL-3.0** (see [`LICENSE`](LICENSE)). It
derives from AGPL-3.0 projects — [Hydra](https://github.com/dmilin1/hydra) and
[Voyager](https://github.com/aeharding/voyager) — and stays under the same
license. AI Lens runs [Open Pangram](https://huggingface.co/collections/pangram/open-pangram)
by [Pangram Labs](https://www.pangram.com) (CC BY-NC-SA 4.0); the weights are
never bundled or redistributed.

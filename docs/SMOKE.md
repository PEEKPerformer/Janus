# Simulator smoke test

`scripts/smoke/` drives the installed Release build on an iOS simulator, with
no Metro and no XCTest. It taps, swipes and types through
[AXe](https://github.com/cameroncooke/AXe), reads the accessibility tree with
`axe describe-ui`, and takes screenshots with `xcrun simctl io`. The runner
needs only the Python 3 standard library. ImageMagick (`magick`) is optional
and enables the screenshot diffs.

## Run it after a build

```sh
# 1. Build the Release simulator app (see the xcodebuild line in CLAUDE.md / SIM docs)
#    -> ios/build_sim/Build/Products/Release-iphonesimulator/Janus.app
# 2. Smoke it (boots the iPhone 17 sim if needed; light pass, then dark pass)
npm run smoke
npm run smoke -- --flows launch-feed,post-community   # a subset
npm run smoke -- --appearance light                   # one appearance only
npm run smoke -- --udid <UDID> --app path/to/Janus.app --out /tmp/my-run
npm run smoke -- --timeout-scale 2                    # busy host (parallel builds)
```

The exit code is 0 when every flow passes and 1 when any flow fails.

What a run does:

1. Boots the simulator (default: iPhone 17, `B017F158-…`) and sets the status
   bar to a fixed 9:41 with a full battery.
2. Copies `Janus.app` into the run directory with `ditto`, so a concurrent
   rebuild into `ios/build_sim` can't swap the bundle mid-install. If the app is
   missing, the runner polls for up to 15 minutes (`--wait-app`).
3. For each appearance (`xcrun simctl ui <udid> appearance light|dark`), it
   uninstalls the app, resets the simulator's Keychain
   (`xcrun simctl keychain <udid> reset`, see below) and reinstalls it, to get
   a fresh guest state. Use `--erase` to wipe the whole simulator instead, or
   `--no-install` to keep the current install.
4. Runs each flow from `scripts/smoke/flows.json`. Every flow starts by
   relaunching the app, so a failure in one flow can't cascade into the next.
   The shared `launchSteps` then tap `onboarding-skip` (or the header Skip)
   if first-run onboarding is showing, and wait for the feed. A flow marked
   `"fresh": true` (the `onboarding` flow) needs a never-launched install: it
   runs on the appearance pass's fresh install, or reinstalls first if an
   earlier flow already launched the app. Under `--no-install` it's reported
   as `SKIP`.
   Inside a flow, the first failing step stops the flow and marks the remaining
   steps `skip`.
5. Writes `report.md` and `report.json` to `--out` (default
   `/tmp/janus-smoke/<timestamp>`). The reports include per-step timings, the
   result, any notes, screenshot paths and diff percentages. Screenshots go in
   `shots/<appearance>/<flow>/` and image diffs in `diffs/`. For every failed
   step, the runner saves a screenshot and an a11y dump (`*.ax.txt`) in
   `failures/`.

## Flows covered

| Flow | What it checks |
|---|---|
| `onboarding` | Fresh install → first-run onboarding, every step: Get started → Sources: Continue → Reddit: Not now → Lemmy home: "Continue as guest on hexbear.net" (the default) → Picks: Skip → AI Lens: Maybe later (skipped on devices that can't run it) → Privacy: Don't share → the feed (home hexbear.net) lists posts and shows the "Add Reddit to this feed" card. |
| `launch-feed` | Launch shows the feed header and at least one `post-card`. Fails on the full-screen `error-view`. |
| `sort-new` | The sort sheet opens, picking **New** changes the header to `Sort: New` and posts reload. The flow then restores **Hot**. |
| `gallery-reel` | ⋯ → **Gallery** shows `gallery-grid` and a media cell. Opening the cell shows the reel (`reel-close`, `reel-rail`). Closing the reel returns to the grid. The flow then restores **Compact**. |
| `layout` | ⋯ → **Cards** (large media), then ⋯ → **Compact** (the default layout). |
| `drawer-jump` | The menu button opens the drawer. The flow types `linux` into **Jump to community** in ONE burst and checks that the field holds `linux` (regression test: only `l` used to land), that `drawer-result-linux@…` rows appear, that clearing the query works, and that tapping the scrim closes the drawer. |
| `drawer-edge` | An edge swipe opens the drawer and a swipe on the scrim closes it. |
| `post-community` | Scrolls to the first non-pinned post (hexbear.net pins several long megathreads at the top), opens it, taps `post-community-link` to open the pushed Community screen (`community-header`, `feed-header-back`), swipes back from the left edge to the post, scrolls to the vote buttons, then goes back to the feed. Community names can be bare ("news"), so the flow matches the testID, not an `r/x` / `x@instance` label. |
| `compose-guest` | Opens a non-pinned post and taps **Add a comment** (`post-reply`) as a guest: expects the sign-in toast and no composer. Nothing is ever posted. |
| `settings` | Drawer → `drawer-tile-settings`. Opens each of the 13 sub-pages by its `settings-row-<slug>` (label fallback), checks the page id (`settings-page-<slug>`, `settings-accounts-page`, `ai-lens-header`, `plane-mode-header`) and its title heading, and goes back with the page's `…-header-back` button. **Privacy & Data** and **About** are scrolled into view first. |

## Step DSL (`flows.json`)

A selector is either a regex string or a dict. A string is matched with
Python's `re.search` against an element's AXLabel, AXUniqueId (the RN
`testID`) or AXValue. A dict such as `{"label": …, "id": …, "value": …, "type": "Button"}`
narrows the match. Steps can also set `type` (the AX element type, e.g.
`Button`, `Heading`, `TextField`), `index`, `below` and `above`. `below` and
`above` limit matches by the y of the frame's top edge, in points. Only
elements whose center is on screen count.

| Step | Meaning |
|---|---|
| `{"wait": sel, "timeout": s}` | Poll the a11y tree until `sel` is on screen. |
| `{"waitGone": sel}` | Poll until `sel` is gone. |
| `{"assertVisible": sel}` / `{"assertNotVisible": sel}` | Hard assertions with a short grace period (3 s and 2 s). |
| `{"tap": sel}` | Tap the element's center. `at: [fx, fy]` taps a fractional point in the frame instead, and `offset: [dx, dy]` adds points. `fallback: [x, y]` taps those coordinates if the element isn't in the tree. `optional: true` means a missing element doesn't fail the step. |
| `{"tapXY": [x, y]}` | Tap raw coordinates, in points. |
| `{"swipe": [x1, y1, x2, y2], "duration": s, "delta": px}` | Swipe. Use `delta: 10` for edge swipes, because the RNGH pan needs many intermediate touch points. |
| `{"gesture": "scroll-down"}` | Run an AXe preset gesture. |
| `{"scrollUntil": sel, "by": [x1,y1,x2,y2], "maxSwipes": n}` | Swipe until `sel` is on screen. |
| `{"input": "text", "charDelay": s, "into": sel, "clearWith": sel}` | Type text. `into` reads the field's AXValue back and fails on a mismatch; pair it with `retries`. |
| `{"button": "home"}` | Press a hardware button. |
| `{"sleep": s}` | Pause. |
| `{"shot": "name", "delay": s, "mask": [[x,y,w,h]], "threshold": pct, "strictDiff": bool}` | Take a screenshot and diff it against the baseline. |
| `{"launch": true}` | Relaunch the app. Every flow already starts with one, unless the flow sets `"relaunch": false`. |
| `{"reinstall": true}` | Uninstall, reset the Keychain and reinstall (what a `"fresh"` flow gets automatically). |

Flow-level keys: `"fresh": true` (needs a never-launched install, see above),
`"launchSteps": false` (skip the shared launch steps, e.g. so onboarding isn't
skipped), `"relaunch": false`, `"lightOnly": true`.

### Stable test IDs

Prefer testIDs over labels. Where a label fallback is useful, use an `any`
selector such as `{"any": "^(feed-layout-gallery|Gallery)$"}`. The IDs the
flows rely on:

| Where | testID |
|---|---|
| Feed header | `feed-header` (+ `feed-header-back` on a pushed community), `feed-menu`, `feed-title` (root) / `community-header` (pushed community; opens About), `feed-sort`, `feed-search`, `feed-more` |
| Post cards | `post-card` (the card button; its label says `, pinned.` for pinned posts), `post-card-title` |
| Sort sheet | `sort-option-<id>` (e.g. `sort-option-new`), time-window sheet `sort-window-<window>`; rows carry `accessibilityState.selected` |
| ⋯ menu | `feed-layout-cards` / `-compact` / `-gallery`, `feed-hide-read` (all with `selected`), `feed-menu-settings` |
| Drawer | `community-drawer`, `drawer-jump-input`, `drawer-jump-clear`, `drawer-result-<name>@<origin>` (search hits), `drawer-tile-<key>` (`later`, `watches`, `briefing`, `plane`, `settings`, `profile`), `drawer-scrim` |
| Post screen | `post-header`, `post-header-back`, `post-community-link`, `post-reply` |
| Settings | `settings-root`, `settings-search`, `settings-accounts`, `settings-row-<slug>`; pages `settings-page-<slug>` + `settings-page-<slug>-header-back` (Accounts keeps `settings-accounts-page`); `ai-lens-header(-back)`, `plane-mode-header(-back)` |
| Other | `gallery-grid`, `gallery-cell`, `reel-close`, `reel-rail`, `image-viewer-close`, `error-view`, `toast`, `promo-add-reddit`, `onboarding-*` (see the onboarding step files) |

Every step also accepts `desc`, `timeout`, `settle` (seconds to wait after an
input) and `retries`. An action step can also take a post-condition:
`"until": sel` or `"untilGone": sel`, with `untilTimeout` defaulting to 8 s. If
the condition isn't met, the step fails, and with `retries` it runs the action
again. The edge swipes use this, because a loaded host sometimes drops a swipe.
A step that passes on a later attempt says so in the report ("passed on
attempt 2 (first error: …)"), so a flaky step shows up without failing the
run.

### Coordinates for elements missing from the a11y tree

React Native `<Modal>` content sometimes doesn't show up in `describe-ui`.
In the current build the sort sheet and the ⋯ menu *do* appear, but their taps
still carry a `fallback` coordinate. To work out a coordinate, take a
screenshot (`npm run smoke -- shot /tmp/s.png`), find the pixel, and divide by
3. On iPhone 17 and 17 Pro, a 1206×2622 px screenshot is 402×874 points. For
example, a target at pixel (603, 2076) is tapped at points (201, 692). When a
step has to fall back like this, the report marks it with `note: a11y miss` and
the screenshot plus image diff become the evidence.

### Explore helpers

```sh
python3 scripts/smoke/smoke.py ls [regex]   # on-screen a11y elements: type, center (pt), size, testID, label
python3 scripts/smoke/smoke.py tap <regex>  # tap the first match
python3 scripts/smoke/smoke.py shot /tmp/x.png
```

## Screenshot baselines

Baselines are kept **out of git** in
`~/.janus-smoke/baselines/<device-name>/<appearance>/<flow>/<shot>.png`. You
can override the location with `JANUS_SMOKE_BASELINES=/path`. They depend on
the machine and on live network content, so committing them would only add
churn.

```sh
npm run smoke -- --update-baseline        # record or refresh baselines from this run
```

The diff masks the status bar (top 62 pt) and any per-shot `mask` rects. It
downscales both images 3× and counts the pixels that differ by more than 12%
fuzz (`magick compare -metric AE`). The report shows the percentage for each
shot. Diffs are **advisory by default**: a shot above its threshold (default
25%) is a *warning*. Pass `--strict-diff`, or set `"strictDiff": true` on a
shot, to turn that into a failure. The hard pass/fail comes from the a11y
assertions.

## VoiceOver audit

Every `shot` in the **light** pass also lints the on-screen accessibility tree
(`a11y_audit` in `smoke.py`). The raw `axe describe-ui` tree for each shot is
saved to `out/a11y/<appearance>/<flow>/<shot>.json`. The report gets an A11y
column (fail / warn / allowed) and a per-flow issues table, and
`report.json` carries `steps[].a11y`.

Only on-screen elements VoiceOver actually visits are checked; text inside a
Button is folded into it, and UIKit's scroll indicators are skipped.

| Rule | Severity | Catches |
|---|---|---|
| `unlabeled` | fail | a Button / Link / Slider / Switch / TextField / Cell with no label |
| `icon-name-label` | fail | a label that is an Ionicons glyph name or `kebab-case` id |
| `action-name` | fail | a custom action VoiceOver would read as code (`openCommunity`, `more`); RN 0.83 Fabric names actions by `name`, so use `a11yActionProps` (janus/ui/a11y.ts) |
| `tap-wording` | warn | "Tap to…", "click", "long-press" in a label or hint ("Double-tap to …" hints are fine) |
| `abbrev-time` | warn | "5m", "2h", "1.2k" in a label (spoken "5 meters"); use `spokenRelativeTime` / `spokenCount` |
| `target-size` | warn < 44pt, fail < 24pt | frames exclude `hitSlop`, so only the 24pt tier fails |
| `dup-adjacent` | warn | two neighbouring elements with the same label |
| `heading` | fail, opt-in | no Heading on screen |
| `actions` | fail, opt-in | an element lacks required custom actions |

Opt in per shot in `flows.json`: `"a11y": {"heading": true}` or
`"a11y": {"actions": [{"select": {"id": "^post-card$"}, "require": ["^More actions$"]}]}`;
`"a11y": false` skips a shot. `defaults.a11y` turns the whole audit off.
Unallowlisted failures fail the flow at its end without aborting its steps;
`--strict-a11y` makes warnings fail too, `--no-a11y` skips the audit.

Exceptions live in `scripts/smoke/a11y-allow.json` as
`{rule, flow?, label?, id?, detail?, why}` (regexes; `flow` is a glob). Every
entry needs a `why`. To lint whatever is on screen right now:

```sh
python3 scripts/smoke/smoke.py audit '{"heading": true}'
```

RN `<Modal>` content can be missing from the AXe dump, so sheets are only
partly covered.

## Known limitations

- **Guest only.** There are no accounts. Anonymous Reddit returns 403 by
  design, so the feed is Lemmy-only and shows the "Reddit needs sign-in"
  banner. The flows never sign in.
- **Network-dependent.** Feed, gallery, community and search content come from
  live Lemmy instances. The guest home is hexbear.net (the onboarding
  default, and what Skip applies), whose All feed opens with several pinned
  megathreads. Each flow needs *some* post, a non-pinned post within a few
  screens, an image cell in the gallery, and a `linux` community result from
  the cross-instance search. If hexbear.net is down, `launch-feed` fails,
  which is correct, and the later flows fail too.
  The same live content makes image diffs noisy, which is why they're
  advisory.
- **Typing.** HID typing is near-instant. Single-line `TextInput`s styled
  with a `lineHeight` used to drop every keystroke after the first in the
  first burst typed into them; that's fixed (`singleLineInputType` in
  `janus/ui/theme.tsx`) and `drawer-jump` types its query in one burst to
  guard it (the jest suite asserts the style too, so the deterministic bug
  can't come back silently).

  Controlled fields (`value={state}`) lost the tail of a burst too: the
  first keystroke's render echoed a stale `value` back over keys UIKit had
  already inserted (`linux` of `linuxgaming`, `lemmy.` of `lemmy.world`,
  `l`/`linu` of `linux`). The search-style fields are now uncontrolled
  (`useSearchField` in `janus/ui/useSearchField.ts`: `defaultValue` + ref,
  settled text in a transition, cleared through the ref): the drawer's jump
  field (which also waits 150 ms of quiet before re-filtering), Muted &
  Filtered's keyword field, History search, the onboarding Lemmy-home search
  and Find in thread. In interleaved fresh-install runs the old build dropped
  keys in 4 of 6 bursts into the keyword, Lemmy-home and jump fields; the
  new one dropped none in 10 bursts across all five fields.

  One residual remains, below app code: React Native's iOS Fabric
  `TextInput` mounts its own native state update back into the view
  (`updateState:` -> `_setAttributedString:`, with `_comingFromJS` set).
  If that lands while the rest of a HID burst is still queued, UIKit inserts
  the queued keys inside that call, RN ignores them (no `onChange`, the event
  count doesn't move), and the next state echo writes the stale text back.
  The simulator log shows all five `Keyboard inserts text` for `linux` while
  JS gets a single `onChange("l")`; the field then holds `l` with the caret
  parked. It needs a machine-speed burst and a busy main thread (the drawer's
  first keystroke also swaps the software keyboard out for the HID one), so
  real typing doesn't hit it; a fix belongs in an RN patch. On the
  uncontrolled jump field it showed up in about 1 of 13 fresh-install runs
  (down from about 2 in 5), so `drawer-jump` still waits for a post card,
  pauses 1s after focusing, and allows one retry. A "passed on attempt 2"
  note on that step means this race happened, not that the lineHeight bug or
  the controlled-field echo is back. `"charDelay": s` on an `input` step
  still types one character at a time when a field needs it.
- **Keychain survives uninstall.** Janus counts stored accounts and the
  legacy Keychain settings key as evidence of an existing install, and then
  never shows first-run onboarding. `simctl uninstall` keeps the simulator's
  Keychain, so the runner resets it on every reinstall with
  `xcrun simctl keychain <udid> reset`. This wipes every app's Keychain on
  that simulator, which is why the smoke test has its own simulator. When
  reinstalling by hand to test onboarding, run the same command between the
  uninstall and the install.
- **Load-sensitive.** `axe describe-ui` usually takes 0.3–3 s. On a host
  that's busy with parallel `xcodebuild`/jest runs, simctl and AXe calls can
  take more than 60 s, and steps then fail on timeouts rather than on app bugs.
  Timeouts are generous: 20 s by default, 45 s for the first feed load, and
  180 s for simctl launch and terminate. `--timeout-scale 2` multiplies every
  wait. The report records the host load average at the start and end of the
  run, and the runner warns when the load is above 4× the core count. On an
  idle-ish machine (load average around 5–13) a full light+dark run (10 flows × 2) takes about 9 minutes. Under heavy load (30+) it takes 18 minutes or more.
- **Single device geometry.** The fallback coordinates and edge-swipe points
  assume a 402×874 pt screen (iPhone 17 or 17 Pro). Element-based taps work on
  any size.
- Haptics, real gestures inside media (pinch/zoom), video playback, and
  anything behind sign-in aren't covered.

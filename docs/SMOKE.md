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
   uninstalls and reinstalls the app to get a fresh guest state. Use `--erase`
   to wipe the whole simulator instead, or `--no-install` to keep the current
   install.
4. Runs each flow from `scripts/smoke/flows.json`. Every flow starts by
   relaunching the app, so a failure in one flow can't cascade into the next.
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
| `launch-feed` | Fresh launch shows the feed header and at least one post card. Fails on the full-screen error view (`Retry` button). |
| `sort-new` | The sort sheet opens, picking **New** changes the header to `Sort: New` and posts reload. The flow then restores **Hot**. |
| `gallery-reel` | ⋯ → **Gallery** shows `gallery-grid` and a media cell. Opening the cell shows the reel (`reel-close`, `reel-rail`). Closing the reel returns to the grid. The flow then restores **Compact**. |
| `layout` | ⋯ → **Cards** (large media), then ⋯ → **Compact** (the default layout). |
| `drawer-jump` | The menu button opens the drawer. The flow types `linux` into **Jump to community** and checks that the field holds `linux`, that community results appear, that clearing the query works, and that tapping the scrim closes the drawer. |
| `drawer-edge` | An edge swipe opens the drawer and a swipe on the scrim closes it. |
| `post-community` | Opens the first post (`post-header`, vote buttons), taps the community name to open the pushed Community screen (`feed-header-back`, "About this community"), swipes back from the left edge to the post, then goes back to the feed. |
| `settings` | Drawer → Settings. Opens each of the 13 sub-pages, checks its title heading, and goes back. **Privacy & Data** and **About** are scrolled into view first. |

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

## Known limitations

- **Guest only.** There are no accounts. Anonymous Reddit returns 403 by
  design, so the feed is Lemmy-only and shows the "Reddit needs sign-in"
  banner. The flows never sign in.
- **Network-dependent.** Feed, gallery, community and search content come from
  live Lemmy instances. Each flow needs *some* post, an image cell in the New
  gallery, and a `linux` community result. If lemmy.ml or its federation is
  down, `launch-feed` fails, which is correct, and the later flows fail too.
  The same live content makes image diffs noisy, which is why they're
  advisory.
- **Typing.** HID typing is near-instant, and the drawer's controlled
  `TextInput` drops every keystroke after the first in a burst. The runner
  types one character at a time and reads the value back.
- **Load-sensitive.** `axe describe-ui` usually takes 0.3–3 s. On a host
  that's busy with parallel `xcodebuild`/jest runs, simctl and AXe calls can
  take more than 60 s, and steps then fail on timeouts rather than on app bugs.
  Timeouts are generous: 20 s by default, 45 s for the first feed load, and
  180 s for simctl launch and terminate. `--timeout-scale 2` multiplies every
  wait. The report records the host load average at the start and end of the
  run, and the runner warns when the load is above 4× the core count. On an
  idle-ish machine (load average around 12) a full light+dark run takes about 7 minutes. Under heavy load it takes 13 minutes or more.
- **Single device geometry.** The fallback coordinates and edge-swipe points
  assume a 402×874 pt screen (iPhone 17 or 17 Pro). Element-based taps work on
  any size.
- Haptics, real gestures inside media (pinch/zoom), video playback, and
  anything behind sign-in aren't covered.
